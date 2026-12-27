const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {createProjectFileOpener} = require('../src-main/project-file-opener');

async function workspace (t) {
  const parent = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'project-file-opener-')));
  t.after(() => fs.rm(parent, {recursive: true, force: true}));
  await fs.mkdir(path.join(parent, 'project/docs'), {recursive: true});
  const write = (name, text = 'text') => fs.writeFile(path.join(parent, name), text);
  await Promise.all(['project/docs/note.txt', 'project/run.command', 'project/run.js', 'project/README', 'secret.txt'].map(name => write(name)));
  const opened = [];
  const opener = createProjectFileOpener({openPath: async file => { opened.push(path.relative(parent, file)); return ''; }});
  const request = async (name, relative = name.replace('project/', '')) => {
    const stat = await fs.stat(path.join(parent, name));
    return {path: relative, size: stat.size, lastModified: Math.trunc(stat.mtimeMs)};
  };
  return {parent, opened, opener, request, write};
}

test('opens a file of a folder the renderer has access to', async t => {
  const {parent, opened, opener, request} = await workspace(t);
  const note = await request('project/docs/note.txt');
  assert.equal(await opener.open(note), false);
  opener.addFolder(path.join(parent, 'project'));
  assert.equal(await opener.open(note), true);
  assert.deepEqual(opened, [path.join('project', 'docs', 'note.txt')]);
});

test('refuses files that run, files outside the folder and files other than the one that was read', async t => {
  const {parent, opened, opener, request, write} = await workspace(t);
  opener.addFolder(path.join(parent, 'project'));
  for (const name of ['project/run.command', 'project/run.js', 'project/README']) {
    assert.equal(await opener.open(await request(name)), false, name);
  }
  assert.equal(await opener.open(await request('secret.txt', '../secret.txt')), false);
  assert.equal(await opener.open(await request('secret.txt', path.join(parent, 'secret.txt'))), false);
  const note = await request('project/docs/note.txt');
  for (const changed of [{size: 1}, {lastModified: 0}, {path: 'docs'}, {path: ''}, {path: undefined}, {size: 'x'}]) {
    assert.equal(await opener.open({...note, ...changed}), false, JSON.stringify(changed));
  }
  assert.equal(await opener.open(undefined), false);
  if (process.platform !== 'win32') {
    await fs.symlink(path.join(parent, 'secret.txt'), path.join(parent, 'project/link.txt'));
    await fs.symlink(path.join(parent, 'project/run.command'), path.join(parent, 'project/link.png'));
    assert.equal(await opener.open(await request('project/link.txt')), false);
    assert.equal(await opener.open(await request('project/link.png')), false);
  }
  await write('project/docs/note.txt', 'longer text');
  assert.equal(await opener.open(note), false);
  assert.deepEqual(opened, []);
});

test('prefers the folder checked last, and reports a file no app opened', async t => {
  const {parent, opener: first, request} = await workspace(t);
  await fs.cp(path.join(parent, 'project'), path.join(parent, 'copy'), {recursive: true, preserveTimestamps: true});
  const note = await request('project/docs/note.txt');
  await fs.utimes(path.join(parent, 'copy/docs/note.txt'), note.lastModified / 1000, note.lastModified / 1000);
  const opened = [];
  const opener = createProjectFileOpener({openPath: async file => { opened.push(path.relative(parent, file)); return 'No application'; }});
  assert.ok(first);
  for (const folder of ['project', 'copy', 'project']) opener.addFolder(path.join(parent, folder));
  assert.equal(await opener.open(note), false);
  opener.addFolder(path.join(parent, 'copy'));
  await opener.open(note);
  assert.deepEqual(opened, [path.join('project', 'docs', 'note.txt'), path.join('copy', 'docs', 'note.txt')]);
});
