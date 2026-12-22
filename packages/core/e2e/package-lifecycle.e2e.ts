import { expect, test, _electron as electron } from "@playwright/test";
import { mkdir, mkdtemp, realpath, rename, rm, stat } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { campusRequest } from "../../../scripts/campus-sdk";
import { prepareFixtureWorkspace } from "./fixtureWorkspace";
import { attachRendererGuard } from "./rendererGuard";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const launchFixture = (userDataPath: string, executablePath = process.env.CAMPUSOS_TEST_EXECUTABLE) => {
  return electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [join(packageRoot, "out/main/main.js")]), `--user-data-dir=${userDataPath}`],
    env: { ...process.env, CAMPUSOS_E2E_FIXTURE: "1", CAMPUSOS_FIXTURE_OFFLINE: "1", CAMPUSOS_FIXTURE_USER_DATA: userDataPath, CAMPUSOS_LOCAL_HOST: "1" }
  });
};

test("packaged app restart preserves encrypted Inbox, confirmed schedule, and revoked client credentials", async () => {
  test.setTimeout(120_000);
  const userDataPath = await realpath(await mkdtemp(join(tmpdir(), "campusos-p-")));
  let app: Awaited<ReturnType<typeof launchFixture>> | undefined;
  try {
    app = await launchFixture(userDataPath);
    if (process.env.CAMPUSOS_TEST_EXECUTABLE) expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    let page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);
    await prepareFixtureWorkspace(page);
    await page.getByRole("button", { name: "本地收件箱", exact: true }).click();

    const tools = await page.evaluate(() => window.campusos.hubTools!.status());
    expect(tools.available).toBe(true);
    const sdk = { directory: tools.directory!, timeoutMs: 5_000 };
    await page.evaluate(() => window.campusos.hubTools!.grant({ clientId: "lifecycle-test", operations: ["inbox.list"] }));

    const body = "合成生命周期私密正文：仅验证加密持久化";
    const scheduledTitle = "清理后日程仍保留";
    const retainedTitle = "进程重启后保留的事项";
    const inbox = page.getByRole("region", { name: "收件箱", exact: true });
    await inbox.getByText("主动捕获与 AI 审核", { exact: true }).click();
    await inbox.getByLabel("捕获标题", { exact: true }).fill(scheduledTitle);
    await inbox.getByLabel("捕获原文", { exact: true }).fill(body);
    await inbox.getByRole("button", { name: "预览候选", exact: true }).click();
    await inbox.getByRole("button", { name: "确认保存到入箱", exact: true }).click();
    await expect(inbox.locator("li").filter({ hasText: scheduledTitle })).toHaveCount(1);

    const record = await page.evaluate(title => window.campusos.inbox!.load().then(state => state.records.find(item => item.title === title)!), scheduledTitle);
    await inbox.locator("li").filter({ hasText: record.title }).getByRole("button", { name: "确认日程时间…", exact: true }).click();
    await inbox.getByLabel("候选日程开始", { exact: true }).fill("2026-10-22T17:00:00+08:00");
    await inbox.getByLabel("候选日程结束", { exact: true }).fill("2026-10-22T18:00:00+08:00");
    await inbox.getByRole("button", { name: "确认加入日程", exact: true }).click();
    await inbox.getByLabel("入箱记录状态", { exact: true }).selectOption("processed");
    await inbox.locator("li").filter({ hasText: record.title }).locator("details").locator("summary").click();
    await expect(inbox.locator("li").filter({ hasText: record.title }).getByText("已由你确认加入日程", { exact: true })).toBeVisible();
    const scheduledRecord = await page.evaluate(id => window.campusos.inbox!.load().then(state => state.records.find(item => item.id === id)!), record.id);
    expect(scheduledRecord.scheduledTaskId).toBeTruthy();

    const calendarBefore = await page.evaluate(() => window.campusos.schedule!.loadTasks());
    expect(calendarBefore.tasks.some(item => item.title.includes(record.title))).toBe(true);

    const workspaceLifecycle = await page.evaluate(async recordId => {
      const inbox = window.campusos.inbox!;
      let state = await inbox.load();
      state = await inbox.mutate({ kind: "workspace", name: "合成生命周期工作区", workspaceKind: "course" });
      const workspace = state.workspaces.at(-1)!;
      const hubItem = (await window.campusos.hub!.load())!.items[0]!;
      state = await inbox.mutate({ kind: "workspace-items", workspaceId: workspace.id, itemIds: [hubItem.id] });
      state = await inbox.mutate({ kind: "assign", id: recordId, workspaceId: workspace.id, linkedItemId: hubItem.id });
      const beforeDelete = state.records.find(item => item.id === recordId)!;
      state = await inbox.mutate({ kind: "workspace-delete", workspaceId: workspace.id, expectedRevision: state.revision, expectedAccountId: state.accountId });
      const afterDelete = state.records.find(item => item.id === recordId)!;
      return { beforeDelete, afterDelete, workspaceStillPresent: state.workspaces.some(item => item.id === workspace.id) };
    }, record.id);
    expect(workspaceLifecycle.beforeDelete).toMatchObject({ linkedItemId: expect.any(String), scheduledTaskId: scheduledRecord.scheduledTaskId, workspaceId: expect.any(String) });
    expect(workspaceLifecycle.afterDelete).toMatchObject({ id: record.id, linkedItemId: workspaceLifecycle.beforeDelete.linkedItemId, scheduledTaskId: scheduledRecord.scheduledTaskId, workspaceId: null, text: body });
    expect(workspaceLifecycle.workspaceStillPresent).toBe(false);

    await inbox.getByLabel("入箱记录状态", { exact: true }).selectOption("open");
    await inbox.getByLabel("捕获标题", { exact: true }).fill(retainedTitle);
    await inbox.getByLabel("捕获原文", { exact: true }).fill("合成的未处理正文，重启后仍应保留。");
    await inbox.getByRole("button", { name: "预览候选", exact: true }).click();
    await inbox.getByRole("button", { name: "确认保存到入箱", exact: true }).click();
    const cleanup = await page.evaluate(async () => {
      const state = await window.campusos.inbox!.load();
      return window.campusos.inbox!.mutate({ kind: "cleanup-processed", workspaceId: null, expectedRevision: state.revision, expectedAccountId: state.accountId });
    });
    expect(cleanup.records.map(item => item.title)).toEqual([retainedTitle]);
    expect(cleanup.records[0]).toMatchObject({ processed: false, workspaceId: null });
    expect((await page.evaluate(() => window.campusos.schedule!.loadTasks())).tasks.some(item => item.title.includes(scheduledTitle))).toBe(true);

    await page.evaluate(() => window.campusos.hubTools!.revoke("lifecycle-test"));
    await expect(campusRequest("inbox.list", {}, { ...sdk, clientId: "lifecycle-test" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });

    const pidBefore = app.process().pid;
    await app.close();
    app = await launchFixture(userDataPath);
    expect(app.process().pid).not.toBe(pidBefore);
    if (process.env.CAMPUSOS_TEST_EXECUTABLE) expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);

    const restoredInbox = await page.evaluate(() => window.campusos.inbox!.load());
    const restoredRecord = restoredInbox.records.find(item => item.title === retainedTitle);
    expect(restoredRecord).toMatchObject({ text: "合成的未处理正文，重启后仍应保留。", processed: false, scheduledTaskId: null });
    const restoredTasks = await page.evaluate(() => window.campusos.schedule!.loadTasks());
    expect(restoredTasks.tasks.some(item => item.title.includes(scheduledTitle))).toBe(true);
    const databasePath = join(userDataPath, "campusos.sqlite");
    const encryptedDb = new DatabaseSync(databasePath, { readOnly: true });
    try {
      const persistedRows = encryptedDb.prepare("SELECT state_json FROM hub_local_state").all() as { state_json: string }[];
      expect(persistedRows.length).toBeGreaterThan(0);
      expect(persistedRows.some(row => row.state_json.includes(body) || row.state_json.includes("合成的未处理正文"))).toBe(false);
    } finally {
      encryptedDb.close();
    }
    await expect(campusRequest("inbox.list", {}, { ...sdk, clientId: "lifecycle-test" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await expect(campusRequest("tasks.list", {}, sdk)).resolves.toMatchObject({ items: expect.arrayContaining([expect.objectContaining({ label: "合成物理课程: 合成实验报告" })]) });
  } finally {
    await app?.close();
    await rm(userDataPath, { recursive: true, force: true });
  }
});

test("packaged app migrates a staged schema-v16 profile while preserving earlier local tasks", async () => {
  test.setTimeout(120_000);
  const userDataPath = await realpath(await mkdtemp(join(tmpdir(), "campusos-p-")));
  let app: Awaited<ReturnType<typeof launchFixture>> | undefined;
  try {
    app = await launchFixture(userDataPath);
    if (process.env.CAMPUSOS_TEST_EXECUTABLE) expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    const page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);
    await prepareFixtureWorkspace(page);
    const created = await page.evaluate(async () => window.campusos.schedule!.saveTask({
      title: "保留的本地日程",
      description: "合成的迁移边界记录",
      timeSpentMinutes: 0,
      timeNeededMinutes: 60,
      startAt: "2026-10-23T09:00:00+08:00",
      endAt: "2026-10-23T10:00:00+08:00",
      location: "",
      breakable: false,
      blocksPlanning: false,
      type: "fixed",
      repeatType: "norepeat",
      repeatPeriod: 1,
      repeatEndsOn: "2026-10-23"
    }));
    expect(created.tasks.some(item => item.title === "保留的本地日程")).toBe(true);
    await app.close();

    // Recreate the preceding append-only migration boundary: v16 has all prior tables,
    // but it does not yet contain the additive hub_local_state table from v17.
    const database = new DatabaseSync(join(userDataPath, "campusos.sqlite"));
    try {
      const version = database.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number };
      expect(version.version).toBe(17);
      database.exec(`
        BEGIN IMMEDIATE;
        DROP TABLE hub_local_state;
        DELETE FROM schema_migrations WHERE version = 17;
        COMMIT;
      `);
    } finally {
      database.close();
    }

    app = await launchFixture(userDataPath);
    if (process.env.CAMPUSOS_TEST_EXECUTABLE) expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    const upgradedPage = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(upgradedPage);
    const reopened = await upgradedPage.evaluate(() => window.campusos.schedule!.loadTasks());
    expect(reopened.tasks.some(item => item.title === "保留的本地日程")).toBe(true);
    const upgradedDb = new DatabaseSync(join(userDataPath, "campusos.sqlite"), { readOnly: true });
    try {
      expect(upgradedDb.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toMatchObject({ version: 17 });
      expect(upgradedDb.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'hub_local_state'").get()).toBeTruthy();
    } finally {
      upgradedDb.close();
    }
  } finally {
    await app?.close();
    await rm(userDataPath, { recursive: true, force: true });
  }
});

test("packaged app installs, relocates, replaces in place, and uninstalls without removing its separate profile", async () => {
  test.setTimeout(240_000);
  const packagedExecutable = process.env.CAMPUSOS_TEST_EXECUTABLE;
  test.skip(!packagedExecutable, "requires the actual packaged macOS application");
  const archivePath = process.env.CAMPUSOS_TEST_ARCHIVE;
  expect(archivePath, "Set CAMPUSOS_TEST_ARCHIVE to the exact ZIP artifact being verified.").toBeTruthy();
  const tempRoot = await realpath(await mkdtemp(join(tmpdir(), "campusos-install-")));
  const installDirectory = join(tempRoot, "Applications");
  const initialAppPath = join(installDirectory, "CampusOS Local Test.app");
  const relocatedDirectory = join(tempRoot, "Relocated");
  const relocatedAppPath = join(relocatedDirectory, "CampusOS Local Test.app");
  const replacementStageDirectory = join(tempRoot, "Replacement Package");
  const replacementStagePath = join(replacementStageDirectory, "CampusOS Local Test.app");
  const backupAppPath = join(tempRoot, "CampusOS Local Test previous.app");
  const userDataPath = await realpath(await mkdtemp(join(tmpdir(), "campusos-p-")));
  const launchInstalled = (appPath: string) => launchFixture(
    userDataPath,
    join(appPath, "Contents", "MacOS", "CampusOS Local Test")
  );
  const expectRunningFrom = async (instance: Awaited<ReturnType<typeof launchFixture>>, appPath: string) => {
    expect(await instance.evaluate(({ app }) => app.isPackaged)).toBe(true);
    const runtimePaths = await instance.evaluate(({ app }) => ({
      executablePath: process.execPath,
      appPath: app.getAppPath()
    }));
    expect(runtimePaths.executablePath).toBe(join(appPath, "Contents", "MacOS", "CampusOS Local Test"));
    expect(runtimePaths.appPath).toBe(join(appPath, "Contents", "Resources", "app.asar"));
  };
  const extractPackage = (destination: string) => {
    const result = spawnSync("ditto", ["-x", "-k", archivePath!, destination], { encoding: "utf8" });
    expect(result.error, result.stderr).toBeUndefined();
    expect(result.status, result.stderr || result.stdout).toBe(0);
  };
  let app: Awaited<ReturnType<typeof launchFixture>> | undefined;
  try {
    await mkdir(installDirectory, { recursive: true });
    extractPackage(installDirectory);
    expect(await stat(join(initialAppPath, "Contents", "Info.plist"))).toBeTruthy();

    app = await launchInstalled(initialAppPath);
    await expectRunningFrom(app, initialAppPath);
    let page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);
    await prepareFixtureWorkspace(page);
    await page.evaluate(() => window.campusos.schedule!.saveTask({
      title: "安装位置迁移后保留的合成日程",
      description: "安装目录独立于临时用户资料",
      timeSpentMinutes: 0,
      timeNeededMinutes: 30,
      startAt: "2026-10-24T09:00:00+08:00",
      endAt: "2026-10-24T09:30:00+08:00",
      location: "",
      breakable: false,
      blocksPlanning: false,
      type: "fixed",
      repeatType: "norepeat",
      repeatPeriod: 1,
      repeatEndsOn: "2026-10-24"
    }));
    await app.close();
    app = undefined;

    await mkdir(relocatedDirectory, { recursive: true });
    await rename(initialAppPath, relocatedAppPath);
    app = await launchInstalled(relocatedAppPath);
    await expectRunningFrom(app, relocatedAppPath);
    page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);
    await expect.poll(async () => page.evaluate(() => window.campusos.schedule!.loadTasks())).toMatchObject({
      tasks: expect.arrayContaining([expect.objectContaining({ title: "安装位置迁移后保留的合成日程" })])
    });
    await app.close();
    app = undefined;

    // This is an offline same-build bundle replacement. No historical release package
    // is present in the repository, so this deliberately makes no old-version upgrade claim.
    await mkdir(replacementStageDirectory, { recursive: true });
    extractPackage(replacementStageDirectory);
    await rename(relocatedAppPath, backupAppPath);
    await rename(replacementStagePath, relocatedAppPath);
    await rm(backupAppPath, { recursive: true, force: true });
    app = await launchInstalled(relocatedAppPath);
    await expectRunningFrom(app, relocatedAppPath);
    page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);
    await expect.poll(async () => page.evaluate(() => window.campusos.schedule!.loadTasks())).toMatchObject({
      tasks: expect.arrayContaining([expect.objectContaining({ title: "安装位置迁移后保留的合成日程" })])
    });
    await app.close();
    app = undefined;

    await rm(relocatedAppPath, { recursive: true, force: true });
    await expect(stat(relocatedAppPath)).rejects.toMatchObject({ code: "ENOENT" });
    const profileDb = new DatabaseSync(join(userDataPath, "campusos.sqlite"), { readOnly: true });
    try {
      expect(profileDb.prepare("SELECT COUNT(*) AS count FROM local_task_sets").get()).toMatchObject({ count: 1 });
    } finally {
      profileDb.close();
    }
    expect(await stat(userDataPath)).toBeTruthy();
  } finally {
    await app?.close();
    await rm(tempRoot, { recursive: true, force: true });
    await rm(userDataPath, { recursive: true, force: true });
  }
});
