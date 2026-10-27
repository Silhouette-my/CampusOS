#!/usr/bin/env node
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createServer } from "node:net";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const browserPath = process.env.PLAYWRIGHT_BROWSERS_PATH;
if (!browserPath) throw new Error("PLAYWRIGHT_BROWSERS_PATH must point at the pinned local Playwright runtime");
const chromiumExecutable = process.env.CAMPUSOS_CHROMIUM_EXECUTABLE;

const requireFromCore = createRequire(join(root, "packages/core/package.json"));
const { chromium } = requireFromCore("playwright");
const { _electron: electron } = requireFromCore("@playwright/test");
const primaryOrigin = "https://synthetic.example";
const secondaryOrigin = "https://other.synthetic.example";
const fixtureOrigins = new Set([primaryOrigin, secondaryOrigin]);
const packagedExecutable = process.env.CAMPUSOS_TEST_EXECUTABLE;
// macOS Unix sockets have a short path limit, so keep the synthetic RPC socket
// below a short /private/tmp path instead of the per-user long TMPDIR path.
const temporaryRoot = await mkdtemp("/private/tmp/cba-");
const extensionDir = join(temporaryRoot, "extension");
const nativeHostDir = join(temporaryRoot, "native-host");
const userDataDir = join(temporaryRoot, "profile");
// Electron's fixture guard requires its user-data dir to be a canonical
// campusos-* directory directly under the OS temp root.
const appUserDataDir = await realpath(await mkdtemp(join(tmpdir(), "campusos-b-")));
// Chromium's user-level native host directory is below its user-data directory
// (verified in chrome/common/chrome_paths.cc), so this stays inside the isolated
// Playwright profile without touching macOS-wide or signed-in-user settings.
const nativeManifestDirectory = join(userDataDir, "NativeMessagingHosts");
const runtimeHostDirectory = join(temporaryRoot, "h");
const nativeRequests = [];
let context;
let hostServer;
let app;
let appPage;
let appHostDirectory;
let inboxBefore;

try {
  const built = spawnSync(process.execPath, [
    join(root, "scripts/build-extension.mjs"),
    "--out-dir", extensionDir,
    "--host-dir", nativeHostDir,
    "--site-origin", `pta=${primaryOrigin}`,
    "--site-origin", `pta=${secondaryOrigin}`
  ], { cwd: root, encoding: "utf8" });
  if (built.status !== 0) throw new Error(`EXTENSION_BUILD_FAILED\n${built.stderr || built.stdout}`);

  // Headless Chromium cannot show the optional-permission confirmation UI.
  // Pregrant only synthetic fixture origins in this disposable bundle; the
  // production manifest defaults and popup authorization flow stay untouched.
  const manifestPath = join(extensionDir, "manifest.json");
  const testManifest = JSON.parse(await readFile(manifestPath, "utf8"));
  testManifest.host_permissions = [...fixtureOrigins].map((origin) => `${origin}/*`);
  testManifest.optional_host_permissions = [];
  await writeFile(manifestPath, `${JSON.stringify(testManifest, null, 2)}\n`);

  if (!packagedExecutable) hostServer = createServer((socket) => {
    let input = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      input += chunk;
      const newline = input.indexOf("\n");
      if (newline < 0) return;
      const line = input.slice(0, newline);
      try {
        const request = JSON.parse(line);
        nativeRequests.push(request);
        assert.equal(request.version, 1);
        assert.equal(request.clientId, "browser-extension");
        assert.ok(["capture.preview", "capture.stage"].includes(request.operation));
        assert.equal(request.token, "a".repeat(64));
        assert.equal(request.args.source, "pta");
        assert.deepEqual(request.args.page, { origin: primaryOrigin, path: "/course/work" });
        assert.equal(Number.isFinite(Date.parse(request.args.observedAt)), true);
        if (request.args.siteSnapshot) {
          const snapshot = request.args.siteSnapshot;
          assert.equal(snapshot.kind, "pta.assignments.v1");
          assert.equal(snapshot.attemptedAt, request.args.observedAt);
          assert.equal(snapshot.observedAt, request.args.observedAt);
          assert.deepEqual(snapshot.assignments, [{
            sourceId: snapshot.assignments[0].sourceId, title: "Synthetic Assignment", courseName: "Synthetic Course",
            dueAt: "2026-10-20T08:00:00.000Z", submissionStatus: "unknown",
            rawSubmissionStatus: "等待评分", rawScore: "0"
          }]);
          assert.equal(snapshot.assignments[0].sourceId, "fixture-set-1");
          assert.match(request.args.selection, /PTA 当前页作业元数据/);
          assert.doesNotMatch(request.args.selection, /do-not-copy|answer|code/i);
        } else {
          assert.equal(request.args.selection, "Synthetic selected text for CampusOS acceptance");
          assert.deepEqual(Object.keys(request.args).sort(), ["observedAt", "page", "selection", "source"]);
        }
        const data = request.operation === "capture.preview"
          ? { schemaVersion: 1, ok: true, preview: { previewId: "synthetic-local-host-preview", source: "manual", persisted: false } }
          : { staged: true, id: "synthetic-draft-1", expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString() };
        socket.end(`${JSON.stringify({
          version: 1,
          id: request.id,
          data,
          requiresDesktopHost: true
        })}\n`);
      } catch (error) {
        socket.end(`${JSON.stringify({ version: 1, id: null, error: { code: "INVALID_REQUEST" } })}\n`);
        if (error instanceof assert.AssertionError) process.nextTick(() => { throw error; });
      }
    });
  });
  if (!packagedExecutable) {
    await mkdir(runtimeHostDirectory, { recursive: true, mode: 0o700 });
    await chmod(runtimeHostDirectory, 0o700);
    await writeFile(join(runtimeHostDirectory, "client-browser-extension.json"), JSON.stringify({
      version: 1,
      token: "a".repeat(64),
      clientId: "browser-extension",
      scopes: ["capture.preview", "capture.stage"]
    }), { mode: 0o600 });
    await new Promise((resolveListen, reject) => {
      hostServer.once("error", reject);
      hostServer.listen(join(runtimeHostDirectory, "host.sock"), resolveListen);
    });
    await chmod(join(runtimeHostDirectory, "host.sock"), 0o600);
  } else {
    app = await electron.launch({
      executablePath: resolve(packagedExecutable),
      args: [`--user-data-dir=${appUserDataDir}`],
      env: {
        ...process.env,
        CAMPUSOS_E2E_FIXTURE: "1",
        CAMPUSOS_FIXTURE_OFFLINE: "1",
        CAMPUSOS_FIXTURE_USER_DATA: appUserDataDir,
        CAMPUSOS_LOCAL_HOST: "1"
      }
    });
    assert.equal(await app.evaluate(({ app: electronApp }) => electronApp.isPackaged), true);
    appPage = await app.firstWindow({ timeout: 15_000 });
    await appPage.waitForFunction(() => Boolean(window.campusos?.hubTools?.status && window.campusos?.inbox?.load));
    const status = await appPage.evaluate(() => window.campusos.hubTools.status());
    assert.equal(status.available, true);
    assert.equal(status.requiresDesktopHost, true);
    assert.equal(typeof status.directory, "string");
    appHostDirectory = status.directory;
    inboxBefore = await appPage.evaluate(() => window.campusos.inbox.load());
  }

  context = await chromium.launchPersistentContext(userDataDir, {
    ...(chromiumExecutable ? { executablePath: chromiumExecutable } : { channel: "chromium" }),
    headless: true,
    ignoreDefaultArgs: ["--disable-extensions"],
    args: [
      `--disable-extensions-except=${extensionDir}`,
      `--load-extension=${extensionDir}`,
      "--disable-background-networking",
      "--disable-sync",
      "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost"
    ]
  });
  context.on("page", (page) => {
    page.on("pageerror", (error) => console.error(`BROWSER_PAGE_ERROR ${page.url()} ${error.message}`));
  });

  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.protocol === "chrome-extension:" || url.protocol === "about:") return route.continue();
    if (fixtureOrigins.has(url.origin)) {
      return route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: "<!doctype html><html><head><title>Synthetic fixture</title></head><body><p id=\"fixture\">Synthetic selected text for CampusOS acceptance</p><table><thead><tr><th>作业编号</th><th>课程</th><th>作业名称</th><th>截止时间</th><th>提交状态</th><th>得分</th></tr></thead><tbody><tr><td>fixture-set-1</td><td>Synthetic Course</td><td>Synthetic Assignment</td><td>2026-10-20T16:00:00+08:00</td><td>等待评分</td><td>0</td></tr></tbody></table><form><textarea>do-not-copy answer</textarea></form></body></html>"
      });
    }
    return route.abort("blockedbyclient");
  });

  let worker = context.serviceWorkers().find((item) => item.url().endsWith("/service-worker.js"));
  if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 10_000 });
  assert.ok(worker.url().startsWith("chrome-extension://"), "the real MV3 worker must load");

  const fixturePage = await context.newPage();
  await fixturePage.goto(`${primaryOrigin}/course/work`);
  await fixturePage.locator("#fixture").selectText();
  assert.equal(await fixturePage.evaluate(() => getSelection()?.toString()), "Synthetic selected text for CampusOS acceptance");

  const extensionId = await worker.evaluate(() => chrome.runtime.id);
  const withId = spawnSync(process.execPath, [
    join(root, "scripts/build-extension.mjs"),
    "--out-dir", extensionDir,
    "--host-dir", nativeHostDir,
    "--extension-id", extensionId,
    "--site-origin", `pta=${primaryOrigin}`,
    "--site-origin", `pta=${secondaryOrigin}`
  ], { cwd: root, encoding: "utf8" });
  if (withId.status !== 0) throw new Error(`NATIVE_HOST_BUILD_FAILED\n${withId.stderr || withId.stdout}`);

  const wrapperPath = join(nativeHostDir, "native-host-test-wrapper.sh");
  const activeHostDirectory = appHostDirectory ?? runtimeHostDirectory;
  const wrapper = `#!/bin/sh\nCAMPUSOS_HOST_DIR='${activeHostDirectory}' exec '${process.execPath}' '${join(nativeHostDir, "campusos-native-host.mjs")}'\n`;
  await writeFile(wrapperPath, wrapper, { mode: 0o700 });
  await chmod(wrapperPath, 0o700);
  const nativeManifestPath = join(nativeHostDir, "com.harrylinner.campusos.json");
  const nativeManifest = JSON.parse(await readFile(nativeManifestPath, "utf8"));
  nativeManifest.path = wrapperPath;
  await mkdir(nativeManifestDirectory, { recursive: true, mode: 0o700 });
  await writeFile(join(nativeManifestDirectory, "com.harrylinner.campusos.json"), `${JSON.stringify(nativeManifest, null, 2)}\n`, { mode: 0o600 });

  const popupPagePromise = context.waitForEvent("page", { timeout: 10_000 });
  await worker.evaluate(async (popupUrl) => {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!active || !Number.isInteger(active.windowId)) throw new Error("SYNTHETIC_TAB_NOT_ACTIVE");
    await chrome.tabs.create({ url: popupUrl, active: false, windowId: active.windowId });
  }, `chrome-extension://${extensionId}/popup.html`);
  const popup = await popupPagePromise;
  await popup.waitForURL(`chrome-extension://${extensionId}/popup.html`);
  assert.ok(popup, "the built extension popup page must load");
  await popup.locator("#source").selectOption("pta");

  const fixtureTabId = await worker.evaluate(async () => {
    const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!active || !Number.isInteger(active.id)) throw new Error("SYNTHETIC_TAB_NOT_ACTIVE");
    return active.id;
  });
  await worker.evaluate((id) => chrome.tabs.update(id, { active: true }), fixtureTabId);
  await popup.locator("#authorize").click();
  await popup.waitForFunction(() => document.querySelector("#status")?.textContent?.includes("Authorized pta at https://synthetic.example"));

  const initialGrant = await worker.evaluate(async () => ({
    browserPermission: await chrome.permissions.contains({ origins: ["https://synthetic.example/*"] }),
    records: (await chrome.storage.local.get("campusosSiteAuthorizations")).campusosSiteAuthorizations ?? []
  }));
  assert.equal(initialGrant.browserPermission, true);
  assert.ok(initialGrant.records.some((item) => item.source === "pta" && item.origin === primaryOrigin));
  assert.ok(!initialGrant.records.some((item) => item.origin === secondaryOrigin));

  if (packagedExecutable) {
    // The browser origin grant is independent from desktop preview and staging grants.
    await popup.locator("#capture").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent === "PERMISSION_DENIED");
    await popup.locator("#stage").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent === "PERMISSION_DENIED");
    const inboxAfterHostGrantDenied = await appPage.evaluate(() => window.campusos.inbox.load());
    assert.equal(inboxAfterHostGrantDenied.revision, inboxBefore.revision);
    assert.equal(inboxAfterHostGrantDenied.records.length, inboxBefore.records.length);
    await appPage.evaluate(() => window.campusos.hubTools.grant({ clientId: "browser-extension", operations: ["capture.preview"] }));
  }

  await popup.locator("#capture").click();
  await popup.waitForFunction(() => document.querySelector("#status")?.textContent === "Preview only; nothing was committed.", undefined, { timeout: 10_000 });
  assert.equal(await popup.locator("#status").innerText(), "Preview only; nothing was committed.", "real Native Messaging preview must succeed");
  const preview = JSON.parse(await popup.locator("#preview").innerText());
  if (packagedExecutable) {
    assert.equal(preview.text, "Synthetic selected text for CampusOS acceptance");
    assert.equal(preview.source, "manual");
    assert.equal(preview.sourceRef, `${primaryOrigin}/course/work`);
    assert.equal(preview.title, "pta 页面选文");
    const inboxAfterPreview = await appPage.evaluate(() => window.campusos.inbox.load());
    assert.equal(inboxAfterPreview.revision, inboxBefore.revision, "preview must not advance Inbox revision");
    assert.equal(inboxAfterPreview.records.length, inboxBefore.records.length, "preview must not persist an Inbox record");
    await popup.locator("#stage").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent === "PERMISSION_DENIED");
    await appPage.evaluate(async () => {
      await window.campusos.hubTools.revoke("browser-extension");
      await window.campusos.hubTools.grant({ clientId: "browser-extension", operations: ["capture.preview", "capture.stage"] });
    });
    await popup.locator("#stage").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent?.startsWith("已发送到桌面待审核，有效期至 "));
    const stageMetadata = JSON.parse(await popup.locator("#preview").innerText());
    assert.deepEqual(Object.keys(stageMetadata).sort(), ["expiresAt", "id"]);
    assert.equal(typeof stageMetadata.id, "string");
    assert.equal(Number.isFinite(Date.parse(stageMetadata.expiresAt)), true);
    const inboxAfterStage = await appPage.evaluate(() => window.campusos.inbox.load());
    assert.equal(inboxAfterStage.revision, inboxBefore.revision, "staging must not commit an Inbox record");
    assert.equal(inboxAfterStage.records.length, inboxBefore.records.length, "staging must remain outside persisted Inbox records");
    const hubBeforeSite = await appPage.evaluate(() => window.campusos.hub.load());
    await popup.locator("#inspect-site").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent === "当前页元数据预览完成；尚未保存。");
    const sitePreview = JSON.parse(await popup.locator("#preview").innerText());
    assert.equal(sitePreview.capture.siteSnapshot.kind, "pta.assignments.v1");
    assert.equal(sitePreview.capture.siteSnapshot.assignments[0].sourceId, "fixture-set-1");
    assert.equal(sitePreview.capture.siteSnapshot.assignments[0].rawScore, "0");
    assert.equal(await appPage.evaluate(() => window.campusos.siteCapture.pending()), null);
    await popup.locator("#stage-site").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent?.startsWith("页面元数据已发送到桌面待审核，有效期至 "));
    const sitePending = await appPage.evaluate(() => window.campusos.siteCapture.pending());
    assert.equal(sitePending.source, "pta");
    assert.equal(sitePending.recordCount, 1);
    assert.ok(!Object.hasOwn(sitePending, "capture"), "pending notifications expose only metadata");
    assert.equal((await appPage.evaluate(() => window.campusos.hub.load())).items.length, hubBeforeSite.items.length);
    await appPage.evaluate(input => window.campusos.siteCapture.review(input), { id: sitePending.id, expectedAccountId: sitePending.accountId });
    assert.equal((await appPage.evaluate(() => window.campusos.hub.load())).items.length, hubBeforeSite.items.length);
    await appPage.evaluate(input => window.campusos.siteCapture.confirm(input), { id: sitePending.id, expectedAccountId: sitePending.accountId });
    const hubAfterSite = await appPage.evaluate(() => window.campusos.hub.load());
    const imported = hubAfterSite.items.find(item => item.source.connector === "pta" && item.source.sourceId === "fixture-set-1");
    assert.equal(imported.submissionEvidence.status, "unknown", "waiting-for-grading text alone does not establish a verified submission");
    assert.equal(imported.submissionEvidence.rawStatus, "等待评分");
    assert.equal(imported.workState, "not_started");
    assert.equal(hubAfterSite.items.length, hubBeforeSite.items.length + 1);
  } else {
    assert.equal(preview.preview.previewId, "synthetic-local-host-preview");
    assert.equal(nativeRequests.length, 1, "the actual Chromium Native Messaging host reached the local RPC endpoint");
    assert.equal(nativeRequests[0].args.selection, "Synthetic selected text for CampusOS acceptance");
    assert.equal(nativeRequests[0].args.page.origin, primaryOrigin);
    assert.equal(nativeRequests[0].args.page.path, "/course/work");
    assert.equal(nativeRequests[0].operation, "capture.preview");
    assert.equal(nativeRequests[0].clientId, "browser-extension");
    assert.equal(nativeRequests[0].requiresDesktopHost, undefined);
    await popup.locator("#stage").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent?.startsWith("已发送到桌面待审核，有效期至 "));
    const stageMetadata = JSON.parse(await popup.locator("#preview").innerText());
    assert.deepEqual(Object.keys(stageMetadata).sort(), ["expiresAt", "id"]);
    assert.equal(typeof stageMetadata.id, "string");
    assert.equal(Number.isFinite(Date.parse(stageMetadata.expiresAt)), true);
    assert.equal(nativeRequests.length, 2);
    assert.equal(nativeRequests[1].operation, "capture.stage");
    await popup.locator("#inspect-site").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent === "当前页元数据预览完成；尚未保存。");
    const sitePreview = JSON.parse(await popup.locator("#preview").innerText());
    assert.equal(sitePreview.preview.previewId, "synthetic-local-host-preview");
    assert.equal(nativeRequests.length, 3, "the active-page metadata preview reaches the local RPC endpoint");
    assert.equal(nativeRequests[2].operation, "capture.preview");
    assert.equal(nativeRequests[2].args.siteSnapshot?.kind, "pta.assignments.v1");
    await popup.locator("#stage-site").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent?.startsWith("页面元数据已发送到桌面待审核，有效期至 "));
    assert.equal(nativeRequests.length, 4, "explicit metadata staging reaches the separate capture.stage grant");
    assert.equal(nativeRequests[3].operation, "capture.stage");
  }

  await fixturePage.goto(`${secondaryOrigin}/course/work`);
  await fixturePage.locator("#fixture").selectText();
  await worker.evaluate((id) => chrome.tabs.update(id, { active: true }), fixtureTabId);
  await popup.locator("#capture").click();
  await popup.waitForFunction(() => document.querySelector("#status")?.textContent === "PERMISSION_REQUIRED");
  if (!packagedExecutable) assert.equal(nativeRequests.length, 4, "an ungranted origin must not reach Native Messaging");

  await fixturePage.goto(`${primaryOrigin}/course/work`);
  await worker.evaluate((id) => chrome.tabs.update(id, { active: true }), fixtureTabId);
  await popup.locator("#revoke").click();
  await popup.waitForFunction(() => ["Revoked pta at https://synthetic.example", "PERMISSION_ERROR"].includes(document.querySelector("#status")?.textContent ?? ""));
  const revokeStatus = await popup.locator("#status").innerText();
  const revoked = await worker.evaluate(async () => ({
    browserPermission: await chrome.permissions.contains({ origins: ["https://synthetic.example/*"] }),
    records: (await chrome.storage.local.get("campusosSiteAuthorizations")).campusosSiteAuthorizations ?? []
  }));
  assert.equal(revoked.browserPermission, true, "test-only required host permission remains in the disposable manifest");
  assert.ok(!revoked.records.some((item) => item.source === "pta" && item.origin === primaryOrigin));
  if (packagedExecutable) {
    await fixturePage.locator("#fixture").selectText();
    await worker.evaluate((id) => chrome.tabs.update(id, { active: true }), fixtureTabId);
    await popup.locator("#authorize").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent?.includes("Authorized pta at https://synthetic.example"));
    await appPage.evaluate(() => window.campusos.hubTools.revoke("browser-extension"));
    await popup.locator("#capture").click();
    await popup.waitForFunction(() => {
      const status = document.querySelector("#status")?.textContent ?? "";
      return status !== "Authorized pta at https://synthetic.example";
    });
    assert.equal(await popup.locator("#status").innerText(), "PERMISSION_DENIED", "revoked host client grant denies the preview");
    const inboxAfterHostGrantRevoked = await appPage.evaluate(() => window.campusos.inbox.load());
    assert.equal(inboxAfterHostGrantRevoked.revision, inboxBefore.revision);
    assert.equal(inboxAfterHostGrantRevoked.records.length, inboxBefore.records.length);
  } else {
    await popup.locator("#capture").click();
    await popup.waitForFunction(() => document.querySelector("#status")?.textContent === "PERMISSION_REQUIRED");
    assert.equal(nativeRequests.length, 4, "revoked origin must not reach Native Messaging");
  }

  console.log(JSON.stringify({
    result: "passed",
    browser: "Playwright Chromium headless, real extension MV3 worker",
    pageOrigins: [...fixtureOrigins],
    nativeMessaging: "actual browser-launched host process and framed request",
    campusRpc: packagedExecutable ? "real packaged CampusOS desktop host in offline fixture profile" : "isolated synthetic Unix-socket endpoint; preview and staging operations",
    exactOriginGrant: true,
    otherOriginDeniedBeforeNativeMessaging: true,
    revokeRemovedCampusOSGrant: true,
    ...(packagedExecutable ? { inboxRevisionUnchanged: true, inboxRecordCountUnchanged: true, revokedHostGrantDenied: true } : {}),
    revokeStatus,
    browserPermissionSetup: "test-only required permissions for fixture origins; browser prompt and permission removal not tested",
    isolation: packagedExecutable ? "browser profile/registration/extension bundle in one temporary root; app uses a separate canonical campusos-* OS temp fixture profile" : "profile, native host registration, host bundle, credentials and RPC socket under one temporary directory",
    network: "all requests except the two fulfilled fixtures were blocked"
  }, null, 2));
} finally {
  await context?.close();
  await app?.close();
  if (hostServer) await new Promise((resolveClose) => hostServer.close(resolveClose));
  await rm(temporaryRoot, { recursive: true, force: true });
  await rm(appUserDataDir, { recursive: true, force: true });
}
