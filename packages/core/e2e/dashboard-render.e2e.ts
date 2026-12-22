import { prepareFixtureWorkspace } from "./fixtureWorkspace";
import { expect, test, _electron as electron } from "@playwright/test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { attachRendererGuard } from "./rendererGuard";
import { offlineFixtureEnvironment } from "./offlineFixture";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");



test("renders the dashboard overview without renderer crashes across the loading transition", async () => {
  const testInfo = test.info();
  const userDataPath = await mkdtemp(join(tmpdir(), "campusos-dashboard-e2e-"));
  const executablePath = process.env.CAMPUSOS_TEST_EXECUTABLE;
  const app = await electron.launch({
    ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [join(packageRoot, "out/main/main.js")]), `--user-data-dir=${userDataPath}`],
    env: offlineFixtureEnvironment(userDataPath)
  });

  try {
    if (executablePath) expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    const page = await app.firstWindow({ timeout: 10_000 });
    page.setDefaultTimeout(15_000);
    // 守卫：渲染器任何未捕获异常 / console.error 立即失败测试。
    attachRendererGuard(page);
    await page.waitForLoadState("domcontentloaded");
    await prepareFixtureWorkspace(page, { notificationEnabled: false });
    await page.clock.install({ time: new Date("2026-09-14T07:00:00+08:00") });
    await page.reload();

    // 总览（DashboardView）是默认视图；fixture 工作区应渲染出课程预览内容。
    await expect(page.getByRole("heading", { name: "今日课程" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "作业核验", exact: true })).not.toBeVisible();
    await expect(page.getByRole("heading", { name: "收件箱", exact: true })).not.toBeVisible();
    await expect(page.getByRole("button", { name: "打开本地收件箱 →", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("dashboard-focused.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("tab", { name: "作业核验", exact: true }).click();
    await expect(page.getByRole("heading", { name: "作业核验", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("dashboard-assignments.png"), fullPage: true, animations: "disabled" });
    await page.getByRole("tab", { name: "收件箱", exact: true }).click();
    await expect(page.getByRole("region", { name: "收件箱", exact: true })).toBeVisible();
    await page.getByRole("tab", { name: "工具与连接", exact: true }).click();
    await expect(page.locator("summary").filter({ hasText: /^网站采集$/ })).toBeVisible();
    await page.getByRole("tab", { name: "今天", exact: true }).click();
    await page.getByRole("button", { name: "打开本地收件箱 →", exact: true }).click();
    await expect(page.getByLabel("主导航").getByRole("button", { name: "本地收件箱", exact: true })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { name: "本地聊天候选（TodoHub）", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("local-inbox.png"), fullPage: true, animations: "disabled" });
    await page.getByLabel("主导航").getByRole("button", { name: "总览", exact: true }).click();
    // The main view stays concise at a compact desktop size as well.
    await page.setViewportSize({ width: 1000, height: 760 });
    await page.screenshot({ path: testInfo.outputPath("dashboard-compact.png"), fullPage: true, animations: "disabled" });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const tabs = page.getByRole("tablist", { name: "总览分区" });
    // The active underline intentionally extends below the tab row; it must not create a scrollbar.
    expect(await tabs.evaluate((element) => getComputedStyle(element).overflowY)).toBe("visible");
    await page.getByLabel("主导航").getByRole("button", { name: "学业", exact: true }).click();
    await page.getByRole("navigation", { name: "学业视图" }).getByRole("button", { name: "课程", exact: true }).click();
    await expect(page.getByLabel("课程学期", { exact: true })).toHaveValue("2026:1");
    await page.screenshot({ path: testInfo.outputPath("academic-current-semester.png"), fullPage: true, animations: "disabled" });
    await page.getByLabel("主导航").getByRole("button", { name: "资料", exact: true }).click();
    await expect(page.getByLabel("资料学期", { exact: true })).toHaveValue("2026:1");
    const notificationBounds = await page.locator(".notification-trigger").boundingBox();
    const materialsTabsBounds = await page.getByRole("navigation", { name: "资料视图" }).boundingBox();
    expect(notificationBounds && materialsTabsBounds && notificationBounds.y + notificationBounds.height <= materialsTabsBounds.y).toBeTruthy();
    await page.screenshot({ path: testInfo.outputPath("materials-current-semester.png"), fullPage: true, animations: "disabled" });

    // 课表投影走真实链路：fixture 的课表事件由真实投影函数按官方校历规则产出，
    // 因此国庆假期当天（2026-10-05）不得出现在快照里。
    const courseDates = await page.evaluate(async () =>
      (await window.campusos.workspace.sync()).snapshot.calendarEvents
        .filter((event) => event.kind === "course")
        .map((event) => event.startAt.slice(0, 10))
        .sort()
    );
    expect(courseDates).toEqual(["2026-09-14", "2026-09-21", "2026-09-28"]);

    // 切到其它视图再切回，反复经过 DashboardView 挂载/卸载路径。
    await page.getByLabel("应用设置").getByRole("button", { name: "设置" }).click();
    await expect(page.getByRole("heading", { name: "设置", exact: true })).toBeVisible();
    await page.getByLabel("主导航").getByRole("button", { name: "总览" }).click();
    await expect(page.getByRole("heading", { name: "今日课程" })).toBeVisible();
    await page.getByRole("button", { name: "通知中心", exact: true }).click();
    const notificationPanel = page.getByRole("dialog", { name: "通知中心", exact: true });
    await expect(notificationPanel.getByRole("button", { name: "未读", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(notificationPanel.locator(".notification-item").first()).toBeVisible();
    await notificationPanel.getByRole("button", { name: "全部已读", exact: true }).click();
    await expect(notificationPanel.getByText("没有未读通知", { exact: true })).toBeVisible();
    await notificationPanel.getByRole("button", { name: "已读", exact: true }).click();
    await expect(notificationPanel.locator(".notification-item").first()).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("notifications-read.png"), fullPage: true, animations: "disabled" });
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "通知中心", exact: true }).click();
    await expect(notificationPanel.getByRole("button", { name: "未读", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    await page.screenshot({ path: testInfo.outputPath("dashboard-dark.png"), fullPage: true, animations: "disabled" });
  } finally {
    await app.close();
    await rm(userDataPath, { recursive: true, force: true });
  }
});
