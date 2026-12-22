import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile, chmod, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTodoHubController, canonicalTodoHubPaths, runTodoHubSnapshot } from "./hubTodoHub";
import { createInboxService, type LocalStateStorage, type PayloadCodec } from "./hubInboxService";

const now = Date.parse("2026-10-27T10:00:00+08:00");
const paths = { executablePath: "/synthetic/bin/todohub", databasePath: "/synthetic/cache/todohub.db" };
const codec: PayloadCodec = { encode: value => `sealed:${Buffer.from(value).toString("base64")}`, decode: value => Buffer.from(value.slice(7), "base64").toString() };
const todo = (index = 1) => ({
  key: `dingtalk:chat:message-${index}`, source: "dingtalk", chat_id: "chat", chat_name: "合成课程群", chat_type: "group",
  msg_id: `message-${index}`, sender: "合成老师", ts: "2026-10-26T12:00:00+08:00", deadline: "2026-10-30T00:00:00",
  deadline_precision: "unverified", summary: `提交第${index}份报告`, excerpt: `这是第${index}份报告原文，来源推测日期待确认。`,
  score: 6, reasons: ["含行动提示"], needs_confirm: false, llm_used: false, status: "open",
  created_at: "2026-10-26T12:00:00+08:00", updated_at: "2026-10-26T12:00:00+08:00",
  media: { kind: "file", file_name: "合成报告.docx", local_path: "/synthetic/attachment.docx" }
});
const snapshot = (rows = [todo()]) => ({ kind: "todohub.snapshot", schema_version: 1, database_path: paths.databasePath,
  generated_at: "2026-10-27T10:00:00+08:00", complete: true, count: rows.length, todos: rows });
const storageFixture = () => {
  let values = new Map<string, unknown>();
  const storage: LocalStateStorage = {
    loadHubLocalState: (account, key) => structuredClone(values.get(`${account}:${key}`) ?? null),
    saveHubLocalState: (account, key, value) => { values.set(`${account}:${key}`, structuredClone(value)); },
    transaction: fn => {
      const before = structuredClone(values);
      try { return fn(); } catch (error) { values = before; throw error; }
    }
  };
  return { storage, dump: () => JSON.stringify([...values]) };
};
const fixture = (options: { account?: () => Promise<string>; run?: (selected: typeof paths, signal: AbortSignal) => Promise<string>; clock?: () => number; onChanged?: () => Promise<void>; selectedCodec?: PayloadCodec } = {}) => {
  const { storage, dump } = storageFixture();
  const run = options.run ?? vi.fn(async () => JSON.stringify(snapshot()));
  const controller = createTodoHubController({ storage, codec: options.selectedCodec ?? codec, accountId: options.account ?? (async () => "account-a"),
    onChanged: options.onChanged ?? vi.fn(async () => {}), run,
    canonicalPaths: async value => value, now: options.clock ?? (() => now), home: "/synthetic/home" });
  const setup = () => controller.configure({ ...paths, expectedAccountId: "account-a" });
  return { storage, dump, run, controller, setup };
};
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

describe("TodoHub candidate bridge", () => {
  it("discovers the default local files without executing TodoHub or opening the database", async () => {
    const home = await mkdtemp(join(tmpdir(), "campus-todohub-discovery-")); roots.push(home);
    const executablePath = join(home, ".local", "bin", "todohub");
    const databasePath = join(home, ".local", "share", "todohub", "todohub.db");
    await mkdir(join(home, ".local", "bin"), { recursive: true });
    await mkdir(join(home, ".local", "share", "todohub"), { recursive: true });
    await writeFile(executablePath, "#!/bin/sh\nexit 99\n"); await chmod(executablePath, 0o700);
    // Not a SQLite database: discovery must only inspect file metadata.
    await writeFile(databasePath, "synthetic unread database contents");
    const run = vi.fn();
    const controller = createTodoHubController({ storage: storageFixture().storage, codec, accountId: async () => "account-a", onChanged: vi.fn(), run, home });
    expect(await controller.load()).toMatchObject({ connection: null, suggestedPaths: { executablePath, databasePath }, suggestedAvailable: true });
    expect(run).not.toHaveBeenCalled();
    await rm(databasePath);
    expect(await controller.load()).toMatchObject({ suggestedAvailable: false });
    controller.close();
  });

  it("does not run a source on load/configure and keeps paths protected by account", async () => {
    let account = "account-a";
    const f = fixture({ account: async () => account });
    expect(await f.controller.load()).toMatchObject({ accountId: account, connection: null,
      suggestedPaths: { executablePath: "/synthetic/home/.local/bin/todohub" } });
    await f.setup();
    expect(f.run).not.toHaveBeenCalled();
    expect(f.dump()).not.toContain(paths.databasePath);
    account = "account-b";
    expect(await f.controller.load()).toMatchObject({ accountId: account, connection: null });
    await expect(f.controller.preview({ expectedAccountId: "account-a" })).rejects.toThrow("ACCOUNT_CHANGED");
    f.controller.close();
  });

  it("previews all 251 rows without writing bodies and imports selected open candidates without fabricated dates", async () => {
    const rows = Array.from({ length: 251 }, (_, index) => todo(index));
    rows[0]!.excerpt = "来源原文含2026-10-30T12:00:00+08:00，也仍须人工确认。";
    const f = fixture({ run: async () => JSON.stringify(snapshot(rows)) });
    await f.setup(); const before = f.dump();
    const preview = await f.controller.preview({ expectedAccountId: "account-a" });
    expect(preview.rows).toHaveLength(251);
    expect(f.dump()).toBe(before);
    const result = await f.controller.importSelected({ expectedAccountId: "account-a", previewId: preview.id, keys: [rows[0]!.key, rows[250]!.key] });
    expect(result).toMatchObject({ imported: 2, skipped: 0 });
    expect(result.state.records).toHaveLength(2);
    expect(result.state.records[0]).toMatchObject({ text: rows[0]!.excerpt, proposedDueAt: null, evidence: null, origin: {
      provider: "todohub", key: rows[0]!.key, needsConfirm: false, rawDeadline: "2026-10-30T00:00:00",
      media: { kind: "file", fileName: "合成报告.docx", localPath: "/synthetic/attachment.docx" }
    }, candidates: [{ startAt: null, endAt: null, evidence: { start: 0, end: rows[0]!.excerpt.length, text: rows[0]!.excerpt } }] });
    expect(f.dump()).not.toContain(rows[0]!.excerpt);
    expect(f.dump()).not.toContain("合成老师");
    f.controller.close();
  });

  it("keeps persistent receipts after edit, adoption, cleanup and reconnect; source changes do not overwrite", async () => {
    let upstream = todo();
    const f = fixture({ run: async () => JSON.stringify(snapshot([upstream])) });
    await f.setup(); const first = await f.controller.preview({ expectedAccountId: "account-a" });
    const imported = await f.controller.importSelected({ expectedAccountId: "account-a", previewId: first.id, keys: [upstream.key] });
    const again = await f.controller.importSelected({ expectedAccountId: "account-a", previewId: first.id, keys: [upstream.key] });
    expect(again).toMatchObject({ imported: 0, skipped: 1 });
    const inbox = createInboxService(f.storage, codec, () => new Date(now).toISOString());
    const record = imported.state.records[0]!; const candidate = record.candidates![0]!;
    const edited = inbox.mutate("account-a", { kind: "candidate-edit", id: record.id, candidateId: candidate.id,
      expectedAccountId: "account-a", expectedRevision: imported.state.revision, title: "用户编辑后的标题", courseName: null,
      type: "deadline", startAt: null, endAt: null }, []);
    const adopted = inbox.adoptCandidate("account-a", { id: record.id, candidateId: candidate.id, expectedAccountId: "account-a",
      expectedRevision: edited.revision, title: "用户编辑后的标题", courseName: null, type: "deadline",
      startAt: "2026-10-28T09:00:00+08:00", endAt: "2026-10-28T10:00:00+08:00" }, () => "task-synthetic");
    expect(adopted.records[0]!.processed).toBe(true);
    upstream = { ...upstream, summary: "来源修改了标题", updated_at: "2026-10-27T09:00:00+08:00" };
    const updated = await f.controller.preview({ expectedAccountId: "account-a" });
    expect(updated.rows[0]).toMatchObject({ imported: true, canImport: false, changedSinceImport: true });
    expect(inbox.load("account-a").records[0]!.candidates![0]!.title).toBe("用户编辑后的标题");
    inbox.mutate("account-a", { kind: "delete", id: record.id }, []);
    expect(f.dump()).not.toContain(Buffer.from(upstream.excerpt).toString("base64"));
    await f.controller.disconnect({ expectedAccountId: "account-a" });
    await f.setup(); const reconnected = await f.controller.preview({ expectedAccountId: "account-a" });
    expect(reconnected.rows[0]).toMatchObject({ imported: true, recordId: null, canImport: false });
    const skipped = await f.controller.importSelected({ expectedAccountId: "account-a", previewId: reconnected.id, keys: [upstream.key] });
    expect(skipped.state.records).toEqual([]); expect(skipped).toMatchObject({ imported: 0, skipped: 1 });
    f.controller.close();
  });

  it("does not import done/ignored or empty evidence and never treats source status as Campus completion", async () => {
    const rows = [todo(1), { ...todo(2), status: "done" }, { ...todo(3), status: "ignored" }, { ...todo(4), excerpt: " " }];
    const f = fixture({ run: async () => JSON.stringify(snapshot(rows)) });
    await f.setup(); const preview = await f.controller.preview({ expectedAccountId: "account-a" });
    expect(preview.rows.map(row => row.canImport)).toEqual([true, false, false, false]);
    for (const row of rows.slice(1)) await expect(f.controller.importSelected({ expectedAccountId: "account-a", previewId: preview.id, keys: [row.key] })).rejects.toThrow("INVALID_ARGUMENT");
    expect(createInboxService(f.storage, codec).load("account-a").records).toEqual([]);
    f.controller.close();
  });

  it("rejects incomplete/count-mismatched/duplicate/malformed snapshots and another database", async () => {
    let payload: unknown = snapshot();
    const f = fixture({ run: async () => JSON.stringify(payload) }); await f.setup();
    for (const bad of [{ ...snapshot(), complete: false }, { ...snapshot(), count: 2 }, snapshot([todo(), todo()]), { ...snapshot(), schema_version: 2 }, { ...snapshot(), todos: [{ ...todo(), needs_confirm: 1 }] }]) {
      payload = bad; await expect(f.controller.preview({ expectedAccountId: "account-a" })).rejects.toThrow("INVALID_SNAPSHOT");
    }
    payload = { ...snapshot(), database_path: "/different/db" };
    await expect(f.controller.preview({ expectedAccountId: "account-a" })).rejects.toThrow("SOURCE_MISMATCH");
    f.controller.close();
  });

  it("invalidates previews on expiry, account changes and disconnect, including in-flight reads", async () => {
    let clock = now; let current = "account-a";
    let finish: ((value: string) => void) | undefined;
    let pendingSignal: AbortSignal | undefined;
    let slow = false;
    const f = fixture({ clock: () => clock, account: async () => current,
      run: async (_paths, signal) => { if (!slow) return JSON.stringify(snapshot()); pendingSignal = signal; return await new Promise(resolve => { finish = resolve; }); } });
    await f.setup(); const first = await f.controller.preview({ expectedAccountId: "account-a" });
    clock += 5 * 60_000 + 1;
    await expect(f.controller.importSelected({ expectedAccountId: "account-a", previewId: first.id, keys: [todo().key] })).rejects.toThrow("PREVIEW_EXPIRED");
    clock = now; const second = await f.controller.preview({ expectedAccountId: "account-a" });
    current = "account-b"; await f.controller.load(); current = "account-a";
    await expect(f.controller.importSelected({ expectedAccountId: "account-a", previewId: second.id, keys: [todo().key] })).rejects.toThrow("PREVIEW_EXPIRED");
    slow = true; const read = f.controller.preview({ expectedAccountId: "account-a" });
    await vi.waitFor(() => expect(finish).toBeDefined());
    await f.controller.disconnect({ expectedAccountId: "account-a" });
    expect(pendingSignal?.aborted).toBe(true); finish!(JSON.stringify(snapshot()));
    await expect(read).rejects.toThrow("STALE_SOURCE");
    expect(createInboxService(f.storage, codec).load("account-a").records).toEqual([]);
    f.controller.close();
  });

  it("rolls back Inbox and receipts together if protecting the receipt fails", async () => {
    let writes = 0; let fail = false;
    const f = fixture({ selectedCodec: { ...codec, encode: value => {
      if (fail && ++writes === 2) throw new Error("synthetic encryption failure"); return codec.encode(value);
    } } });
    await f.setup(); const preview = await f.controller.preview({ expectedAccountId: "account-a" });
    const before = f.dump(); fail = true;
    await expect(f.controller.importSelected({ expectedAccountId: "account-a", previewId: preview.id, keys: [todo().key] })).rejects.toThrow("synthetic encryption failure");
    expect(f.dump()).toBe(before);
    fail = false; const retry = await f.controller.importSelected({ expectedAccountId: "account-a", previewId: preview.id, keys: [todo().key] });
    expect(retry.imported).toBe(1);
    f.controller.close();
  });

  it("reports committed refresh failure and a retry skips rather than duplicates", async () => {
    const changed = vi.fn(async () => { throw new Error("synthetic refresh failure"); });
    const f = fixture({ onChanged: changed }); await f.setup();
    const preview = await f.controller.preview({ expectedAccountId: "account-a" });
    await expect(f.controller.importSelected({ expectedAccountId: "account-a", previewId: preview.id, keys: [todo().key] })).rejects.toThrow("SAVED_REFRESH_FAILED");
    const retry = await f.controller.importSelected({ expectedAccountId: "account-a", previewId: preview.id, keys: [todo().key] });
    expect(retry).toMatchObject({ imported: 0, skipped: 1 }); expect(retry.state.records).toHaveLength(1);
    expect(changed).toHaveBeenCalledTimes(1);
    f.controller.close();
  });
});

describe("TodoHub local command boundary", () => {
  it("requires existing absolute executable and database paths without creating a missing database", async () => {
    const root = await mkdtemp(join(tmpdir(), "campusos-todohub-")); roots.push(root);
    const executablePath = join(root, "todohub"); const databasePath = join(root, "cache.db");
    await writeFile(executablePath, "#!/bin/sh\nexit 0\n"); await chmod(executablePath, 0o755); await writeFile(databasePath, "synthetic");
    expect(await canonicalTodoHubPaths({ executablePath, databasePath })).toEqual({ executablePath: await realpath(executablePath), databasePath: await realpath(databasePath) });
    await expect(canonicalTodoHubPaths({ executablePath, databasePath: join(root, "missing.db") })).rejects.toThrow("SOURCE_PATH_INVALID");
    await expect(canonicalTodoHubPaths({ executablePath: "relative", databasePath })).rejects.toThrow("INVALID_ARGUMENT");
  });

  it("uses fixed argv without a shell and does not leak source stderr", async () => {
    const root = await mkdtemp(join(tmpdir(), "campusos-todohub-run-")); roots.push(root);
    const executablePath = join(root, "synthetic-todohub");
    await writeFile(executablePath, `#!${process.execPath}\nprocess.stdout.write(JSON.stringify(process.argv.slice(2)));\n`); await chmod(executablePath, 0o755);
    const databasePath = join(root, "cache ; echo source-secret.db");
    const output = await runTodoHubSnapshot({ executablePath, databasePath }, new AbortController().signal);
    expect(JSON.parse(output)).toEqual(["--db", databasePath, "snapshot"]);
    await writeFile(executablePath, `#!${process.execPath}\nprocess.stderr.write('private source body'); process.exit(2);\n`);
    await expect(runTodoHubSnapshot({ executablePath, databasePath }, new AbortController().signal)).rejects.toThrow("SOURCE_READ_FAILED");
    await expect(runTodoHubSnapshot({ executablePath, databasePath }, new AbortController().signal)).rejects.not.toThrow("private source body");
  });

  it("refuses malformed UTF-8, oversized output and canceled reads", async () => {
    const root = await mkdtemp(join(tmpdir(), "campusos-todohub-limits-")); roots.push(root);
    const executablePath = join(root, "synthetic-todohub"); const selected = { executablePath, databasePath: join(root, "cache.db") };
    await writeFile(executablePath, `#!${process.execPath}\nprocess.stdout.write(Buffer.from([0xff]));\n`); await chmod(executablePath, 0o755);
    await expect(runTodoHubSnapshot(selected, new AbortController().signal)).rejects.toThrow("INVALID_SNAPSHOT");
    await writeFile(executablePath, `#!${process.execPath}\nprocess.stdout.write(Buffer.alloc(21 * 1024 * 1024, 65));\n`);
    await expect(runTodoHubSnapshot(selected, new AbortController().signal)).rejects.toThrow("OUTPUT_LIMIT");
    const abort = new AbortController(); abort.abort();
    await expect(runTodoHubSnapshot(selected, abort.signal)).rejects.toThrow("SOURCE_CANCELLED");
  });
});
