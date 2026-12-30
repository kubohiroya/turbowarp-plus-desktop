const {existsSync} = require('node:fs');
const path = require('node:path');

const rendererOverride = process.env.TW_PLUS_DESKTOP_RENDERER;
exports.plusRenderer = rendererOverride === undefined
  ? process.versions.electron !== undefined &&
    require('electron').app?.isPackaged === true &&
    existsSync(path.join(__dirname, '../dist-renderer-webpack/editor/plus-gui/gui.html'))
  : rendererOverride === '1';
exports.documentCsp = process.env.TW_PLUS_DESKTOP_DOCUMENT_CSP === '1';
const targetPopouts = process.env.TW_PLUS_DESKTOP_TARGET_PANELS_POPOUT;
exports.editorPopouts = new Set(exports.plusRenderer ? [
  ['backpack', process.env.TW_PLUS_DESKTOP_BACKPACK_POPOUT === '1'],
  ['stage', process.env.TW_PLUS_DESKTOP_STAGE_POPOUT === '1'],
  ['sprite-list', targetPopouts !== '0'],
  ['sprite-properties', targetPopouts === '1'],
  ['code', process.env.TW_PLUS_DESKTOP_CODE_POPOUT === '1'],
  ['palette', process.env.TW_PLUS_DESKTOP_PALETTE_POPOUT !== '0'],
  ['pair', process.env.TW_PLUS_DESKTOP_PAIR_POPOUT !== '0'],
  ['variables', process.env.TW_PLUS_DESKTOP_VARIABLES_POPOUT !== '0'],
  ['chat', process.env.TW_PLUS_DESKTOP_CHAT_POPOUT !== '0'],
  ['problems', process.env.TW_PLUS_DESKTOP_PROBLEMS_POPOUT !== '0'],
  ['server-compiler', process.env.TW_PLUS_DESKTOP_SERVER_COMPILER_POPOUT !== '0'],
  ['dockview', process.env.TW_PLUS_DESKTOP_PANEL_POPOUT !== '0']
].filter(([, enabled]) => enabled).map(([kind]) => kind) : []);
exports.projectIsolation = process.env.TW_PLUS_DESKTOP_PROJECT_ISOLATION === '1';
exports.projectJSONTransfer = process.env.TW_PLUS_DESKTOP_JSON_TRANSFER === '1';
exports.projectAssetTransfer = exports.projectJSONTransfer && process.env.TW_PLUS_DESKTOP_ASSET_TRANSFER === '1';
exports.externalYaml = exports.projectIsolation && process.env.TW_PLUS_DESKTOP_EXTERNAL_YAML === '1';
// Launching desktop applications from the AI agent menu. On by default; `TW_PLUS_DESKTOP_AI_AGENTS=0` turns it off.
// The Mac App Store build launches application bundles only (see src-main/ai-agents.js).
exports.aiAgents = exports.plusRenderer && process.env.TW_PLUS_DESKTOP_AI_AGENTS !== '0';
// The Mac App Store sandbox has no incoming network entitlement.
exports.mergePlanMcp = exports.plusRenderer && !process.mas && process.env.TW_PLUS_DESKTOP_MERGE_PLAN_MCP !== '0';
exports.gitPersonalAccessToken = process.env.TW_PLUS_DESKTOP_GIT_PERSONAL_ACCESS_TOKEN !== '0';
exports.gitCredentialHelper = process.env.TW_PLUS_DESKTOP_GIT_CREDENTIAL_HELPER !== '0';
exports.localExtensionSourceBuild = exports.plusRenderer && process.env.TW_PLUS_DESKTOP_EXTENSION_SOURCE_BUILD !== '0';
// Source navigation launches a fixed external IDE only after an explicit startup opt-in.
exports.localExtensionSourceNavigation = exports.plusRenderer && !process.mas &&
  process.env.TW_PLUS_DESKTOP_EXTENSION_SOURCE_NAVIGATION === '1';
// Editing an embedded document in VS Code. On by default; `TW_PLUS_DESKTOP_EXTERNAL_EDITOR=0` turns it off.
// The Mac App Store sandbox cannot start another application's command.
exports.externalEditor = exports.plusRenderer && !process.mas && process.env.TW_PLUS_DESKTOP_EXTERNAL_EDITOR !== '0';
// Opening a file of the project folder in the default app. On by default; `TW_PLUS_DESKTOP_OPEN_PROJECT_FILE=0` turns it off.
exports.openProjectFile = exports.plusRenderer && process.env.TW_PLUS_DESKTOP_OPEN_PROJECT_FILE !== '0';
// GitHub source builds follow the host capability by default; an explicit zero disables them.
exports.githubExtensionSourceBuild = exports.localExtensionSourceBuild && process.env.TW_PLUS_DESKTOP_GITHUB_EXTENSION_SOURCE_BUILD !== '0';
