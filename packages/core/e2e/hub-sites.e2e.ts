import { expect, test, _electron as electron } from "@playwright/test";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { campusRequest } from "../../../scripts/campus-sdk";
import { prepareFixtureWorkspace } from "./fixtureWorkspace";
import { offlineFixtureEnvironment } from "./offlineFixture";
import { attachRendererGuard } from "./rendererGuard";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
test("reviews structured PTA and application snapshots before committing local tasks and status changes", async () => {
  test.setTimeout(90_000);
  const userDataPath = await realpath(await mkdtemp(join(tmpdir(), "campusos-sites-")));
  const executablePath = process.env.CAMPUSOS_TEST_EXECUTABLE;
  const app = await electron.launch({ ...(executablePath ? { executablePath } : {}), args: [...(executablePath ? [] : [join(packageRoot, "out/main/main.js")]), `--user-data-dir=${userDataPath}`], env: offlineFixtureEnvironment(userDataPath, { CAMPUSOS_LOCAL_HOST: "0" }) });
  try {
    const page = await app.firstWindow({ timeout: 15_000 }); attachRendererGuard(page);
    await prepareFixtureWorkspace(page, { notificationEnabled: false });
    await page.getByLabel("应用设置").getByRole("button", { name: "设置" }).click();
    await page.getByLabel("设置分类").getByRole("button", { name: "工具与连接" }).click();
    expect(await page.evaluate(() => window.campusos!.hubAx!.status())).toEqual({ available: true, permission: "unknown", messageListSupport: "unverified" });
    await page.getByRole("button", { name: "开启本地接口", exact: true }).click();
    await expect(page.getByRole("button", { name: "关闭本地接口并撤销连接", exact: true })).toBeEnabled();
    const status = await page.evaluate(() => window.campusos!.hubTools!.status());
    await page.evaluate(() => window.campusos!.hubTools!.grant({ clientId: "browser-extension", operations: ["capture.preview", "capture.stage"] }));
    const sdk = { directory: status.directory!, clientId: "browser-extension", timeoutMs: 5_000 };
    const before = await page.evaluate(() => window.campusos!.hub!.load());
    const at = new Date().toISOString();
    const args = { source: "pta", page: { origin: "https://synthetic.example", path: "/sets/1" }, observedAt: at, selection: "PTA metadata", siteSnapshot: { kind: "pta.assignments.v1", observedAt: at, attemptedAt: at, assignments: [{ sourceId: "synthetic-pta-set", title: "Synthetic PTA set", courseName: "Synthetic course", dueAt: "2026-12-20T12:00:00Z", submissionStatus: "submitted", rawSubmissionStatus: "已提交", rawScore: "0" }] } };
    await campusRequest("capture.stage", args, sdk);
    await page.getByText("网站采集", { exact: true }).click();
    const section = page.getByRole("region", { name: "网页事项与办事状态", exact: true });
    await expect(section.getByRole("button", { name: "审核网页元数据", exact: true })).toBeVisible();
    await expect(section.getByText("Synthetic PTA set", { exact: true })).toHaveCount(0);
    expect((await page.evaluate(() => window.campusos!.hub!.load())).items.length).toBe(before.items.length);
    await section.getByRole("button", { name: "审核网页元数据", exact: true }).click();
    await expect(section.getByText("Synthetic PTA set", { exact: true })).toBeVisible();
    expect((await page.evaluate(() => window.campusos!.hub!.load())).items.length).toBe(before.items.length);
    const image = test.info().outputPath("site-metadata-review.png"); await section.screenshot({ path: image }); await test.info().attach("site-metadata-review", { path: image, contentType: "image/png" });
    await section.getByRole("button", { name: "确认同步这些网页记录", exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.campusos!.hub!.load())).items.length).toBe(before.items.length + 1);
    const pta = (await page.evaluate(() => window.campusos!.hub!.load())).items.find(item => item.source.connector === "pta")!;
    expect(pta.submissionEvidence?.status).toBe("submitted"); expect(pta.workState).toBe("not_started");
    for (const rawStatus of ["处理中", "已批准"]) {
      const time = new Date().toISOString();
      await campusRequest("capture.stage", { source: "zdbk", page: { origin: "https://synthetic.example", path: "/applications/1" }, observedAt: time, selection: "Application metadata", siteSnapshot: { kind: "zdbk.applications.v1", observedAt: time, attemptedAt: time, applications: [{ applicationId: "application-one", title: "Synthetic application", rawStatus, status: "unknown" }] } }, sdk);
      await section.getByRole("button", { name: "审核网页元数据", exact: true }).click();
      await expect(section.getByText(new RegExp(rawStatus))).toBeVisible();
      await section.getByRole("button", { name: "确认同步这些网页记录", exact: true }).click();
      await expect(section.getByText("已确认同步 1 条页面元数据。", { exact: true })).toBeVisible();
    }
    const watch = await campusRequest("watch.read", { after: 0, limit: 100 }, { ...sdk, clientId: "local-cli" }) as { events: { kind: string }[] };
    expect(watch.events.filter(event => event.kind === "application.status_changed")).toHaveLength(1);
    await section.getByRole("button", { name: "查看已确认的页面记录", exact: true }).click();
    await expect(section.getByText("Synthetic application", { exact: true })).toBeVisible();
  } finally { await app.close(); await rm(userDataPath, { recursive: true, force: true }); }
});
