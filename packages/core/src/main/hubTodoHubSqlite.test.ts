import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseService } from "./databaseService";
import { createTodoHubController } from "./hubTodoHub";
import { createInboxService, type PayloadCodec } from "./hubInboxService";

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const codec: PayloadCodec = { encode: text => Buffer.from(text).toString("base64"), decode: text => Buffer.from(text, "base64").toString() };
const paths = { executablePath: "/synthetic/todohub", databasePath: "/synthetic/source.db" };
const snapshot = JSON.stringify({ kind: "todohub.snapshot", schema_version: 1, database_path: paths.databasePath,
  generated_at: "2026-10-27T09:00:00+08:00", complete: true, count: 1,
  todos: [{ key: "wechat:class:message", source: "wechat", chat_id: "class", chat_name: "合成课程", chat_type: "group", msg_id: "message",
    sender: "老师", ts: "2026-10-26T09:00:00+08:00", deadline: "2026-10-30T00:00:00", deadline_precision: "unverified",
    summary: "提交合成作业", excerpt: "仅测试的私密通知片段", score: 5, reasons: ["行动要求"], needs_confirm: true,
    llm_used: false, status: "open", created_at: "2026-10-26T09:00:00+08:00", updated_at: "2026-10-26T09:00:00+08:00", media: null }] });

describe("TodoHub imports in the existing SQLite", () => {
  it("persists protected origins and tombstone receipts across reopen without creating tasks", async () => {
    const root = await mkdtemp(join(tmpdir(), "campusos-todohub-sqlite-")); roots.push(root);
    const databasePath = join(root, "campusos.sqlite");
    let storage = createDatabaseService({ databasePath });
    const makeController = () => createTodoHubController({ storage, codec, accountId: async () => "account-a", onChanged: vi.fn(),
      canonicalPaths: async value => value, run: async () => snapshot });
    const first = makeController();
    await first.configure({ ...paths, expectedAccountId: "account-a" });
    const preview = await first.preview({ expectedAccountId: "account-a" });
    const result = await first.importSelected({ expectedAccountId: "account-a", previewId: preview.id, keys: ["wechat:class:message"] });
    expect(result.state.records[0]!.origin).toMatchObject({ source: "wechat", key: "wechat:class:message" });
    expect(storage.loadLocalTasks()).toBeNull();
    expect(createInboxService(storage, codec).load("account-b").records).toEqual([]);
    createInboxService(storage, codec).mutate("account-a", { kind: "delete", id: result.state.records[0]!.id }, []);
    first.close(); storage.close();
    expect((await readFile(databasePath)).includes(Buffer.from("仅测试的私密通知片段"))).toBe(false);
    storage = createDatabaseService({ databasePath });
    const reopened = makeController();
    try {
      const previewAgain = await reopened.preview({ expectedAccountId: "account-a" });
      expect(previewAgain.rows[0]).toMatchObject({ imported: true, canImport: false, recordId: null });
      expect(await reopened.importSelected({ expectedAccountId: "account-a", previewId: previewAgain.id, keys: ["wechat:class:message"] })).toMatchObject({ imported: 0, skipped: 1 });
      expect(createInboxService(storage, codec).load("account-a").records).toEqual([]);
    } finally { reopened.close(); storage.close(); }
  });

  it("rolls back inbox, outbox and receipts together when the receipt write fails", async () => {
    const root = await mkdtemp(join(tmpdir(), "campusos-todohub-rollback-")); roots.push(root);
    const storage = createDatabaseService({ databasePath: join(root, "campusos.sqlite") });
    const controller = createTodoHubController({ storage, codec, accountId: async () => "account-a", onChanged: vi.fn(),
      canonicalPaths: async value => value, run: async () => snapshot });
    try {
      await controller.configure({ ...paths, expectedAccountId: "account-a" });
      const before = storage.loadHubLocalState("account-a", "todohub-source");
      const preview = await controller.preview({ expectedAccountId: "account-a" });
      const save = storage.saveHubLocalState.bind(storage);
      const spy = vi.spyOn(storage, "saveHubLocalState").mockImplementation((account, key, value, savedAt) => {
        if (key === "todohub-source") throw new Error("synthetic receipt write failure");
        save(account, key, value, savedAt);
      });
      await expect(controller.importSelected({ expectedAccountId: "account-a", previewId: preview.id, keys: ["wechat:class:message"] })).rejects.toThrow("synthetic receipt write failure");
      expect(storage.loadHubLocalState("account-a", "inbox")).toBeNull();
      expect(storage.loadHubLocalState("account-a", "outbox")).toBeNull();
      expect(storage.loadHubLocalState("account-a", "todohub-source")).toEqual(before);
      spy.mockRestore();
      expect(await controller.importSelected({ expectedAccountId: "account-a", previewId: preview.id, keys: ["wechat:class:message"] })).toMatchObject({ imported: 1, skipped: 0 });
      expect(storage.loadLocalTasks()).toBeNull();
    } finally { controller.close(); storage.close(); }
  });
});
