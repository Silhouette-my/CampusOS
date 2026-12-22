import { expect, test, _electron as electron } from "@playwright/test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { AdoptInboxCandidateInput } from "../../../shared/src/hubInboxCandidates";
import { prepareFixtureWorkspace } from "./fixtureWorkspace";
import { offlineFixtureEnvironment } from "./offlineFixture";
import { attachRendererGuard } from "./rendererGuard";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("adopts one confirmed manual Inbox candidate, preserves its evidence and leaves unknown dates pending", async ({ browserName: _browserName }, testInfo) => {
  void _browserName;
  test.setTimeout(90_000);
  const userDataPath = await realpath(await mkdtemp(join(tmpdir(), "campusos-hub-candidates-")));
  const executablePath = process.env.CAMPUSOS_TEST_EXECUTABLE;
  const app = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [join(packageRoot, "out/main/main.js")]), `--user-data-dir=${userDataPath}`],
    env: offlineFixtureEnvironment(userDataPath, { CAMPUSOS_LOCAL_HOST: "0" })
  });
  try {
    const page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);
    await prepareFixtureWorkspace(page, { notificationEnabled: false });

    await page.getByRole("button", { name: "本地收件箱", exact: true }).click();
    const inbox = page.getByRole("region", { name: "收件箱", exact: true });
    await inbox.getByText("主动捕获与 AI 审核", { exact: true }).click();
    const original = "【物理】实验报告 2026-11-03T18:00:00+08:00\n【英语】阅读材料，周五交";
    const beforeTasks = (await page.evaluate(() => window.campusos!.schedule!.loadTasks())).tasks ?? [];
    await inbox.getByLabel("捕获标题").fill("合成课程通知");
    const originalEditor = inbox.getByLabel("捕获原文");
    await originalEditor.fill(original);
    await expect(originalEditor).toHaveValue(original);
    await inbox.getByRole("button", { name: "预览候选", exact: true }).click();
    await expect(inbox.getByText("合成课程通知", { exact: true })).toBeVisible();
    expect((await page.evaluate(() => window.campusos!.schedule!.loadTasks())).tasks ?? []).toEqual(beforeTasks);
    await inbox.getByRole("button", { name: "确认保存到入箱", exact: true }).click();

    const record = inbox.locator(".data-list > li").filter({ hasText: "合成课程通知" });
    await expect(record).toContainText(original);
    await record.locator("details").locator("summary").click();
    await record.getByRole("button", { name: "整理为待办（2）", exact: true }).click();
    const first = record.getByRole("region", { name: "实验报告 2026-11-03T18:00:00+08:00 候选", exact: true });
    const second = record.getByRole("region", { name: "阅读材料，周五交 候选", exact: true });
    await expect(first.getByText(/原文时间线索：2026-11-03T18:00:00\+08:00/)).toBeVisible();
    await expect(second.getByText("原文没有可确认的时间依据。", { exact: true })).toBeVisible();
    expect((await page.evaluate(() => window.campusos!.schedule!.loadTasks())).tasks).toEqual(beforeTasks);

    await first.getByLabel("实验报告 2026-11-03T18:00:00+08:00 的事项标题").fill("物理实验报告");
    await first.getByLabel("实验报告 2026-11-03T18:00:00+08:00 的课程").fill("物理");
    await first.getByLabel("实验报告 2026-11-03T18:00:00+08:00 的计划开始").fill("2026-11-02T09:00");
    await first.getByLabel("实验报告 2026-11-03T18:00:00+08:00 的计划结束").fill("2026-11-03T18:00");
    await second.getByLabel("阅读材料，周五交 的事项标题").fill("英语阅读练习");
    await second.getByLabel("阅读材料，周五交 的课程").fill("英语");

    const wideScreenshot = testInfo.outputPath("inbox-candidate-review-wide.png");
    await first.screenshot({ path: wideScreenshot });
    await testInfo.attach("inbox-candidate-review-wide", { path: wideScreenshot, contentType: "image/png" });
    await page.setViewportSize({ width: 800, height: 900 });
    const narrowScreenshot = testInfo.outputPath("inbox-candidate-review-narrow.png");
    await first.screenshot({ path: narrowScreenshot });
    await testInfo.attach("inbox-candidate-review-narrow", { path: narrowScreenshot, contentType: "image/png" });
    await page.setViewportSize({ width: 1280, height: 800 });

    await first.getByRole("button", { name: "确认加入待办", exact: true }).click();
    const adoptedFirst = record.getByRole("region", { name: "物理实验报告 候选", exact: true });
    await expect(adoptedFirst.getByText("已加入待办", { exact: true })).toBeVisible();
    // The unknown-date candidate is still pending. Changing filters must not discard its draft.
    await inbox.getByLabel("入箱记录状态", { exact: true }).selectOption("processed");
    await expect(record).not.toBeVisible();
    await inbox.getByLabel("入箱记录状态", { exact: true }).selectOption("open");
    await expect(second.getByLabel("阅读材料，周五交 的事项标题")).toHaveValue("英语阅读练习");
    await expect(second.getByLabel("阅读材料，周五交 的课程")).toHaveValue("英语");
    let tasks = (await page.evaluate(() => window.campusos!.schedule!.loadTasks())).tasks;
    expect(tasks).toHaveLength(beforeTasks.length + 1);
    expect(tasks).toContainEqual(expect.objectContaining({
      title: "物理实验报告", courseName: "物理", type: "deadline",
      startAt: new Date("2026-11-02T09:00:00+08:00").toISOString(),
      endAt: new Date("2026-11-03T18:00:00+08:00").toISOString(), reminderMode: "global"
    }));
    expect(tasks.find(task => task.title === "物理实验报告")?.description).not.toContain(original);
    expect(tasks.find(task => task.title === "物理实验报告")?.description).toContain("原文依据保留在受保护入箱记录");

    await second.getByRole("button", { name: "保存候选修改", exact: true }).click();
    let state = await page.evaluate(() => window.campusos!.inbox!.load());
    expect(state.records[0]).toMatchObject({ text: original, processed: false, scheduledTaskId: null });
    expect(state.records[0]?.candidates).toHaveLength(2);
    expect(state.records[0]?.candidates?.[0]).toMatchObject({
      title: "物理实验报告", courseName: "物理", endAt: "2026-11-03T10:00:00.000Z", scheduledTaskId: tasks.at(-1)!.id,
      evidence: { text: "【物理】实验报告 2026-11-03T18:00:00+08:00" },
      timeEvidence: { text: "2026-11-03T18:00:00+08:00" }
    });
    expect(state.records[0]?.candidates?.[1]).toMatchObject({ title: "英语阅读练习", courseName: "英语", endAt: null, scheduledTaskId: null });
    tasks = (await page.evaluate(() => window.campusos!.schedule!.loadTasks())).tasks;
    expect(tasks).toHaveLength(beforeTasks.length + 1);
    expect(tasks.some(task => task.title === "英语阅读练习")).toBe(false);

    await page.reload();
    await page.getByRole("button", { name: "本地收件箱", exact: true }).click();
    const inboxAfterReload = page.getByRole("region", { name: "收件箱", exact: true });
    const restoredRecord = inboxAfterReload.locator(".data-list > li").filter({ hasText: "合成课程通知" });
    await restoredRecord.locator("details").locator("summary").click();
    await restoredRecord.getByRole("button", { name: "整理为待办（2）", exact: true }).click();
    const restoredFirst = restoredRecord.getByRole("region", { name: "物理实验报告 候选", exact: true });
    const restoredSecond = restoredRecord.getByRole("region", { name: "英语阅读练习 候选", exact: true });
    await expect(restoredFirst.getByText("已加入待办", { exact: true })).toBeVisible();
    await expect(restoredSecond.getByLabel("英语阅读练习 的计划结束")).toHaveValue("");
    expect((await page.evaluate(() => window.campusos!.inbox!.load())).records[0]?.text).toBe(original);

    state = await page.evaluate(() => window.campusos!.inbox!.load());
    const persisted = state.records[0]!;
    const adopted = persisted.candidates![0]!;
    const duplicate: AdoptInboxCandidateInput = {
      id: persisted.id, candidateId: adopted.id, expectedAccountId: state.accountId, expectedRevision: state.revision,
      title: adopted.title, courseName: adopted.courseName, type: adopted.type, startAt: adopted.startAt, endAt: adopted.endAt
    };
    await expect(page.evaluate(async input => {
      try { await window.campusos!.inbox!.adoptCandidate(input); return "accepted"; }
      catch (error) { return String(error); }
    }, duplicate)).resolves.toContain("ALREADY_ADOPTED");
    expect((await page.evaluate(() => window.campusos!.schedule!.loadTasks())).tasks).toHaveLength(beforeTasks.length + 1);
    state = await page.evaluate(() => window.campusos!.inbox!.load());
    expect(state.records[0]?.candidates?.[0]?.scheduledTaskId).toBe(adopted.scheduledTaskId);
    expect((await page.evaluate(() => window.campusos!.schedule!.loadTasks())).tasks.find(task => task.title === "物理实验报告")?.description).not.toContain(original);
  } finally {
    await app.close();
    await rm(userDataPath, { recursive: true, force: true });
  }
});
