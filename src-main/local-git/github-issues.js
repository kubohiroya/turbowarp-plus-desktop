const {createHash} = require('node:crypto');
const {GitServiceError} = require('./github-auth');

/**
 * The `issue-log` routes: the Issues and Issue comments that keep the conversation of a chat room. The contract is the
 * same as keybroker's (docs/github/git-smart-http.md#issue-log). They answer with the few fields the chat uses, and
 * never relay a GitHub response as it is.
 */

const MAX_NUMBER = 2_147_483_647;
const MAX_BODY_LENGTH = 65_536;
const MAX_TITLE_LENGTH = 256;
const MAX_ISSUE_WRITES = 256;
// The upstream timeout is 30 seconds, so an older request can no longer reach GitHub.
const ISSUE_WRITE_TIMEOUT = 60_000;
const ISSUES_PER_PAGE = 50;
// A comment may have 65,536 characters, so a page is kept small enough to hold in memory.
const COMMENTS_PER_PAGE = 30;
const MIB = 1024 * 1024;
const chatMarker = /<!-- tw-plus-chat:[0-9]+ /u;
const timePattern = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/u;
const etagPattern = /^(?:W\/)?"[\x21\x23-\x7e]{1,200}"$/u;
const pathPattern = new RegExp('^(?:(repository)|(issues)|issues/([1-9][0-9]{0,9})|issues/([1-9][0-9]{0,9})/comments|' +
  'issues/comments/([1-9][0-9]{0,15}))$', 'u');

function matchIssuePath (path) {
  const match = pathPattern.exec(path);
  if (!match || match[0] !== path) return null;
  const [, repository, issues, issue, comments, comment] = match;
  if (repository) return {kind: 'repository'};
  if (issues) return {kind: 'issues'};
  if (comment) {
    const id = Number(comment);
    return Number.isSafeInteger(id) ? {kind: 'comment', id} : null;
  }
  const number = Number(issue ?? comments);
  if (number > MAX_NUMBER) return null;
  return issue ? {kind: 'issue', number} : {kind: 'comments', number};
}

/** The query as a map. Returns null for a key that is unknown or repeated. */
function parseQuery (search, keys) {
  const query = new Map();
  for (const [key, value] of new URLSearchParams(search)) {
    if (!keys.includes(key) || query.has(key)) return null;
    query.set(key, value);
  }
  return query;
}

function parsePage (value, max) {
  if (value === undefined) return 1;
  if (!/^[1-9][0-9]{0,3}$/u.test(value)) return null;
  const page = Number(value);
  return page <= max ? page : null;
}

function resolveIssueRoute (target, method, search) {
  if (method === 'GET') {
    if (target.kind === 'repository' || target.kind === 'issue') return search === '' ? target : null;
    if (target.kind === 'comment') return null;
    const list = target.kind === 'comments';
    const query = parseQuery(search, list ? ['page', 'since'] : ['page']);
    const page = query && parsePage(query.get('page'), list ? 1000 : 50);
    if (!page) return null;
    if (!list) return {kind: 'issues', page};
    const since = query.get('since');
    if (since !== undefined && (!timePattern.test(since) || !Number.isFinite(Date.parse(since)))) return null;
    return {kind: 'comments', number: target.number, page, ...(since !== undefined && {since})};
  }
  if (search !== '') return null;
  if (method === 'POST') {
    if (target.kind === 'issues') return {kind: 'create-issue'};
    if (target.kind === 'comments') return {kind: 'create-comment', number: target.number};
  }
  return method === 'PATCH' && target.kind === 'comment' ? {kind: 'edit-comment', id: target.id} : null;
}

const isIssueEtag = value => etagPattern.test(value);

/** The body of a write. An edit must keep the mark by which the next edit knows the comment. */
function validateIssueInput (kind, input) {
  const {title, body} = input;
  const keys = Object.keys(input).sort().join(',');
  if (typeof body !== 'string' || body.length > MAX_BODY_LENGTH) return null;
  if (kind === 'create-issue') {
    return keys === 'body,title' && typeof title === 'string' && title.trim() !== '' && title.length <= MAX_TITLE_LENGTH
      ? {title, body} : null;
  }
  if (keys !== 'body' || body.trim() === '') return null;
  return kind === 'create-comment' || chatMarker.test(body) ? {body} : null;
}

/** The same text under the same ID is the same write; anything else is a mistake of the client. */
const digestIssueWrite = (route, input) =>
  createHash('sha256').update(JSON.stringify([route, input.title, input.body])).digest('hex');

/**
 * Marks a creation as in flight, or returns what it made before. After a lost answer the same text can be sent again
 * under the same ID once the first request can no longer reach GitHub. The client reads the Issue before it does so.
 */
function reserveIssueWrite (writes, {id, digest}, now) {
  const existing = writes.get(id);
  if (existing) {
    if (existing.digest !== digest) throw new GitServiceError(409, 'ISSUE_WRITE_CONFLICT');
    if (existing.result) return existing.result;
    if (now - existing.since < ISSUE_WRITE_TIMEOUT) throw new GitServiceError(409, 'ISSUE_WRITE_PENDING');
  } else if (writes.size >= MAX_ISSUE_WRITES) {
    throw new GitServiceError(429, 'RATE_LIMITED');
  }
  writes.set(id, {digest, since: now});
  return undefined;
}

/** Keeps what a reserved creation made, or with `null` releases an ID whose request GitHub refused. */
function recordIssueWrite (writes, id, result) {
  const write = writes.get(id);
  if (!write || write.result) return;
  if (result) writes.set(id, {...write, result});
  else writes.delete(id);
}

// Shape readers. Each throws when the upstream value does not have the contracted type.
const shapeError = () => new Error('shape');
function object (value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw shapeError();
  return value;
}
function array (value) {
  if (!Array.isArray(value)) throw shapeError();
  return value;
}
function string (value) {
  if (typeof value !== 'string') throw shapeError();
  return value;
}
const text = value => value === null || value === undefined ? '' : string(value);
function id (value) {
  if (!Number.isSafeInteger(value) || value < 1) throw shapeError();
  return value;
}
function time (value) {
  if (!timePattern.test(string(value))) throw shapeError();
  return value;
}
function association (value) {
  if (!/^[A-Z_]{1,40}$/u.test(string(value))) throw shapeError();
  return value;
}
/** GitHub shows the comments of a deleted account under this name. */
function author (value) {
  if (value === null || value === undefined) return {login: 'ghost'};
  const user = object(value);
  return {id: id(user.id), login: string(user.login)};
}

function shapeIssue (value) {
  const issue = object(value);
  return {
    number: id(issue.number), title: string(issue.title), body: text(issue.body),
    association: association(issue.author_association)
  };
}

function shapeComment (value, accountId) {
  const comment = object(value);
  const user = author(comment.user);
  return {
    id: id(comment.id), body: text(comment.body), login: user.login, association: association(comment.author_association),
    mine: user.id === accountId, createdAt: time(comment.created_at), updatedAt: time(comment.updated_at)
  };
}

/**
 * Runs one route. Returns null when the comments have not changed since the given ETag. `upstream` is
 * `{rest, readJson, rateLimited, failure, lost, record}`: `failure` makes the error for a response that is not a
 * success, `lost` the one for a request that may or may not have reached GitHub.
 */
async function runIssueRoute (route, input, etag, grant, {rest, readJson, rateLimited, failure: failed, lost, record}) {
  const error = (status, code) => new GitServiceError(status, code);
  const issueNotFound = error(404, 'ISSUE_NOT_FOUND');
  const disabled = error(409, 'ISSUES_DISABLED');

  async function failure (response, notFound, gone = notFound) {
    if (response.status === 410) {
      await response.body?.cancel().catch(() => {});
      return gone;
    }
    if (response.status === 403 && !rateLimited(response)) {
      // The App, or the token, has no permission for Issues. Other refusals (a locked conversation, a blocked account)
      // have other messages.
      const message = (await readJson(response, 64 * 1024).catch(() => null))?.message;
      return error(403, typeof message === 'string' && message.startsWith('Resource not accessible by ')
        ? 'ISSUES_PERMISSION_REQUIRED' : 'FORBIDDEN');
    }
    return failed(response, notFound, error(422, 'ISSUE_WRITE_REJECTED'));
  }
  async function shaped (response, limit, shape) {
    try {
      return shape(await readJson(response, limit));
    } catch {
      throw error(502, 'UPSTREAM_FAILURE');
    }
  }
  /** GitHub numbers pull requests as Issues. These routes leave them alone. */
  async function readIssue (number) {
    const response = await rest('/issues/' + number);
    if (response.status !== 200) throw await failure(response, issueNotFound);
    const issue = await shaped(response, MIB, value => object(value).pull_request === undefined ? shapeIssue(value) : null);
    if (!issue) throw issueNotFound;
    return issue;
  }
  async function create (suffix, notFound, gone, shape) {
    let response;
    try {
      response = await rest(suffix, {method: 'POST', body: JSON.stringify(input)});
    } catch {
      throw lost();
    }
    if (response.status !== 201) {
      // After a server error it is not known whether GitHub made it.
      if (response.status < 500) record(null);
      throw await failure(response, notFound, gone);
    }
    let result;
    try {
      result = shape(object(await readJson(response, MIB)));
    } catch {
      throw lost();
    }
    record(result);
    return result;
  }

  switch (route.kind) {
    case 'repository':
      return {
        id: grant.repository.id, name: grant.repository.owner + '/' + grant.repository.repo, private: grant.private,
        canWrite: grant.canWrite
      };
    case 'issues': {
      const response = await rest('/issues?state=open&sort=created&direction=desc&per_page=' + ISSUES_PER_PAGE +
        '&page=' + route.page);
      if (response.status !== 200) throw await failure(response, error(403, 'FORBIDDEN'), disabled);
      return shaped(response, 16 * MIB, value => ({
        issues: array(value).map(object).filter(issue => issue.pull_request === undefined)
          .map(issue => ({number: id(issue.number), title: string(issue.title)})),
        more: value.length === ISSUES_PER_PAGE
      }));
    }
    case 'issue':
      return readIssue(route.number);
    case 'comments': {
      const response = await rest('/issues/' + route.number + '/comments?per_page=' + COMMENTS_PER_PAGE + '&page=' +
        route.page + (route.since === undefined ? '' : '&since=' + encodeURIComponent(route.since)),
      etag === undefined ? {} : {etag});
      if (response.status === 304 && etag !== undefined) {
        await response.body?.cancel().catch(() => {});
        return null;
      }
      if (response.status !== 200) throw await failure(response, issueNotFound);
      const next = response.headers.get('etag');
      return shaped(response, 10 * MIB, value => ({
        comments: array(value).map(comment => shapeComment(comment, grant.accountId)),
        more: value.length === COMMENTS_PER_PAGE,
        ...(next !== null && isIssueEtag(next) && {etag: next})
      }));
    }
    case 'create-issue':
      return create('/issues', error(403, 'FORBIDDEN'), disabled, issue => ({number: id(issue.number)}));
    case 'create-comment':
      try {
        await readIssue(route.number);
      } catch (reason) {
        record(null);
        throw reason;
      }
      return create('/issues/' + route.number + '/comments', issueNotFound, issueNotFound,
        comment => ({id: id(comment.id), updatedAt: time(comment.updated_at)}));
    case 'edit-comment': {
      const suffix = '/issues/comments/' + route.id;
      const notFound = error(404, 'ISSUE_COMMENT_NOT_FOUND');
      const current = await rest(suffix);
      if (current.status !== 200) throw await failure(current, notFound);
      const before = await shaped(current, MIB, value => shapeComment(value, grant.accountId));
      // Only what this account wrote for a chat room. Nothing else on GitHub is changed.
      if (!before.mine || !chatMarker.test(before.body)) throw error(403, 'FORBIDDEN');
      let response;
      try {
        response = await rest(suffix, {method: 'PATCH', body: JSON.stringify(input)});
      } catch {
        throw lost();
      }
      if (response.status !== 200) throw await failure(response, notFound);
      return shaped(response, MIB, value => ({updatedAt: time(object(value).updated_at)}));
    }
    default:
      throw error(400, 'BAD_REQUEST');
  }
}

module.exports = {
  MAX_ISSUE_WRITES, digestIssueWrite, isIssueEtag, matchIssuePath, recordIssueWrite, reserveIssueWrite, resolveIssueRoute,
  runIssueRoute, validateIssueInput
};
