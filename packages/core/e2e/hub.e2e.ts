import { expect, test, _electron as electron } from "@playwright/test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareFixtureWorkspace } from "./fixtureWorkspace";
import { attachRendererGuard } from "./rendererGuard";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("isolated macOS fixture discovers an assignment, preserves work/submission separation and verifies source evidence", async ({ browserName: _browserName }, testInfo) => {
  void _browserName;
  const userDataPath = await realpath(await mkdtemp(join(tmpdir(), "campusos-hub-e2e-")));
  const app = await electron.launch({
    args: [join(packageRoot, "out/main/main.js"), `--user-data-dir=${userDataPath}`],
    env: { ...process.env, CAMPUSOS_E2E_FIXTURE: "1", CAMPUSOS_FIXTURE_OFFLINE: "1", CAMPUSOS_FIXTURE_USER_DATA: userDataPath }
  });
  const stderr: string[] = [];
  app.process().stderr?.on("data", (chunk: Buffer) => stderr.push(chunk.toString("utf8")));
  try {
    // Prove profile routing before exercising any storage-backed UI.
    expect(await app.evaluate(({ app }) => app.getPath("userData"))).toBe(userDataPath);
    const page = await app.firstWindow({ timeout: 15_000 });
    expect(await app.evaluate(async () => {
      try { await fetch("https://example.invalid/"); return "unexpected-network"; }
      catch (error) { return String(error); }
    })).toContain("OFFLINE_FIXTURE_NETWORK_BLOCKED");
    expect(await app.evaluate(async ({ BrowserWindow }) => {
      try { await BrowserWindow.getAllWindows()[0].webContents.session.fetch("https://example.invalid/"); return "unexpected-network"; }
      catch (error) { return String(error); }
    })).toContain("ERR_BLOCKED_BY_CLIENT");
    page.setDefaultTimeout(15_000);
    attachRendererGuard(page);
    await page.waitForLoadState("domcontentloaded");
    await prepareFixtureWorkspace(page);
    await page.getByRole("tab", { name: "作业核验" }).click();
    const panel = page.getByRole("region", { name: "作业核验", exact: true });
    await panel.getByRole("group", { name: "作业学期范围" }).getByRole("button", { name: /学期待确认/ }).click();
    await expect(panel).toBeVisible();
    const title = page.locator("strong").filter({ hasText: /^合成物理课程: 合成实验报告$/ });
    await expect(panel.locator("strong").filter({ hasText: /^合成物理课程: 合成实验报告$/ })).toBeVisible();
    const item = panel.locator("li").filter({ has: title });
    const sourceBeforeArchive = await page.evaluate(async () => {
      const item = (await window.campusos.hub!.load())!.items.find(item => item.assignment.title === "合成实验报告")!;
      return { id: item.id, evidence: item.submissionEvidence, observation: item.sourceObservation };
    });
    await item.getByRole("button", { name: "归档", exact: true }).click();
    await panel.getByRole("region", { name: "归档确认" }).getByRole("button", { name: "确认归档", exact: true }).click();
    await expect(item).toHaveCount(0);
    await panel.getByLabel("显示事项", { exact: true }).selectOption("archived");
    await expect(item.getByText("本地进度：已归档", { exact: true })).toBeVisible();
    const archived = await page.evaluate(async id => (await window.campusos.hub!.load())!.items.find(item => item.id === id)!, sourceBeforeArchive.id);
    expect(archived.shouldRemind).toBe(false);
    expect(archived.submissionEvidence).toEqual(sourceBeforeArchive.evidence);
    expect(archived.sourceObservation).toEqual(sourceBeforeArchive.observation);
    await item.getByRole("button", { name: "恢复待办", exact: true }).click();
    await expect(item).toHaveCount(0);
    await panel.getByRole("group", { name: "作业学期范围" }).getByRole("button", { name: /学期待确认/ }).click();
    await panel.getByLabel("显示事项", { exact: true }).selectOption("recent");
    await expect(item.getByText("本地进度：未开始", { exact: true })).toBeVisible();
    await item.getByRole("button", { name: "标记完成", exact: true }).click();
    await expect(item).toHaveCount(0);
    await panel.getByLabel("显示事项", { exact: true }).selectOption("all");
    await expect(item).toBeVisible();
    await item.locator("details").locator("summary").click();
    await expect(panel.getByText(/要求：合成材料：请完成报告并在原平台提交/)).toBeVisible();
    await expect(panel.getByText(/截止时间未知$/)).toBeVisible();
    await expect(item.getByText("本地进度：已完成", { exact: true })).toBeVisible();
    await expect(item.getByText(/平台状态：来源观察：未提交/)).toBeVisible();
    await expect(item.getByText("需要提醒", { exact: true })).toBeVisible();
    await item.getByRole("button", { name: "我已提交（未核验）", exact: true }).click();
    await expect(item.getByText(/用户自述：已提交，尚未核验/)).toBeVisible();
    await expect(item.getByText("需要提醒", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("hub-done-unverified.png"), fullPage: true });
    await app.evaluate(() => { process.env.CAMPUSOS_HUB_FIXTURE_STAGE = "submitted"; });
    await panel.getByRole("button", { name: "核验来源", exact: true }).click();
    await expect(item.getByText(/平台状态：来源观察：已提交/)).toBeVisible();
    await expect(item.getByText("当前无需提醒", { exact: true })).toBeVisible();
    await expect(page.locator(".todo-section").getByText("合成实验报告 - 合成物理课程", { exact: true })).toHaveCount(0);
    await page.reload();
    await page.getByRole("tab", { name: "作业核验" }).click();
    await panel.getByRole("group", { name: "作业学期范围" }).getByRole("button", { name: /学期待确认/ }).click();
    await panel.getByLabel("显示事项", { exact: true }).selectOption("all");
    await item.locator("details").locator("summary").click();
    await expect(item.getByText(/平台状态：来源观察：已提交/)).toBeVisible();
    await expect(panel.getByText("本地进度：已完成", { exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("hub-source-verified.png"), fullPage: true });
    // The fixture cannot open a real external browser as a side effect.
    await expect(page.evaluate(async () => {
      const hub = await window.campusos.hub!.load();
      try { await window.campusos.hub!.openSource(hub!.items[0].id); return "unexpected-open"; }
      catch (error) { return String(error); }
    })).resolves.toContain("OFFLINE_FIXTURE");
  } finally {
    await testInfo.attach("electron-stderr.txt", { body: Buffer.from(stderr.join("")), contentType: "text/plain" });
    await app.close();
    await rm(userDataPath, { recursive: true, force: true });
  }
});
