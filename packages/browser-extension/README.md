# CampusOS browser extension foundation

This directory contains a loadable development Manifest V3 bundle source. The popup requires a user click to authorize/revoke one HTTPS origin for a selected source, preview selected text, send selected text to the desktop for review, or explicitly preview/stage metadata from the current page. Page metadata is extracted only from visible semantic HTML tables with recognized column headings. zdbk requires visible application ID/title/status headings; PTA requires course/title headings and preserves ambiguous status/score as raw metadata. It reads no form values, answers, code, hidden page state, cross-frame content, or background pages. Unsupported or ambiguous layouts fail closed. This adapter is experimental; no real zdbk/PTA page or selector layout has been validated, so fixture success does not establish real-site support.

The extension uses `activeTab` and `scripting`; no host permission is active by default. The service worker verifies the actual active tab and top-frame URL, then the Native Host independently validates the restricted payload. Metadata preview is non-persistent; staging sends a transient draft to the desktop for explicit review and save.

Build an unpacked extension and Native Host files with `node scripts/build-extension.mjs --site-origin pta=https://<authorized-host>`. Add `--site-origin zdbk=https://<authorized-host>` for another exact origin. Supply the actual 32-character extension ID with `--extension-id <id>` to generate the Native Messaging host manifest. Site origins must be explicit exact HTTPS origins; wildcard patterns and broad required host permissions are rejected. Build outputs go to `out/campusos-extension` and `out/campusos-native-host` by default. The script does not install the extension or register the Native Host. Configure `CAMPUSOS_HOST_DIR` for the Native Host process to reach a running CampusOS local host.

Native Messaging uses standard little-endian framed messages, limited to 256 KiB. Missing action means preview; `stage` is a separate fixed operation and cannot select an arbitrary CampusOS operation. Preview calls `capture.preview`; staging calls `capture.stage` under the separately granted `browser-extension` client scope. Staging returns only a draft ID and expiry metadata to the browser; selected text remains in the transient, account-bound desktop review draft and does not enter Inbox until an explicit desktop review action. Preview and staging have separate desktop grants. The Host reads allowed origins from generated `host-config.json`. Live zdbk/PTA selectors and real site origins are intentionally absent. `node scripts/campus-site-fixture.mjs` replays synthetic application/assignment snapshots through the local state engine; it does not read a browser or website. T14/T15 real-page adapters and live validation remain unimplemented.

## Local synthetic browser acceptance

With the Playwright-pinned full Chromium runtime in the ignored `dist/local-browsers` directory, run from the repository root:

```bash
PLAYWRIGHT_BROWSERS_PATH="$PWD/dist/local-browsers" node packages/browser-extension/test/chromium-acceptance.mjs
```

The test loads the actual MV3 worker and popup in a disposable Chromium profile. Both HTTPS fixture pages are fulfilled locally; other page requests are blocked. With no `CAMPUSOS_TEST_EXECUTABLE`, a synthetic Unix RPC endpoint receives the actual browser-launched Native Messaging host request and returns a synthetic preview. To test against the packaged desktop app, set `CAMPUSOS_TEST_EXECUTABLE` to its executable path:

```bash
PLAYWRIGHT_BROWSERS_PATH="$PWD/dist/local-browsers" \
CAMPUSOS_TEST_EXECUTABLE="$PWD/dist/macos-local/mac-arm64/CampusOS Local Test.app/Contents/MacOS/CampusOS Local Test" \
node packages/browser-extension/test/chromium-acceptance.mjs
```

That mode launches the packaged app with `CAMPUSOS_E2E_FIXTURE=1`, `CAMPUSOS_FIXTURE_OFFLINE=1`, `CAMPUSOS_FIXTURE_USER_DATA` and `CAMPUSOS_LOCAL_HOST=1`, using disposable fixture profiles. It checks independent denial before desktop grants, preview-only behavior, staging denial without its separate grant, and metadata-only stage response after granting it. Inbox revision and record count must stay unchanged for both paths. It also checks denial for an ungranted browser origin and after revoking the host client. The temporary test manifest pregrants browser host permissions, so browser permission prompts/removal are not tested. Removing its required browser grant may report `PERMISSION_ERROR`; the test still requires the application's grant to be removed and subsequent reads denied.

Both modes build and launch the real Native Messaging host process. Its registration manifest is written below the disposable Chromium `--user-data-dir` in `NativeMessagingHosts/`; its executable wrapper and bundle are temporary. The synthetic mode uses a scoped fake credential/socket, while packaged-app mode points the wrapper at the app's real local host and grants, with synthetic data only. Staging creates only a transient review draft; it does not call Inbox persistence or any submission/messaging operation. Actual desktop-host startup and stage lifecycle are exercised only in packaged-app mode. Live-site support and browser permission prompts remain unverified. Temporary profiles, registration, wrapper, bundle, credentials and sockets are removed on exit; production browser settings are unchanged.
