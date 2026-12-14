# TurboWarp Plus Desktop

English | [日本語](README.ja.md)

The desktop edition of TurboWarp Plus Editor. It is based on the official [TurboWarp Desktop 1.17.1](https://github.com/TurboWarp/desktop/tree/6e7bc5934f27cd658d17bf8742db4357ae057657). It is licensed under [GPL-3.0](LICENSE). Upstream also contains code derived from [LLK/scratch-desktop](https://github.com/LLK/scratch-desktop).

For development status see the [parent issue](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/1), and for bugs see [this repository's Issues](https://github.com/kubohiroya/turbowarp-plus-desktop/issues). Distribution and signing for products are handled in [Desktop #9](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/9).

For the targets of the first distribution and the development builds on GitHub Actions, see the [distribution support table](docs/desktop-distribution.md) (in Japanese).

## Development launch on macOS

Prepare Git, Node.js 24 and npm. `npm ci` installs dependencies according to `package-lock.json`. The Electron executable is fetched on first launch. Fetching dependencies and extra assets, and the first launch, need a network connection.

```sh
git clone https://github.com/kubohiroya/turbowarp-plus-desktop.git
cd turbowarp-plus-desktop
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci
npm run fetch
npm run webpack:compile
npm run electron:start
```

These steps build the standard renderer and Desktop's add-on settings screen. For the D3 to D6 verification steps that use a local copy of the official app, see [Project isolation and locking](docs/project-process-lock.md) (in Japanese).

- `npm run fetch` prepares the asset library, the Packager and the extension assets.
- `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` skips fetching the test Chromium, which a development launch does not need.
- `npm run webpack:watch` updates the renderer's development build. Restart the app to pick up changes in main or preload.
- `docs/screenshots` is a submodule of upstream's documentation. When you need the screenshots, fetch it with `git submodule update --init docs/screenshots`.

## Local CI and macOS device tests

After installing dependencies, run the normal local CI with `npm test`. It verifies project locks, asset transfer, external YAML, overwrite protection for the standard renderer and layout saving in Node.js. Even if environment variables for device tests are left set, this command never starts Electron.

Verification that uses Electron windows or the macOS clipboard is run by choosing the target. Prepare the test app and SB3 that each procedure specifies first.

| Command | Verification procedure |
| --- | --- |
| `npm run test:macos:local-git` | [Writing in the local Git panel](docs/local-git-panel.md) |
| `npm run test:macos:project-process` | [Project isolation and locking](docs/project-process-lock.md) |
| `npm run test:macos:project-transfer` | [Transfer between projects](docs/project-json-transfer.md) |

## Embedding the Plus Editor renderer

Prepare the Editor commit in `config/plus-renderer.json` and the GUI commit in its `site/source.json` as separate clean checkouts. In both, run `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm ci` with the Node.js version from the pinned Editor's `.nvmrc`, and run `node scripts/prepublish.mjs` in the GUI.

From Desktop's working tree, run the following.

```sh
npm run webpack:plus -- /absolute/path/to/editor /absolute/path/to/scratch-gui
profile_dir=$(mktemp -d)
TW_PLUS_DESKTOP_DATA_DIR="$profile_dir" TW_PLUS_DESKTOP_RENDERER=1 npm run electron:start
```

The build uses the Editor's webpack configuration for Desktop and the GUI's existing connection port. The Plus renderer and its add-on settings screen are built from the same pinned GUI. The output `dist-renderer-webpack/editor/plus-gui/build-info.json` records the adopted versions of Desktop, Electron, the Editor, the GUI and the VM, and the version, source and SHA-512 integrity (`editorWorkbench`) of `@kubohiroya/turbowarp-plus-editor-workbench` (formerly `turbowarp-plus-editor-layout`) that the pinned Editor adopts, together with an index of the bundled packages and licenses. The Workbench version is resolved from the Editor's `package.json` and `package-lock.json`, and the build stops if it does not match the installed version.

In a distribution app that bundles the Plus renderer, a normal launch opens the Plus Editor. To switch to the standard renderer, launch with `TW_PLUS_DESKTOP_RENDERER=0`. The standard renderer refuses to overwrite Plus projects and existing files whose content it cannot identify. Save as a new name, or reopen the project in the Plus renderer.

To verify the separate window of the Plus editor, see [Desktop's permission boundaries](docs/desktop-security-boundaries.md) (in Japanese).

### GitHub connection for local Git

Choose a repository that has a GitHub HTTPS remote `origin`, and open "File" → "GitHub connection settings…". If you choose "Desktop local" as the connection method, you can choose "Fine-grained personal access token" without configuring a client ID. If a credential helper is configured for the target repository, "Credentials from your local Git" can also be chosen.

The Git session passed to the renderer contains the destination, the account, a short-lived Bearer and the expiry. GitHub tokens are handled in the main process. The proxy listens on `127.0.0.1`, and for Git traffic it checks `Host` and `Origin: tw-editor://.`, the Bearer, and the ID and permitted operations of the selected repository.

#### GitHub App Device Flow

If Device Flow is configured in a normal Plus Editor development launch, `EditorPreload.localGit` is exposed to the Editor's top frame. After authentication it obtains authorization for the selected repository and passes that short-lived session to the Git Smart HTTP adapter. If saving is chosen, it is encrypted with the OS's protection feature, and in an environment where that feature is unavailable it is used in memory only. Disconnecting deletes the session and the saved credentials.

The GitHub App needs the following settings. For how to create one, see [How to create a GitHub App](https://github.com/kubohiroya/hierarchidb/blob/main/packages/backend/bff/docs/github-app-setup.md).

- Enable Device Flow: on (Desktop signs in with the device flow)
- Expire user authorization tokens: on (it assumes expiring tokens and refresh tokens. If off, no refresh token is returned and the connection fails)
- Repository permissions: Contents is Read and write, Pull requests is Read and write, and Metadata is Read-only. Do not add other permissions

When using Device Flow, set the GitHub App's public client ID in the environment variable `TW_PLUS_DESKTOP_GIT_CLIENT_ID`. Bundling a client ID into the distribution is handled in [#40](https://github.com/kubohiroya/turbowarp-plus-desktop/issues/40).

A third party can also start Device Flow with the public client ID. Enter into GitHub only the code shown on Desktop's screen. Do not enter a code that someone else sent you. You can revoke the approval of a connection in GitHub's [Authorized GitHub Apps](https://github.com/settings/apps/authorizations). If abuse of the distributed App is suspected, the distributor stops the App's Device Flow and, if necessary, recreates the App and replaces the public client ID.

#### Fine-grained personal access token

In GitHub's settings, select only the repository you want to connect and set Contents to read-only, or to read and write if you need to push. Also set an expiration. [How to create a GitHub token](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#creating-a-fine-grained-personal-access-token)

Desktop receives a token that starts with `github_pat_` in an OS masked dialog, and checks the ID and permitted operations of the selected repository. On Linux it works in environments where Zenity or KDialog is available. Saving is optional, and when the OS protection feature is available it is encrypted. After expiry or revocation, connect again with a new token.

An Editor that supports choosing a method checks the available methods with `EditorPreload.localGitAuth.getAuthMethods()` in the top frame, and can call `connectPersonalAccessToken(remote, remember)` when `fine-grained-pat` is present. Desktop displays the token entry screen. The API for the old Editor's Device Flow is `EditorPreload.localGit`. To roll back, disconnect first if necessary and launch with `TW_PLUS_DESKTOP_GIT_PERSONAL_ACCESS_TOKEN=0`.

#### Credentials from your local Git

If `git` is installed and a `credential.helper` setting applies to the selected GitHub repository, the existing credentials can be used. For each connection, Desktop shows the GitHub account name and the repository, and reads the credentials only after consent. It connects when the account name GitHub returns matches the confirmation screen and the target repository is accessible. The token is held in memory and discarded on disconnect. If the credentials are fetched again, the confirmation screen is shown again.

The Editor passes the remote to `EditorPreload.localGitAuth.getAuthMethods(remote)` and can call `connectGitCredential(remote, login)` when `git-credential-helper` is returned. To roll back, launch with `TW_PLUS_DESKTOP_GIT_CREDENTIAL_HELPER=0`.

A push's `git-receive-pack` POST needs `Git-Push-Id` (a lowercase UUID v4). Before sending upstream, the ID is reserved in a valid session, and if the same ID arrives again it returns `409 PUSH_DUPLICATE`. The reservation is kept for the lifetime of the session. [Shared contract](https://github.com/kubohiroya/turbowarp-plus-editor/issues/316)

The GitHub API routes of the loopback proxy (`/v1/github/<owner>/<repo>/…`) are used to read PR lists, titles and bodies, to submit reviews and to rename a repository. Only `repository-rename` is enabled by default. For the others, in a development launch, give `TW_PLUS_DESKTOP_GIT_GITHUB_API` a comma-separated list of the route groups to enable. Specifying it replaces the default, so include `repository-rename` as well if you also use renaming. An empty value disables all of them.

```sh
TW_PLUS_DESKTOP_GIT_CLIENT_ID=<client ID> TW_PLUS_DESKTOP_GIT_GITHUB_API=pulls-read,review-threads,reviews-body npm run electron:start
```

- `pulls-read`: the PR list (`GET /pulls`) and a single PR (`GET /pulls/<n>`)
- `review-threads`: five fixed GraphQL operations (`POST /graphql/<operation name>`). They submit reviews with file-level threads on `project.source.json`
- `reviews-body`: the review list (`GET /pulls/<n>/reviews`) and submitting a body-only review (`POST /pulls/<n>/reviews`). It is the alternative route for environments where `review-threads` is turned off
- `repository-rename`: renaming the repository (`POST /name`, the body is only `{"name"}`). The Editor calls it when the project name changes ([#681](https://github.com/kubohiroya/turbowarp-plus-editor/issues/681)). It needs a write session and the repository administrator role of the user. The main process checks the repository ID, sends only `name` to `PATCH /repos/{owner}/{repo}`, and moves the session to the new name on success. The GitHub App needs Administration: Read and write (if it is not approved at the installation, `403 ADMINISTRATION_PERMISSION_REQUIRED`). If the name is taken, `409 REPOSITORY_NAME_UNAVAILABLE`. The contract is the same as keybroker's [Repository rename](https://github.com/kubohiroya/keybroker/blob/main/docs/github/git-smart-http.md#repository-rename)

A route in a disabled group returns `404 GITHUB_API_UNAVAILABLE`, and specifying an unknown or duplicated value makes every route return `500 GITHUB_API_MISCONFIGURED`. Removing only `review-threads` stops only the GraphQL routes, and the Editor switches to body-only submission. The Git Smart HTTP routes are not affected by this setting.

Submitting a review needs a session with `review`, which the Editor obtains by passing `true` as the third argument of `authorizeRepository(remote, write, review)`. The GitHub token and node IDs stay in the main process and are not returned to the renderer. One review submission is identified by `Review-Submit-Id` (a lowercase UUID v4), and the record of its steps is kept in the session's memory, separately from `Git-Push-Id`, up to 256 entries in total, and is erased on disconnect, replacement or expiry. The contract for routes, validation, responses and errors is the same as on the Cloudflare side. [GitHub API routes](https://github.com/kubohiroya/hierarchidb/blob/main/packages/backend/bff/docs/git-smart-http.md#github-api-routes)

#### Development verification of repository creation

Set the public client ID of the GitHub App used for creation in `TW_PLUS_DESKTOP_GITHUB_CREATE_CLIENT_ID`. Enable Device Flow and the expiry of user authorization tokens on the App, install it on a personal account or organization used for verification, and approve it. Creating in an organization also requires that the authenticating user has permission to create repositories with the chosen visibility in that organization.

| Operation | Repository permission of the verification App |
| --- | --- |
| Checking the destination and creating the repository | Repository creation: write. Metadata: read |
| Pushing the first commit to the created repository | Contents: read and write |
| Verifying replacement of Topics | Add Administration: write and approve again |

Check separately that a repository created with the creation-only permission is added to the installation targets, and that the first push succeeds. Specify an approved name for a new verification repository, and verify the creation confirmation, matching the ID after creation, the first push and, if Topics are selected, the update. Verifying a public repository also needs the approval for public visibility. [GitHub App permissions](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/choosing-permissions-for-a-github-app) · [APIs for creating personal and organization repositories and updating Topics](https://docs.github.com/en/rest/repos/repos)

To use, during development, a build of `@kubohiroya/turbowarp-plus-editor-auth` that includes the creation contract, specify the absolute path of its `dist/index.js` in `TW_PLUS_DESKTOP_GITHUB_CREATE_AUTH_MODULE`. Distribution needs a dependency version that includes this contract. Verification against a mock GitHub can be run with the following command.

```sh
TW_PLUS_DESKTOP_GITHUB_CREATE_AUTH_MODULE=/absolute/path/to/auth/dist/index.js node --test test/local-git-creation.test.js test/local-git.test.js
```

A creation session is started from `EditorPreload.localGitCreation`. The content to create is approved on Desktop's confirmation screen. The result of creation is recorded encrypted with the OS protection feature. If a response is interrupted, you can check the ID of the empty candidate and resume. The session for the first push is tied to the created ID and the target repository.

#### Creating a PR, CI and merge

With an ordinary GitHub App, allow writing to the target repository and specify the operations in `TW_PLUS_DESKTOP_GIT_PUBLICATION`. Creating a PR needs `pulls-read,pulls-write`. Specify `issues-read` to look up issues, and additionally `issues-write` to create them and to close them after merge. To check CI and merge, add `checks-read,merge`.

```sh
TW_PLUS_DESKTOP_GIT_CLIENT_ID=YOUR_GITHUB_APP_CLIENT_ID \
TW_PLUS_DESKTOP_GIT_PUBLICATION=pulls-read,pulls-write,issues-read,issues-write,checks-read,merge \
TW_PLUS_DESKTOP_GIT_PUBLICATION_MODULE_DIR=/absolute/path/to/editor-git/dist npm run electron:start
```

Install the App on a verification repository and approve it, allowing read of Metadata and read and write of Contents and Pull requests. To look up issues, allow read of Issues, and to also verify creating and closing them, allow read and write. For checking CI, add read of Checks and Commit statuses. Use an existing CI workflow, enable squash merge, and set up the target branch's protection rules with the required checks and reviews. [PR and asynchronous merge API](https://docs.github.com/en/rest/pulls/pulls) · [Issue API](https://docs.github.com/en/rest/issues/issues) · [Checks API](https://docs.github.com/en/rest/checks/runs) · [Commit statuses API](https://docs.github.com/en/rest/commits/statuses)

Create a commit with the Editor's "File" → "Save and commit", and enter the content from "Create / check PR" on that row. The PR content and the scope of operations approved on Desktop's confirmation screen are saved encrypted with the OS protection feature. The Editor pushes a dedicated PR branch, and Desktop advances the queue after confirming that it matches the approved commit. To resume work, connect to GitHub and open "Create / check PR" for the same commit.

On real GitHub, verify in order, in an approved verification repository, the push, PR creation, waiting for CI, checking the merge result and, if selected, closing the issue.

To use native PR stacks, add `stacks` to `TW_PLUS_DESKTOP_GIT_PUBLICATION`. The existing parent PR must be open in the same repository. If it already belongs to a stack, choose the top one. The confirmation screen shows the parent PR number, the parent branch and commit, and the stack's target. When all lower PRs have been merged on GitHub, the full diff of the child PR still matches after the target is updated, and the CI and review conditions of the new commit are met, the merge of the approved child PR proceeds. When the full diff cannot be confirmed, as with binary assets, it creates the PR and the stack and pauses automatic merging. [GitHub stacks API](https://docs.github.com/en/rest/pulls/stacks) · [Merge conditions for stacks](https://docs.github.com/en/pull-requests/reference/stacked-pull-requests)

For mock verification during development, specify `TW_PLUS_DESKTOP_GIT_PUBLICATION_MODULE_DIR` and run `node --test test/local-git-publication.test.js`. Distribution needs a dependency version of `@kubohiroya/turbowarp-plus-editor-git` that includes the PR queue and GitHub connection. To roll back, remove `TW_PLUS_DESKTOP_GIT_PUBLICATION` and restart.

## Development profile

The default storage location on macOS is `~/Library/Application Support/TurboWarp Plus Desktop`. For individual verification you can specify a new directory in `TW_PLUS_DESKTOP_DATA_DIR`.

```sh
profile_dir=$(mktemp -d)
TW_PLUS_DESKTOP_DATA_DIR="$profile_dir" npm run electron:start
```

To try project isolation, add `TW_PLUS_DESKTOP_PROJECT_ISOLATION=1` to the same launch command. To clean up a profile after verification, close all windows and the launcher, and check the directory you created for the verification.

## Command-line arguments and startup environment variables

- `turbowarp-plus-desktop project.sb3 [project2.sb3 …]`: opens the files passed as arguments (arguments that start with `--` and macOS `-psn_` arguments are ignored). If the app is already running, it opens them in a new window of that app. From `electron:start`, pass them as in `npm run electron:start -- project.sb3`.
- `--fullscreen`: starts the project to open (or the new window, when no file is passed) in the editor's full screen display. It is not the OS's full screen.
- `TW_DISABLE_UPDATE_CHECKER=1` (any non-empty value): does not check for updates regardless of the settings. Use it to confirm behavior in an environment where a distribution build shows no update notice, or for verification launches.
- `TW_PLUS_DESKTOP_DOCUMENT_CSP=1`: adds the Content-Security-Policy for the main document (`object-src 'none'`, `base-uri 'none'`, `frame-ancestors 'none'`, a ban on scripts from HTML attributes and so on) and `X-Frame-Options: DENY` to the `tw-editor` Editor itself (`gui/gui.html`, `plus-gui/gui.html`) and the Packager's `standalone.html`. It is not added by default. Scripts loaded from URLs by existing extensions and the VM compiler's dynamic code are allowed so that they keep working under this policy.

## Following upstream

The adopted commit of the [official TurboWarp Desktop](https://github.com/TurboWarp/desktop) is recorded, and on each update `package-lock.json`, the source and integrity of bundled assets, and the licenses are checked. Desktop's startup, profile isolation, and loading and saving of projects are checked again on the adopted version.
