import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDatabaseService } from "./databaseService";
import { applyHubSync, createHubState } from "@campusos/shared";
import type { HubHostOperation } from "./hubLocalHost";
import type { createInboxController } from "./hubInboxIpc";
import { createInboxService, type LocalStateStorage } from "./hubInboxService";
import { createHubHostBusiness } from "./hubHostBusiness";
import type { HubStorage } from "./hubService";
import { loadHubOutbox, saveHubOutbox } from "./hubEventStore";

const accountId = "account-a";
const now = "2026-10-14T12:00:00.000Z";
const observedAt = "2026-10-14T11:55:00.000Z";
const assignments = [
  { sourceId: "report", title: "实验报告", courseName: "物理实验", dueAt: "2026-10-15T10:00:00Z", observedAt },
  { sourceId: "reading", title: "阅读材料", courseName: "物理实验", dueAt: null, observedAt, description: "PRIVATE_OTHER_TASK_DESCRIPTION" }
];
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

const makeStorage = () => {
  const journals = new Map<string, unknown>();
  const local = new Map<string, unknown>();
  let transactionDepth = 0;
  const storage = {
    loadHubJournal: (account: string) => journals.get(account) ?? null,
    saveHubJournal: (account: string, state: unknown) => { journals.set(account, state); },
    saveHubLocalState: (account: string, key: string, value: unknown) => { local.set(`${account}:${key}`, value); },
    loadHubLocalState: (account: string, key: string) => local.get(`${account}:${key}`) ?? null,
    transaction: <T>(operation: () => T): T => { transactionDepth++; try { return operation(); } finally { transactionDepth--; } }
  };
  return { storage: storage as HubStorage & LocalStateStorage, journals, local, get transactionDepth() { return transactionDepth; } };
};

const makeJournal = () => applyHubSync(createHubState(accountId), {
  accountId, connector: "fixture-learning", scope: "course:physics", coverage: "complete", successful: true,
  attemptedAt: now, observedAt, sourceStatus: "ok", removalSemantics: false, assignments
}).state;

const makeInbox = (storage: LocalStateStorage, getItemIds: () => string[]) => {
  const service = createInboxService(storage, {
    encode: value => `test:${Buffer.from(value).toString("base64")}`,
    decode: value => Buffer.from(value.slice("test:".length), "base64").toString()
  }, () => now);
  const inbox = {
    load: (expectedAccountId?: string) => {
      if (expectedAccountId && expectedAccountId !== accountId) throw new Error("ACCOUNT_CHANGED");
      return service.load(accountId);
    },
    preview: (input: unknown) => service.preview(input),
    mutate: (input: unknown, expectedAccountId?: string) => {
      if (expectedAccountId && expectedAccountId !== accountId) throw new Error("ACCOUNT_CHANGED");
      return service.mutate(accountId, input, getItemIds());
    }
  } as unknown as ReturnType<typeof createInboxController>;
  return { inbox, service };
};

const businessFor = (database = makeStorage(), account: () => Promise<string> = async () => accountId, changed = vi.fn(async () => undefined)) => {
  database.journals.set(accountId, makeJournal());
  const state = database.journals.get(accountId) as ReturnType<typeof makeJournal>;
  const ids = state.items.map(item => item.id);
  const { inbox, service } = makeInbox(database.storage, () => ids);
  const execute = createHubHostBusiness({ storage: database.storage, accountId: account, inbox, changed, now: () => now });
  return { database, execute, ids, inbox, service, changed };
};

const call = (execute: ReturnType<typeof createHubHostBusiness>, operation: HubHostOperation, args: Record<string, unknown> = {}, account = accountId) => execute(account, operation, args);

describe("Hub host business operations", () => {
  it("stages only a strict browser selection for the current account and keeps preview independent", async () => {
    const { inbox, execute, database } = businessFor();
    inbox.stage = vi.fn(async () => ({ staged: true as const, id: "draft", expiresAt: now }));
    const args = { source: "pta", page: { origin: "https://synthetic.example", path: "/course/1" }, observedAt, selection: "合成选文" };
    await expect(call(execute, "capture.preview", args)).resolves.toMatchObject({ text: "合成选文" });
    expect(inbox.stage).not.toHaveBeenCalled();
    await expect(call(execute, "capture.stage", args)).resolves.toMatchObject({ staged: true });
    expect(inbox.stage).toHaveBeenCalledWith({ source: "manual", sourceRef: "https://synthetic.example/course/1", title: "pta 页面选文", text: "合成选文" }, accountId);
    expect(database.local.size).toBe(0);
    await expect(call(execute, "capture.stage", { ...args, page: { ...args.page, path: "/course?token=private" } })).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(execute, "capture.stage", { ...args, page: { ...args.page, path: "//other.example/course" } })).rejects.toThrow("PERMISSION_DENIED");
    await expect(call(execute, "capture.stage", args, "account-b")).rejects.toThrow("ACCOUNT_CHANGED");
  });

  it("applies strict operation schemas and binds every request to the active account", async () => {
    const { execute, database } = businessFor();
    await expect(call(execute, "tasks.list", { includeSecrets: true })).rejects.toThrow();
    await expect(call(execute, "work.set", { itemId: "x", state: "done", accountId: "account-b" })).rejects.toThrow();
    await expect(call(execute, "tasks.list", {}, "account-b")).rejects.toThrow(/ACCOUNT_CHANGED/);

    let active = accountId;
    let releaseChange!: () => void;
    const changed = vi.fn(() => new Promise<void>(resolve => { releaseChange = resolve; }));
    const switched = businessFor(undefined, async () => active, changed);
    const pending = call(switched.execute, "work.set", { itemId: switched.ids[0], state: "done" });
    await vi.waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    active = "account-b";
    releaseChange();
    await expect(pending).rejects.toThrow(/ACCOUNT_CHANGED/);
    expect(database.journals.has("account-b")).toBe(false);
  });

  it("returns minimal Inbox write receipts and rejects workspace capability laundering", async () => {
    const { execute, database, ids, service } = businessFor();
    const old = service.mutate(accountId, { kind: "confirm", input: { text: "PRIVATE_OLD_INBOX_BODY", title: "Private old title", source: "manual" } }, ids);
    const oldRecordId = old.records[0]!.id;
    const captured = await call(execute, "capture.confirm", { text: "新原文", title: "新事项", source: "manual" });
    expect(captured).toMatchObject({ confirmed: true, revision: old.revision + 1, id: expect.any(String) });
    expect(Object.keys(captured as object).sort()).toEqual(["confirmed", "id", "revision"]);
    expect(JSON.stringify(captured)).not.toContain("PRIVATE_OLD_INBOX_BODY");
    expect(JSON.stringify(captured)).not.toContain("Private old title");

    const processed = await call(execute, "inbox.process", { id: oldRecordId, processed: true });
    expect(processed).toMatchObject({ id: oldRecordId, processed: true, revision: old.revision + 2 });
    expect(Object.keys(processed as object).sort()).toEqual(["id", "processed", "revision"]);
    expect(JSON.stringify(processed)).not.toContain("PRIVATE_OLD_INBOX_BODY");

    const workspace = await call(execute, "workspace.set", { kind: "workspace", name: "物理课", workspaceKind: "course" });
    expect(workspace).toMatchObject({ updated: true, revision: old.revision + 3, workspaceId: expect.any(String) });
    expect(Object.keys(workspace as object).sort()).toEqual(["revision", "updated", "workspaceId"]);
    expect(JSON.stringify(workspace)).not.toContain("PRIVATE_OLD_INBOX_BODY");
    const workspaceId = (workspace as { workspaceId: string }).workspaceId;
    const assigned = await call(execute, "workspace.set", { kind: "assign", id: oldRecordId, workspaceId, linkedItemId: ids[0] });
    expect(assigned).toMatchObject({ updated: true, revision: old.revision + 4, workspaceId });
    expect(Object.keys(assigned as object).sort()).toEqual(["revision", "updated", "workspaceId"]);
    const beforeLaunder = service.load(accountId);
    await expect(call(execute, "workspace.set", { kind: "confirm", input: {
      text: "must not be saved", title: "laundered", source: "manual"
    } })).rejects.toThrow();
    expect(service.load(accountId)).toEqual(beforeLaunder);
    expect(database.local.has(`${accountId}:inbox`)).toBe(true);
    await expect(call(execute, "capture.preview", { text: "x", title: "x", source: "manual", extra: 1 })).rejects.toThrow();
    await expect(call(execute, "capture.preview", {
      source: "pta", page: { origin: "https://portal.example.edu", path: "//evil.example/" },
      observedAt: now, selection: "selected text"
    })).rejects.toThrow(/PERMISSION_DENIED/);
  });

  it("expires stale watch cursors, replays retained events, and reports event gaps", async () => {
    const { execute, database } = businessFor();
    saveHubOutbox(database.storage, accountId, {
      version: 1, baselineEstablished: true, nextCursor: 5,
      events: [
        { cursor: 2, id: "e2", entityId: "item-2", revision: 2, kind: "updated", scope: "course:physics", observedAt, gap: false },
        { cursor: 3, id: "e3", entityId: "item-3", revision: 3, kind: "updated", scope: "course:physics", observedAt, gap: true },
        { cursor: 4, id: "e4", entityId: "item-4", revision: 4, kind: "removed", scope: "course:physics", observedAt, gap: false }
      ], consumers: []
    }, now);
    await expect(call(execute, "watch.read", { after: 0 })).rejects.toThrow(/CURSOR_EXPIRED/);
    await expect(call(execute, "watch.read", { after: 5 })).rejects.toThrow(/CURSOR_EXPIRED/);
    await expect(call(execute, "watch.read", { after: 1, limit: 2 })).resolves.toMatchObject({
      events: [{ cursor: 2 }, { cursor: 3, gap: true }], nextCursor: 3, gap: true
    });
    await expect(call(execute, "watch.read", { after: 3 })).resolves.toMatchObject({ events: [{ cursor: 4 }], nextCursor: 4, gap: false });
    expect(loadHubOutbox(database.storage, accountId).nextCursor).toBe(5);
  });

  it("exports only explicitly selected calendar items and omits unknown-time events", async () => {
    const { execute, ids } = businessFor();
    const selected = await call(execute, "calendar.export", { itemIds: [ids[0]] });
    expect(selected).toMatchObject({ eventCount: 1, warnings: [] });
    expect((selected as { ics: string }).ics).toContain("SUMMARY:物理实验: 实验报告");
    expect((selected as { ics: string }).ics).not.toContain("阅读材料");
    const mixed = await call(execute, "calendar.export", { itemIds: ids });
    expect(mixed).toMatchObject({ eventCount: 1, warnings: [expect.stringContaining(ids[1]!)] });
    await expect(call(execute, "calendar.export", { itemIds: ["item-from-another-account"] })).rejects.toThrow(/PERMISSION_DENIED/);
  });

  it("rejects unknown subscription scopes and allows a notification subscription for a known scope", async () => {
    const { execute, database } = businessFor();
    const rule = (scope: string, channel: "inbox" | "notification" | "jsonl" = "jsonl") => ({
      id: "rule-1", scopes: [scope], kinds: [], channel, enabled: true, quiet: false
    });
    await expect(call(execute, "subscriptions.set", { consumerId: "observer", rule: rule("course:other") }))
      .rejects.toThrow(/PERMISSION_DENIED/);
    await expect(call(execute, "subscriptions.set", { consumerId: "observer-notification", rule: rule("course:physics", "notification") }))
      .resolves.toEqual({ consumerId: "observer-notification", subscribed: true });
    expect(JSON.stringify(await call(execute, "subscriptions.list"))).not.toContain("PRIVATE_OTHER_TASK_DESCRIPTION");
    const created = loadHubOutbox(database.storage, accountId).consumers[0]!;
    await expect(call(execute, "subscriptions.ack", { consumerId: created.id, cursor: created.cursor, expectedAccountId: "another-account" }))
      .rejects.toThrow("ACCOUNT_CHANGED");
    expect(loadHubOutbox(database.storage, accountId).consumers[0]).toEqual(created);
    await expect(call(execute, "subscriptions.ack", { consumerId: created.id, cursor: created.cursor }))
      .resolves.toEqual({ consumerId: created.id, cursor: created.cursor });
    await expect(call(execute, "subscriptions.revoke", { consumerId: created.id }))
      .resolves.toEqual({ consumerId: created.id, revoked: true });
    expect(loadHubOutbox(database.storage, accountId).consumers[0]?.revoked).toBe(true);
  });

  it("returns work and change acknowledgement receipts while read operations retain their distinct projection", async () => {
    const { execute, ids } = businessFor();
    const projection = await call(execute, "tasks.list");
    expect(JSON.stringify(projection)).toContain("PRIVATE_OTHER_TASK_DESCRIPTION");
    const changed = await call(execute, "work.set", { itemId: ids[0], state: "done" });
    expect(changed).toEqual({ itemId: ids[0], state: "done", revision: 1 });
    expect(JSON.stringify(changed)).not.toContain("PRIVATE_OTHER_TASK_DESCRIPTION");
    const pending = await call(execute, "changes.list") as { id: string }[];
    const acknowledgement = await call(execute, "changes.ack", { changeIds: [pending[0]!.id] });
    expect(acknowledgement).toEqual({ acknowledged: true, changeIds: [pending[0]!.id], revision: 1 });
    expect(JSON.stringify(acknowledgement)).not.toContain("PRIVATE_OTHER_TASK_DESCRIPTION");
  });

  it("rolls back the Hub journal, outbox event, and revision together in SQLite", async () => {
    const root = await mkdtemp(join(tmpdir(), "campusos-hub-outbox-rollback-"));
    temporaryDirectories.push(root);
    const database = createDatabaseService({ databasePath: join(root, "campusos.sqlite") });
    try {
      const first = makeJournal();
      database.saveHubJournal(accountId, first, now);
      const outboxBefore = loadHubOutbox(database, accountId);
      const updateAt = "2026-10-14T12:01:00.000Z";
      const updated = applyHubSync(first, {
        accountId, connector: "fixture-learning", scope: "course:physics", coverage: "complete", successful: true,
        attemptedAt: updateAt, observedAt: updateAt, sourceStatus: "ok", removalSemantics: false,
        assignments: [{ ...assignments[0]!, title: "更新后的实验报告" }, assignments[1]!]
      }).state;

      expect(updated.revision).toBeGreaterThan(first.revision);
      expect(() => database.transaction(() => {
        database.saveHubJournal(accountId, updated, updateAt);
        throw new Error("force outer transaction rollback");
      })).toThrow("force outer transaction rollback");

      expect(database.loadHubJournal(accountId)).toEqual(first);
      expect(loadHubOutbox(database, accountId)).toEqual(outboxBefore);
      expect(database.loadHubLocalState(accountId, "outbox-revision")).toBe(first.revision);
    } finally { database.close(); }
  });
});
