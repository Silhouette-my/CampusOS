import { expect, test, _electron as electron } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { chmod, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { offlineFixtureEnvironment } from "./offlineFixture";
import { prepareFixtureWorkspace } from "./fixtureWorkspace";
import { attachRendererGuard } from "./rendererGuard";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("previews TodoHub, imports once, preserves manual adoption and does not resurrect deleted evidence", async ({ browserName: _browserName }, testInfo) => {
  void _browserName;
  test.setTimeout(120_000);
  const root = await realpath(await mkdtemp(join(tmpdir(), "campusos-todohub-")));
  const userData = await realpath(await mkdtemp(join(root, "campusos-profile-")));
  const db = join(root, "synthetic-todohub.db");
  const payloadPath = join(root, "source.json");
  const callsPath = join(root, "calls.jsonl");
  const command = join(root, "todohub-fixture");
  const producer = process.env.CAMPUSOS_TODOHUB_TEST_ROOT;
  const python = process.env.CAMPUSOS_TODOHUB_TEST_PYTHON ?? "python3";
  const item = (key: string, summary: string, source: string, status = "open") => ({
    key: `${source}:synthetic-chat:${key}`, source, chat_id: "synthetic-chat", chat_name: "合成课程群", chat_type: "group",
    msg_id: key, sender: "合成助教", ts: "2026-10-27T10:00:00+08:00",
    deadline: key === "first" ? "2026-10-31T00:00:00" : null,
    deadline_precision: "unverified", summary, excerpt: `${summary}，请对照原通知确认日期。`,
    score: 5, reasons: ["合成召回依据"], needs_confirm: true, llm_used: false,
    status, created_at: "2026-10-27T10:00:00+08:00", updated_at: "2026-10-27T10:00:00+08:00",
    media: key === "first" ? { kind: "file", file_name: "合成报名表.xlsx", local_path: join(root, "not-read.xlsx") } : null
  });
  const payload = { kind: "todohub.snapshot", schema_version: 1, database_path: db,
    generated_at: "2026-10-27T10:01:00+08:00", complete: true, count: 4,
    todos: [item("first", "合成报名事项", "dingtalk"), item("second", "合成阅读事项", "wechat"),
      item("done", "来源已完成事项", "qq", "done"), item("ignored", "来源已忽略事项", "qq", "ignored")] };
  await writeFile(payloadPath, JSON.stringify(payload), { mode: 0o600 });
  if (producer) {
    // Optional interop uses the real upstream CLI, but only a disposable synthetic DB.
    execFileSync(python, ["-c", `
import json,sqlite3,sys
sys.path.insert(0,sys.argv[1])
from todohub.store import SCHEMA
with sqlite3.connect(sys.argv[2]) as conn:
    conn.executescript(SCHEMA)
    for original in json.load(open(sys.argv[3]))['todos']:
        row=dict(original); row.pop('deadline_precision'); media=row.pop('media')
        row['reasons']=json.dumps(row['reasons'])
        row.update(media_kind=media['kind'] if media else None,media_name=media['file_name'] if media else None,media_path=media['local_path'] if media else None)
        columns=list(row)
        conn.execute('INSERT INTO todos ('+','.join(columns)+') VALUES ('+','.join('?' for _ in columns)+')',[row[k] for k in columns])
`, producer, db, payloadPath], { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  } else {
    await writeFile(db, "synthetic source boundary", { mode: 0o600 });
  }
  await writeFile(command, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
if (args.length !== 3 || args[0] !== '--db' || args[1] !== ${JSON.stringify(db)} || args[2] !== 'snapshot') process.exit(9);
fs.appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args)+String.fromCharCode(10), {mode:0o600});
${producer
    ? `process.stdout.write(require('node:child_process').execFileSync(${JSON.stringify(python)}, [${JSON.stringify(join(producer, "todohub.py"))}, ...args], {env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}}));`
    : `process.stdout.write(fs.readFileSync(${JSON.stringify(payloadPath)}));`}
`, { mode: 0o700 });
  await chmod(command, 0o700);
  const executablePath = process.env.CAMPUSOS_TEST_EXECUTABLE;
  const app = await electron.launch({ ...(executablePath ? { executablePath } : {}),
    args: [...(executablePath ? [] : [join(packageRoot, "out/main/main.js")]), `--user-data-dir=${userData}`],
    env: offlineFixtureEnvironment(userData, { CAMPUSOS_LOCAL_HOST: "0" }) });
  try {
    const page = await app.firstWindow();
    attachRendererGuard(page);
    await prepareFixtureWorkspace(page, { notificationEnabled: false });
    await page.getByRole("button", { name: "本地收件箱", exact: true }).click();
    const inbox = page.getByRole("region", { name: "收件箱", exact: true });
    const panel = page.getByRole("region", { name: "本地聊天候选（TodoHub）", exact: true });
    await panel.locator("summary").filter({ hasText: /^本地连接设置/ }).click();
    await panel.getByLabel("todohub 命令路径", { exact: true }).fill(command);
    await panel.getByLabel("todohub 候选库路径", { exact: true }).fill(db);
    await panel.getByRole("button", { name: "保存连接", exact: true }).click();
    await expect(panel.getByRole("button", { name: "读取候选预览", exact: true })).toBeEnabled();
    await expect(readFile(callsPath)).rejects.toMatchObject({ code: "ENOENT" });
    const before = (await page.evaluate(() => window.campusos.schedule.loadTasks())).tasks.length;
    await panel.getByRole("button", { name: "读取候选预览", exact: true }).click();
    await expect(panel.getByLabel("选择候选：合成报名事项", { exact: true })).toBeEnabled();
    await expect(panel.getByLabel("选择候选：来源已完成事项", { exact: true })).toHaveCount(0);
    await expect(panel.getByLabel("选择候选：来源已忽略事项", { exact: true })).toHaveCount(0);
    await panel.getByLabel("TodoHub来源状态筛选", { exact: true }).selectOption("all");
    await expect(panel.getByLabel("选择候选：来源已完成事项", { exact: true })).toBeDisabled();
    await expect(panel.getByLabel("选择候选：来源已忽略事项", { exact: true })).toBeDisabled();
    await expect(panel.getByText("合成报名表.xlsx", { exact: false })).toBeVisible();
    await panel.locator("summary").filter({ hasText: /^本地连接设置/ }).click();
    for (const [name, width] of [["wide", 1280], ["narrow", 800]] as const) {
      await page.setViewportSize({ width, height: 1000 });
      const path = testInfo.outputPath(`todohub-${name}.png`);
      await panel.screenshot({ path });
      await testInfo.attach(`todohub-${name}`, { path, contentType: "image/png" });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    expect((await page.evaluate(() => window.campusos.inbox.load())).records).toHaveLength(0);
    await panel.getByLabel("选择候选：合成报名事项", { exact: true }).check();
    await panel.getByRole("button", { name: "确认导入入箱（1）", exact: true }).click();
    await expect(panel.getByText(/已导入 1 条候选/)).toBeVisible();
    await panel.getByRole("button", { name: "读取候选预览", exact: true }).click();
    await expect(panel.getByLabel("TodoHub来源状态筛选", { exact: true })).toBeVisible();
    await panel.getByLabel("TodoHub来源状态筛选", { exact: true }).selectOption("open");
    await expect(panel.getByLabel("选择候选：合成报名事项", { exact: true })).toHaveCount(0);
    await panel.getByLabel("TodoHub来源状态筛选", { exact: true }).selectOption("imported");
    await expect(panel.getByLabel("选择候选：合成报名事项", { exact: true })).toBeDisabled();
    const record = inbox.locator(".inbox-record").filter({ has: page.getByRole("button", { name: "删除入箱原文…", exact: true }) });
    await expect(record).toBeVisible();
    let state = await page.evaluate(() => window.campusos.inbox.load());
    expect(state.records).toHaveLength(1);
    expect(state.records[0]?.origin).toMatchObject({ provider: "todohub", key: "dingtalk:synthetic-chat:first", rawDeadline: "2026-10-31T00:00:00", media: { fileName: "合成报名表.xlsx" } });
    expect(state.records[0]?.candidates?.[0]).toMatchObject({ startAt: null, endAt: null });
    expect((await page.evaluate(() => window.campusos.schedule.loadTasks())).tasks).toHaveLength(before);
    await record.locator("details").locator("summary").click();
    await record.getByRole("button", { name: "整理为待办（1）", exact: true }).click();
    await record.getByLabel("合成报名事项 的事项标题", { exact: true }).fill("我调整过的报名事项");
    await record.getByLabel("合成报名事项 的计划开始", { exact: true }).fill("2026-10-30T09:00");
    await record.getByLabel("合成报名事项 的计划结束", { exact: true }).fill("2026-10-31T21:00");
    await record.getByRole("button", { name: "确认加入待办", exact: true }).click();
    await expect(record).not.toBeVisible();
    await inbox.getByLabel("入箱记录状态", { exact: true }).selectOption("processed");
    await expect(record.getByText("已加入待办", { exact: true })).toBeVisible();
    if (producer) {
      execFileSync(python, ["-c", "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); c.execute(\"UPDATE todos SET summary='上游更改的标题',updated_at='2026-10-28T10:00:00+08:00' WHERE key='dingtalk:synthetic-chat:first'\"); c.commit(); c.close()", db]);
    } else {
      payload.todos[0]!.summary = "上游更改的标题";
      payload.todos[0]!.updated_at = "2026-10-28T10:00:00+08:00";
      await writeFile(payloadPath, JSON.stringify(payload));
    }
    await panel.getByRole("button", { name: "读取候选预览", exact: true }).click();
    await expect(panel.getByLabel("选择候选：上游更改的标题", { exact: true })).toBeDisabled();
    state = await page.evaluate(() => window.campusos.inbox.load());
    expect(state.records[0]?.candidates?.[0]?.title).toBe("我调整过的报名事项");
    await record.getByRole("button", { name: "删除入箱原文…", exact: true }).click();
    const confirmDelete = page.getByRole("group", { name: "确认删除合成报名事项", exact: true });
    await confirmDelete.getByRole("button", { name: "确认删除原文", exact: true }).click();
    await expect(record).toHaveCount(0);
    await panel.locator("summary").filter({ hasText: /^本地连接设置/ }).click();
    await panel.getByRole("button", { name: "断开连接", exact: true }).click();
    await page.reload();
    await page.getByRole("button", { name: "本地收件箱", exact: true }).click();
    await panel.locator("summary").filter({ hasText: /^本地连接设置/ }).click();
    await panel.getByLabel("todohub 命令路径", { exact: true }).fill(command);
    await panel.getByLabel("todohub 候选库路径", { exact: true }).fill(db);
    await panel.getByRole("button", { name: "保存连接", exact: true }).click();
    await panel.getByRole("button", { name: "读取候选预览", exact: true }).click();
    await panel.getByLabel("TodoHub来源状态筛选", { exact: true }).selectOption("imported");
    await expect(panel.getByLabel("选择候选：上游更改的标题", { exact: true })).toBeDisabled();
    expect((await page.evaluate(() => window.campusos.inbox.load())).records).toHaveLength(0);
    const tasks = (await page.evaluate(() => window.campusos.schedule.loadTasks())).tasks;
    expect(tasks).toHaveLength(before + 1);
    expect(tasks.some(task => task.title === "我调整过的报名事项")).toBe(true);
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
