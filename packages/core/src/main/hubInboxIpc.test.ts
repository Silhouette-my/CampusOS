import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDatabaseService } from "./databaseService";
import { createTaskRecord } from "./scheduleDomain";
import { inboxRecordCandidates, proposeInboxCandidates } from "../../../shared/src/hubInboxCandidates";
import type { LocalTaskInput, LocalTaskRecord } from "@campusos/shared";

const mocked = vi.hoisted(() => ({
  encryptionAvailable: true,
  encryptString: vi.fn((value: string) => Buffer.from(`safe:${value}`, "utf8")),
  decryptString: vi.fn((value: Buffer) => {
    const decoded = value.toString("utf8");
    if (!decoded.startsWith("safe:")) throw new Error("invalid ciphertext");
    return decoded.slice("safe:".length);
  }),
  showOpenDialog: vi.fn(async () => ({ canceled: true, filePaths: [] as string[] }))
}));

vi.mock("electron", () => ({
  safeStorage: {
    isEncryptionAvailable: () => mocked.encryptionAvailable,
    getSelectedStorageBackend: () => "keychain",
    encryptString: mocked.encryptString,
    decryptString: mocked.decryptString
  },
  dialog: { showOpenDialog: mocked.showOpenDialog }
}));

import { createInboxController } from "./hubInboxIpc";

const roots: string[] = [];
const now = "2026-10-14T00:00:00.000Z";
const makeDatabase = async () => {
  const root = await mkdtemp(join(tmpdir(), "campusos-inbox-ipc-"));
  roots.push(root);
  return createDatabaseService({ databasePath: join(root, "campusos.sqlite") });
};

afterEach(async () => {
  vi.useRealTimers();
  mocked.encryptionAvailable = true;
  mocked.encryptString.mockClear();
  mocked.decryptString.mockClear();
  mocked.showOpenDialog.mockClear();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe("Hub Inbox IPC controller", () => {
  it("reports candidate confirmation as saved when only its postcommit refresh fails", async () => {
    const database = await makeDatabase();
    try {
      const onChanged = vi.fn(async () => { throw new Error("synthetic refresh failure"); });
      const saveTask = vi.fn(() => "unused");
      const controller = createInboxController({ storage: database, accountId: async () => "account-a", itemIds: () => [], saveTask, onChanged });
      const input = { title: "待审核通知", text: "【物理】报告时间待确认", source: "manual" as const };
      const candidates = proposeInboxCandidates(input);
      await expect(controller.mutate({ kind: "confirm", input, candidates, expectedAccountId: "account-a" })).rejects.toThrow("SAVED_REFRESH_FAILED: 入箱更改已保存");
      const saved = await controller.load();
      expect(saved).toMatchObject({ revision: 1, records: [{ text: input.text, candidates: [{ title: "报告时间待确认", scheduledTaskId: null }] }] });
      expect(saved.records).toHaveLength(1);
      expect(saveTask).not.toHaveBeenCalled();
      expect(database.loadLocalTasks()).toBeNull();
      expect(onChanged).toHaveBeenCalledTimes(1);
      await expect(controller.mutate({ kind: "confirm", input, candidates: [{ ...candidates[0], evidence: { start: 0, end: 2, text: "假的" } }] })).rejects.toThrow("INVALID_ARGUMENT");
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect((await controller.load()).records).toHaveLength(1);
    } finally { database.close(); }
  });

  it("retains candidate edits after refresh failure while preserving the account return guard", async () => {
    const database = await makeDatabase();
    try {
      let account = "account-a";
      const onChanged = vi.fn(async () => {});
      const saveTask = vi.fn(() => "unused");
      const controller = createInboxController({ storage: database, accountId: async () => account, itemIds: () => [], saveTask, onChanged });
      const captured = await controller.mutate({ kind: "confirm", input: { title: "通知", text: "原文的报告通知", source: "manual" } });
      const record = captured.records[0]!;
      const candidate = inboxRecordCandidates(record)[0]!;
      const edit = { kind: "candidate-edit", id: record.id, candidateId: candidate.id, expectedAccountId: account, expectedRevision: captured.revision,
        title: "已编辑的报告标题", courseName: "物理", type: "deadline", startAt: null, endAt: null };
      onChanged.mockImplementation(async () => { throw new Error("synthetic refresh failure"); });
      await expect(controller.mutate(edit)).rejects.toThrow("SAVED_REFRESH_FAILED: 入箱更改已保存");
      const saved = await controller.load();
      expect(saved).toMatchObject({ revision: captured.revision + 1, records: [{ candidates: [{ title: edit.title, courseName: edit.courseName, evidence: candidate.evidence, scheduledTaskId: null }] }] });
      await expect(controller.mutate(edit)).rejects.toThrow("STALE_DATA");
      expect(saveTask).not.toHaveBeenCalled();
      onChanged.mockImplementation(async () => { account = "account-b"; throw new Error("synthetic refresh failure"); });
      await expect(controller.mutate({ ...edit, expectedRevision: saved.revision, title: "再次编辑" })).rejects.toThrow("ACCOUNT_CHANGED");
      expect(database.loadHubLocalState("account-b", "inbox")).toBeNull();
      expect(database.loadLocalTasks()).toBeNull();
    } finally { database.close(); }
  });

  it("adopts each confirmed candidate once into existing local tasks while keeping other dates unknown", async () => {
    const database = await makeDatabase();
    try {
      const saveTask = vi.fn((input: LocalTaskInput) => {
        const task = createTaskRecord(input);
        database.saveLocalTasks([...(database.loadLocalTasks()?.tasks as LocalTaskRecord[] ?? []), task], now);
        return task.id;
      });
      const onChanged = vi.fn();
      const controller = createInboxController({ storage: database, accountId: async () => "account-a", itemIds: () => [], saveTask, onChanged });
      const captured = await controller.mutate({ kind: "confirm", input: {
        title: "两项合成通知", text: "【物理】周五提交秘密报告正文\n【数学】时间待定的习题", source: "manual"
      } });
      const record = captured.records[0]!;
      const candidates = inboxRecordCandidates(record);
      const adoption = { id: record.id, candidateId: candidates[0]!.id, expectedAccountId: "account-a", expectedRevision: captured.revision,
        title: "用户编辑的报告", courseName: "物理实验", type: "deadline" as const, startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-02T18:00:00+08:00" };
      await expect(controller.adoptCandidate({ ...adoption, expectedAccountId: "account-b" })).rejects.toThrow("ACCOUNT_CHANGED");
      await expect(controller.adoptCandidate({ ...adoption, startAt: null, endAt: null })).rejects.toThrow("请先确认开始和结束时间");
      await expect(controller.adoptCandidate({ ...adoption, endAt: adoption.startAt })).rejects.toThrow("结束时间必须晚于开始时间");
      expect(saveTask).not.toHaveBeenCalled();
      const saved = await controller.adoptCandidate(adoption);
      expect(saved.records[0]).toMatchObject({ processed: false, candidates: [
        { title: adoption.title, scheduledTaskId: expect.any(String), evidence: candidates[0]!.evidence },
        { startAt: null, endAt: null, scheduledTaskId: null }
      ] });
      const tasks = database.loadLocalTasks()?.tasks as LocalTaskRecord[];
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ title: adoption.title, courseName: adoption.courseName, type: "deadline", reminderMode: "global" });
      expect(tasks[0]?.source).toBeNull();
      expect(tasks[0]?.description).not.toContain("秘密报告正文");
      await expect(controller.adoptCandidate(adoption)).rejects.toThrow("STALE_DATA");
      await expect(controller.adoptCandidate({ ...adoption, expectedRevision: saved.revision })).rejects.toThrow("ALREADY_ADOPTED");
      await expect(controller.schedule({ id: record.id, expectedRevision: saved.revision, title: "另建整条日程", startAt: adoption.startAt, endAt: adoption.endAt })).rejects.toThrow("STALE_DATA");
      expect(saveTask).toHaveBeenCalledTimes(1);
      const second = await controller.adoptCandidate({ ...adoption, expectedRevision: saved.revision, candidateId: candidates[1]!.id, title: "数学习题", type: "fixed" });
      expect(second.records[0]?.processed).toBe(true);
      expect(database.loadLocalTasks()?.tasks).toHaveLength(2);
      const serializedOutbox = JSON.stringify(database.loadHubLocalState("account-a", "outbox"));
      expect(serializedOutbox).not.toContain("秘密报告正文");
      expect(serializedOutbox).not.toContain(adoption.title);
      expect(database.loadHubJournal("account-a")).toBeNull();
    } finally { database.close(); }
  });

  it("rolls candidate task writes back if task storage or protected Inbox persistence fails", async () => {
    const database = await makeDatabase();
    try {
      let failAfterTaskWrite = true;
      const saveTask = vi.fn((input: LocalTaskInput) => {
        database.saveLocalTasks([input], now);
        if (failAfterTaskWrite) throw new Error("synthetic task write failure");
        return "task-created";
      });
      const onChanged = vi.fn();
      const controller = createInboxController({ storage: database, accountId: async () => "account-a", itemIds: () => [], saveTask, onChanged });
      const captured = await controller.mutate({ kind: "confirm", input: { title: "合成报告", text: "原文依据保持在入箱", source: "manual" } });
      const record = captured.records[0]!;
      const action = { id: record.id, candidateId: inboxRecordCandidates(record)[0]!.id, expectedAccountId: "account-a", expectedRevision: captured.revision,
        title: "合成待办", courseName: null, type: "deadline", startAt: "2026-11-01T09:00:00Z", endAt: "2026-11-01T10:00:00Z" };
      const originalInbox = database.loadHubLocalState("account-a", "inbox");
      const originalOutbox = database.loadHubLocalState("account-a", "outbox");
      await expect(controller.adoptCandidate(action)).rejects.toThrow("synthetic task write failure");
      expect(database.loadLocalTasks()).toBeNull();
      expect(database.loadHubLocalState("account-a", "inbox")).toEqual(originalInbox);
      expect(database.loadHubLocalState("account-a", "outbox")).toEqual(originalOutbox);
      failAfterTaskWrite = false;
      mocked.encryptionAvailable = false;
      await expect(controller.adoptCandidate(action)).rejects.toThrow("PERMISSION_REQUIRED");
      expect(database.loadLocalTasks()).toBeNull();
      expect(database.loadHubLocalState("account-a", "inbox")).toEqual(originalInbox);
      expect(database.loadHubLocalState("account-a", "outbox")).toEqual(originalOutbox);
      expect(onChanged).toHaveBeenCalledTimes(1);
      mocked.encryptionAvailable = true;
      await controller.adoptCandidate(action);
      expect(database.loadLocalTasks()?.tasks).toHaveLength(1);
    } finally { database.close(); }
  });

  it("reports a committed adoption on refresh failure and does not reveal a result after account switching", async () => {
    const database = await makeDatabase();
    try {
      let account = "account-a";
      let failRefresh = false;
      const onChanged = vi.fn(async () => { if (failRefresh) throw new Error("synthetic refresh failure"); });
      const saveTask = vi.fn((input: LocalTaskInput) => { database.saveLocalTasks([input], now); return "task-saved"; });
      const controller = createInboxController({ storage: database, accountId: async () => account, itemIds: () => [], saveTask, onChanged });
      const captured = await controller.mutate({ kind: "confirm", input: { title: "合成通知", text: "报告", source: "manual" } });
      const record = captured.records[0]!;
      const action = { id: record.id, candidateId: inboxRecordCandidates(record)[0]!.id, expectedAccountId: account, expectedRevision: captured.revision,
        title: "报告", courseName: null, type: "deadline", startAt: "2026-11-01T09:00:00Z", endAt: "2026-11-01T10:00:00Z" };
      failRefresh = true;
      await expect(controller.adoptCandidate(action)).rejects.toThrow("SAVED_REFRESH_FAILED");
      expect(database.loadLocalTasks()?.tasks).toHaveLength(1);
      failRefresh = false;
      const current = await controller.load();
      expect(current.records[0]?.candidates?.[0]?.scheduledTaskId).toBe("task-saved");
      await expect(controller.adoptCandidate({ ...action, expectedRevision: current.revision })).rejects.toThrow("ALREADY_ADOPTED");
      const next = await controller.mutate({ kind: "confirm", input: { title: "另一个通知", text: "报告2", source: "manual" } });
      const nextRecord = next.records.at(-1)!;
      onChanged.mockImplementation(async () => { account = "account-b"; });
      await expect(controller.adoptCandidate({ ...action, id: nextRecord.id, candidateId: inboxRecordCandidates(nextRecord)[0]!.id, expectedRevision: next.revision })).rejects.toThrow("ACCOUNT_CHANGED");
      expect(database.loadHubLocalState("account-b", "inbox")).toBeNull();
    } finally { database.close(); }
  });

  it("holds one transient browser draft without saving or triggering notifications until explicit confirmation", async () => {
    const database = await makeDatabase();
    try {
      const onChanged = vi.fn(); const onPendingChanged = vi.fn();
      const controller = createInboxController({ storage: database, accountId: async () => "account-a", itemIds: () => [], saveTask: () => "unused", onChanged, onPendingChanged });
      const input = { source: "manual", title: "pta 页面选文", text: "仅合成的浏览器正文", sourceRef: "https://synthetic.example/course/1" };
      const receipt = await controller.stage(input, "account-a");
      expect(receipt).toMatchObject({ staged: true, id: expect.any(String), expiresAt: expect.any(String) });
      expect(JSON.stringify(receipt)).not.toContain(input.text);
      expect(await controller.pending()).toEqual({ id: receipt.id, accountId: "account-a", title: input.title, expiresAt: receipt.expiresAt });
      expect(database.loadHubLocalState("account-a", "inbox")).toBeNull();
      expect(database.loadHubLocalState("account-a", "outbox")).toBeNull();
      expect(mocked.encryptString).not.toHaveBeenCalled();
      expect(onChanged).not.toHaveBeenCalled();
      await expect(controller.stage(input, "account-a")).rejects.toThrow("PENDING_CAPTURE_EXISTS");
      const reviewed = await controller.reviewPending({ id: receipt.id, expectedAccountId: "account-a" });
      expect(reviewed).toMatchObject(input);
      expect(await controller.pending()).toBeNull();
      expect(database.loadHubLocalState("account-a", "inbox")).toBeNull();
      await controller.mutate({ kind: "confirm", input }, "account-a");
      expect((await controller.load()).records[0]).toMatchObject(input);
      expect(onChanged).toHaveBeenCalledTimes(1);
      expect(onPendingChanged).toHaveBeenCalledTimes(2);
    } finally { database.close(); }
  });

  it("expires transient drafts and discards them across accounts without revealing their body", async () => {
    vi.useFakeTimers();
    const database = await makeDatabase();
    try {
      let account = "account-a";
      const controller = createInboxController({ storage: database, accountId: async () => account, itemIds: () => [], saveTask: () => "unused", onChanged: vi.fn() });
      const input = { source: "manual", title: "合成标题", text: "合成私密正文" };
      const first = await controller.stage(input, account);
      await vi.advanceTimersByTimeAsync(5 * 60_000);
      expect(await controller.pending()).toBeNull();
      await expect(controller.reviewPending({ id: first.id, expectedAccountId: account })).rejects.toThrow("PENDING_CAPTURE_EXPIRED");
      const second = await controller.stage(input, account);
      account = "account-b";
      await expect(controller.reviewPending({ id: second.id, expectedAccountId: "account-a" })).rejects.toThrow("ACCOUNT_CHANGED");
      expect(await controller.pending()).toBeNull();
      account = "account-a";
      expect(await controller.pending()).toBeNull();
      await expect(controller.stage(input, "account-b")).rejects.toThrow("ACCOUNT_CHANGED");
      expect(database.loadHubLocalState(account, "inbox")).toBeNull();
    } finally { database.close(); }
  });

  it("allows a transient draft to be consumed only once, and explicit dismissal never saves it", async () => {
    const database = await makeDatabase();
    try {
      const controller = createInboxController({ storage: database, accountId: async () => "account-a", itemIds: () => [], saveTask: () => "unused", onChanged: vi.fn() });
      const receipt = await controller.stage({ source: "manual", title: "合成标题", text: "合成正文" }, "account-a");
      const request = { id: receipt.id, expectedAccountId: "account-a" };
      const results = await Promise.allSettled([controller.reviewPending(request), controller.reviewPending(request)]);
      expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
      const next = await controller.stage({ source: "manual", title: "合成标题2", text: "合成正文2" }, "account-a");
      await controller.discardPending({ id: next.id, expectedAccountId: "account-a" });
      expect(await controller.pending()).toBeNull();
      expect(database.loadHubLocalState("account-a", "inbox")).toBeNull();
    } finally { database.close(); }
  });

  it("rejects confirmation under a new account after a browser draft was reviewed", async () => {
    const database = await makeDatabase();
    try {
      let account = "account-a";
      const controller = createInboxController({ storage: database, accountId: async () => account, itemIds: () => [], saveTask: () => "unused", onChanged: vi.fn() });
      const input = { source: "manual", title: "合成标题", text: "账号 A 的合成正文" };
      const receipt = await controller.stage(input, account);
      await controller.reviewPending({ id: receipt.id, expectedAccountId: account });
      account = "account-b";
      await expect(controller.mutate({ kind: "confirm", input, expectedAccountId: "account-a" })).rejects.toThrow("ACCOUNT_CHANGED");
      expect(database.loadHubLocalState("account-b", "inbox")).toBeNull();
      expect(database.loadHubLocalState("account-a", "inbox")).toBeNull();
    } finally { database.close(); }
  });

  it("requires OS encryption before saving any captured body", async () => {
    const database = await makeDatabase();
    try {
      mocked.encryptionAvailable = false;
      const controller = createInboxController({
        storage: database, accountId: async () => "account-a", itemIds: () => [],
        saveTask: () => "unused", onChanged: vi.fn()
      });
      await expect(controller.mutate({ kind: "confirm", input: {
        text: "private body", title: "private title", source: "manual"
      } })).rejects.toThrow(/PERMISSION_REQUIRED/);
      expect(database.loadHubLocalState("account-a", "inbox")).toBeNull();
    } finally { database.close(); }
  });

  it("commits task creation and Inbox scheduling together, and rejects a duplicate schedule", async () => {
    const database = await makeDatabase();
    try {
      const onChanged = vi.fn();
      let failAfterTaskWrite = true;
      const saveTask = vi.fn((input: { title: string }) => {
        const tasks = database.loadLocalTasks()?.tasks as unknown[] | undefined;
        database.saveLocalTasks([...(tasks ?? []), input], now);
        if (failAfterTaskWrite) throw new Error("task save failed after write");
        return `task-${(tasks?.length ?? 0) + 1}`;
      });
      const controller = createInboxController({
        storage: database, accountId: async () => "account-a", itemIds: () => [], saveTask, onChanged
      });
      const capture = await controller.mutate({ kind: "confirm", input: {
        text: "提交报告 2026-10-20T18:00:00Z", title: "实验报告", source: "manual"
      } });
      const recordId = capture.records[0]!.id;
      const schedule = { id: recordId, expectedRevision: capture.revision, title: "实验报告", startAt: "2026-10-20T17:00:00Z", endAt: "2026-10-20T18:00:00Z" };

      await expect(controller.schedule(schedule)).rejects.toThrow("task save failed after write");
      expect(database.loadLocalTasks()).toBeNull();
      await expect(controller.load()).resolves.toMatchObject({ revision: capture.revision, records: [{ scheduledTaskId: null }] });
      expect(onChanged).toHaveBeenCalledTimes(1);

      failAfterTaskWrite = false;
      const scheduled = await controller.schedule(schedule);
      expect(database.loadLocalTasks()?.tasks).toMatchObject([{ title: "实验报告" }]);
      expect(scheduled).toMatchObject({ revision: capture.revision + 1, records: [{ scheduledTaskId: "task-1", processed: true }] });
      await expect(controller.schedule({ ...schedule, expectedRevision: scheduled.revision })).rejects.toThrow(/STALE_DATA/);
      expect(database.loadLocalTasks()?.tasks).toHaveLength(1);
      expect(onChanged).toHaveBeenCalledTimes(2);

      const persisted = database.loadHubLocalState("account-a", "inbox") as { protectedPayload: string };
      expect(persisted.protectedPayload).not.toContain("提交报告");
      expect(mocked.encryptString).toHaveBeenCalled();
      expect(mocked.decryptString).toHaveBeenCalled();
    } finally { database.close(); }
  });

  it("keeps encrypted Inbox state isolated by account in SQLite", async () => {
    const database = await makeDatabase();
    try {
      const controller = createInboxController({
        storage: database, accountId: async () => "account-a", itemIds: () => [],
        saveTask: () => "unused", onChanged: vi.fn()
      });
      await controller.mutate({ kind: "confirm", input: { text: "正文", title: "标题", source: "manual" } });
      expect(database.loadHubLocalState("account-b", "inbox")).toBeNull();
      await expect(controller.load()).resolves.toMatchObject({ accountId: "account-a", records: [{ text: "正文" }] });
      const outboxJson = JSON.stringify(database.loadHubLocalState("account-a", "outbox"));
      expect(outboxJson).not.toContain("正文");
      expect(outboxJson).not.toContain("标题");
      const direct = new Database(database.databasePath, { readonly: true });
      try {
        const rows = direct.prepare("SELECT account_id, state_json FROM hub_local_state WHERE state_key='inbox'").all() as { account_id: string; state_json: string }[];
        expect(rows).toHaveLength(1);
        expect(rows[0]?.account_id).toBe("account-a");
        expect(rows[0]?.state_json).not.toContain("正文");
      } finally { direct.close(); }
    } finally { database.close(); }
  });

  it("preserves v16 hub and task records when Node reopens and upgrades the database to v17", async () => {
    const database = await makeDatabase();
    const path = database.databasePath;
    database.saveLocalTasks([{ id: "existing-task", title: "保留作业" }], now);
    database.saveHubJournal("account-a", { accountId: "account-a", marker: "v16-journal" }, now);
    database.close();

    const legacy = new Database(path);
    legacy.exec("DROP TABLE hub_local_state; DELETE FROM schema_migrations WHERE version = 17;");
    legacy.close();

    const reopened = createDatabaseService({ databasePath: path });
    try {
      expect(reopened.schemaVersion).toBe(17);
      expect(reopened.loadLocalTasks()?.tasks).toEqual([{ id: "existing-task", title: "保留作业" }]);
      expect(reopened.loadHubJournal("account-a")).toEqual({ accountId: "account-a", marker: "v16-journal" });
      expect(reopened.loadHubJournal("account-b")).toBeNull();
    } finally { reopened.close(); }
  });

  it("does not write Inbox or outbox state under a second account resolver result", async () => {
    const database = await makeDatabase();
    try {
      const alreadySwitched = createInboxController({
        storage: database, accountId: async () => "account-b", itemIds: () => [], saveTask: () => "unused", onChanged: vi.fn()
      });
      await expect(alreadySwitched.load("account-a")).rejects.toThrow(/ACCOUNT_CHANGED/);
      await expect(alreadySwitched.mutate({ kind: "confirm", input: {
        text: "must not persist", title: "must not persist", source: "manual"
      } }, "account-a")).rejects.toThrow(/ACCOUNT_CHANGED/);
      expect(database.loadHubLocalState("account-b", "inbox")).toBeNull();

      const accountId = vi.fn().mockResolvedValueOnce("account-a").mockResolvedValueOnce("account-b");
      const controller = createInboxController({
        storage: database, accountId, itemIds: () => [], saveTask: () => "unused", onChanged: vi.fn()
      });
      await expect(controller.mutate({ kind: "confirm", input: {
        text: "account-a private body", title: "account-a title", source: "manual"
      } }, "account-a")).rejects.toThrow(/ACCOUNT_CHANGED/);

      expect(database.loadHubLocalState("account-b", "inbox")).toBeNull();
      expect(database.loadHubLocalState("account-b", "outbox")).toBeNull();
      expect(database.loadHubLocalState("account-a", "inbox")).not.toBeNull();
      expect(database.loadHubLocalState("account-a", "outbox")).not.toBeNull();
    } finally { database.close(); }
  });
});
