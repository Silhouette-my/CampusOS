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

test("connects local tools in-app and reviews a browser draft before saving, with revoke and restart isolation", async () => {
  const testInfo = test.info();
  test.setTimeout(120_000);
  const userDataPath = await realpath(await mkdtemp(join(tmpdir(), "campusos-c-")));
  const launch = () => {
    const executablePath = process.env.CAMPUSOS_TEST_EXECUTABLE;
    return electron.launch({
      ...(executablePath ? { executablePath } : {}),
      args: [...(executablePath ? [] : [join(packageRoot, "out/main/main.js")]), `--user-data-dir=${userDataPath}`],
      env: offlineFixtureEnvironment(userDataPath, { CAMPUSOS_LOCAL_HOST: "0" })
    });
  };
  let app: Awaited<ReturnType<typeof launch>> | undefined;
  try {
    app = await launch();
    if (process.env.CAMPUSOS_TEST_EXECUTABLE) expect(await app.evaluate(({ app }) => app.isPackaged)).toBe(true);
    let page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);
    await prepareFixtureWorkspace(page, { notificationEnabled: false });
    await page.getByLabel("应用设置").getByRole("button", { name: "设置" }).click();
    await page.getByLabel("设置分类").getByRole("button", { name: "工具与连接" }).click();
    expect(await page.evaluate(() => window.campusos!.hubTools!.status())).toMatchObject({ available: false });
    await page.getByRole("button", { name: "开启本地接口", exact: true }).click();
    await expect(page.getByRole("button", { name: "关闭本地接口并撤销连接", exact: true })).toBeVisible();
    const status = await page.evaluate(() => window.campusos!.hubTools!.status());
    expect(status.available).toBe(true);
    expect(status.directory).toBeTruthy();
    const sdk = { directory: status.directory!, timeoutMs: 5_000 };
    await page.getByText("浏览器接入", { exact: true }).click();
    await page.getByRole("button", { name: "授权浏览器预览与待审核", exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.campusos!.hubTools!.status())).clients?.find(client => client.clientId === "browser-extension")?.scopes).toEqual(["capture.preview", "capture.stage"]);
    const before = await page.evaluate(() => window.campusos!.inbox!.load());
    const args = { source: "pta", page: { origin: "https://synthetic.example", path: "/course/1" }, observedAt: new Date().toISOString(), selection: "合成浏览器正文：由桌面明确确认后才保存。" };
    const receipt = await campusRequest("capture.stage", args, { ...sdk, clientId: "browser-extension" });
    expect(receipt).toMatchObject({ staged: true, id: expect.any(String), expiresAt: expect.any(String) });
    expect(receipt).not.toHaveProperty("text");
    await page.getByLabel("主导航").getByRole("button", { name: "AI 助手", exact: true }).click();
    await page.getByRole("tablist", { name: "AI 助手视图" }).getByRole("tab", { name: "收件箱", exact: true }).click();
    const card = page.getByLabel("外部待审核内容", { exact: true });
    await expect(card).toBeVisible();
    await expect(page.getByLabel("捕获原文", { exact: true })).toHaveValue("");
    expect(await page.evaluate(() => window.campusos!.inbox!.load())).toMatchObject({ revision: before.revision, records: before.records });
    await card.getByRole("button", { name: "载入并预览待审核内容", exact: true }).click();
    await expect(page.getByLabel("捕获原文", { exact: true })).toHaveValue(args.selection);
    expect((await page.evaluate(() => window.campusos!.inbox!.load())).revision).toBe(before.revision);
    const screenshot = testInfo.outputPath("browser-draft-review.png");
    await page.getByRole("region", { name: "主动捕获与入箱", exact: true }).screenshot({ path: screenshot });
    await testInfo.attach("browser-draft-review", { path: screenshot, contentType: "image/png" });
    await page.getByRole("button", { name: "确认保存到入箱", exact: true }).click();
    await expect.poll(async () => (await page.evaluate(() => window.campusos!.inbox!.load())).records.length).toBe(before.records.length + 1);
    const saved = (await page.evaluate(() => window.campusos!.inbox!.load())).records.at(-1)!;
    expect(saved).toMatchObject({ text: args.selection, sourceRef: "https://synthetic.example/course/1", scheduledTaskId: null });
    await page.getByLabel("应用设置").getByRole("button", { name: "设置" }).click();
    await page.getByLabel("设置分类").getByRole("button", { name: "工具与连接" }).click();
    await page.getByRole("button", { name: "关闭本地接口并撤销连接", exact: true }).click();
    await expect(page.getByRole("button", { name: "开启本地接口", exact: true })).toBeVisible();
    await expect(campusRequest("tasks.list", {}, sdk)).rejects.toMatchObject({ code: "HOST_UNAVAILABLE" });
    await app.close();

    app = await launch();
    page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);
    await page.getByLabel("应用设置").getByRole("button", { name: "设置" }).click();
    await page.getByLabel("设置分类").getByRole("button", { name: "工具与连接" }).click();
    expect(await page.evaluate(() => window.campusos!.hubTools!.status())).toMatchObject({ available: false });
    await page.getByRole("button", { name: "开启本地接口", exact: true }).click();
    await expect(page.getByRole("button", { name: "关闭本地接口并撤销连接", exact: true })).toBeVisible();
    await expect(campusRequest("capture.stage", args, { ...sdk, clientId: "browser-extension" })).rejects.toMatchObject({ code: "PERMISSION_DENIED" });
    await app.close();

    app = await launch();
    page = await app.firstWindow({ timeout: 15_000 });
    attachRendererGuard(page);
    await page.getByLabel("应用设置").getByRole("button", { name: "设置" }).click();
    await page.getByLabel("设置分类").getByRole("button", { name: "工具与连接" }).click();
    expect(await page.evaluate(() => window.campusos!.hubTools!.status())).toMatchObject({ available: true });
    expect((await page.evaluate(() => window.campusos!.hubTools!.status())).clients?.map(client => client.clientId)).toEqual(["local-cli"]);
    expect((await page.evaluate(() => window.campusos!.inbox!.load())).records.some(record => record.id === saved.id)).toBe(true);
  } finally {
    await app?.close();
    await rm(userDataPath, { recursive: true, force: true });
  }
});
