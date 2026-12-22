import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CampusHubStateV1 } from "@campusos/shared";

const mocked = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  openExternal: vi.fn(async () => undefined)
}));

vi.mock("electron", () => ({ shell: { openExternal: mocked.openExternal } }));
vi.mock("./trustedIpc", () => ({
  registerTrustedIpcHandler: (channel: string, handler: (...args: unknown[]) => unknown) => mocked.handlers.set(channel, handler)
}));

import { createHubController, registerHubHandlers } from "./hubIpc";
import { createHubState, applyHubSync } from "@campusos/shared";

const now = "2026-10-14T10:00:00.000Z";
const assignments = [{ sourceId: "a", title: "Report", courseName: "Physics", dueAt: null }];
const initialState = (sourceUrl?: string): CampusHubStateV1 => {
  const state = applyHubSync(createHubState("account-a"), {
  accountId: "account-a", connector: "zju-learning", scope: "course:physics", coverage: "complete", successful: true,
  attemptedAt: now, observedAt: now, sourceStatus: "ok", removalSemantics: false,
  assignments
  }).state;
  if (sourceUrl) state.items[0]!.assignment.sourceUrl = sourceUrl;
  return state;
};

const databaseFor = (state: CampusHubStateV1) => {
  const journals = new Map<string, CampusHubStateV1>([[state.accountId, state]]);
  return {
    journals,
    loadHubJournal: (accountId: string) => journals.get(accountId) ?? null,
    saveHubJournal: (accountId: string, value: unknown, savedAt: string) => { void savedAt; journals.set(accountId, value as CampusHubStateV1); },
    transaction: <T>(operation: () => T): T => operation()
  };
};

describe("hub IPC controller", () => {
  it("archives a selected group atomically for the expected account and can restore it without changing source evidence", async () => {
    const state = applyHubSync(initialState(), {
      accountId: "account-a", connector: "zju-learning", scope: "course:physics", coverage: "unknown", successful: true,
      attemptedAt: now, observedAt: now, sourceStatus: "ok", assignments: [...assignments, { ...assignments[0]!, sourceId: "b" }]
    }).state;
    const database = databaseFor(state);
    const controller = createHubController({ database: () => database, accountId: async () => "account-a", onChanged: async () => undefined, now: () => now });
    const itemIds = state.items.map(item => item.id);
    const action = { kind: "work-batch", itemIds, state: "archived", expectedAccountId: "account-a" };
    await expect(controller.mutate({ ...action, itemIds: [...itemIds, "missing"] })).rejects.toThrow(/Unknown Hub item/);
    expect(database.journals.get("account-a")).toEqual(state);
    await expect(controller.mutate({ ...action, expectedAccountId: "account-b" })).rejects.toThrow(/ACCOUNT_CHANGED/);
    expect(database.journals.get("account-a")).toEqual(state);
    const archived = await controller.mutate(action);
    expect(archived.items.every(item => item.workState === "archived" && !item.shouldRemind)).toBe(true);
    const restored = await controller.mutate({ ...action, state: "not_started" });
    expect(restored.items.every(item => item.workState === "not_started" && item.shouldRemind)).toBe(true);
    expect(restored.items.map(item => item.submissionEvidence)).toEqual(state.items.map(item => item.submissionEvidence));
    expect(restored.items.map(item => item.sourceObservation)).toEqual(state.items.map(item => item.sourceObservation));
  });
  it("rejects stale archive and restore selections after a new link without partially updating the group", async () => {
    const state = applyHubSync(initialState(), {
      accountId: "account-a", connector: "zju-learning", scope: "course:physics", coverage: "unknown", successful: true,
      attemptedAt: now, observedAt: now, sourceStatus: "ok",
      assignments: [...assignments, { ...assignments[0]!, sourceId: "b" }, { ...assignments[0]!, sourceId: "c" }]
    }).state;
    const database = databaseFor(state);
    const controller = createHubController({ database: () => database, accountId: async () => "account-a", onChanged: async () => undefined, now: () => now });
    const [a, b, c] = state.items.map(item => item.id) as [string, string, string];
    const oldArchive = { kind: "work-batch", itemIds: [a], state: "archived", expectedAccountId: "account-a" };
    await controller.mutate({ kind: "link", leftId: a, rightId: b });
    const linked = database.journals.get("account-a");
    await expect(controller.mutate(oldArchive)).rejects.toThrow(/STALE_SELECTION/);
    expect(database.journals.get("account-a")).toEqual(linked);
    expect(linked?.items.every(item => item.workState === "not_started")).toBe(true);

    await controller.mutate({ ...oldArchive, itemIds: [a, b] });
    await controller.mutate({ kind: "link", leftId: b, rightId: c });
    const newlyLinked = database.journals.get("account-a");
    await expect(controller.mutate({ ...oldArchive, itemIds: [a, b], state: "not_started" })).rejects.toThrow(/STALE_SELECTION/);
    expect(database.journals.get("account-a")).toEqual(newlyLinked);
    expect(newlyLinked?.items.map(item => item.workState)).toEqual(["archived", "archived", "not_started"]);
    const restored = await controller.mutate({ ...oldArchive, itemIds: [a, b, c], state: "not_started" });
    expect(restored.items[0]?.linkedItems.every(item => item.workState === "not_started")).toBe(true);
    expect(restored.items[0]?.shouldRemind).toBe(true);
  });
  beforeEach(() => { mocked.handlers.clear(); mocked.openExternal.mockReset(); mocked.openExternal.mockResolvedValue(undefined); });

  it("denies unauthenticated and extra-scope mutations", async () => {
    const database = databaseFor(initialState());
    const anonymous = createHubController({ database: () => database, accountId: async () => null, onChanged: async () => undefined, now: () => now });
    await expect(anonymous.mutate({ kind: "work", itemId: "anything", state: "done" })).rejects.toThrow(/PERMISSION_DENIED/);
    const controller = createHubController({ database: () => database, accountId: async () => "account-a", onChanged: async () => undefined, now: () => now });
    await expect(controller.mutate({ kind: "work", itemId: "hub-extra-scope", state: "done" })).rejects.toThrow(/Unknown Hub item/);
    await expect(controller.mutate({ kind: "work", itemId: database.journals.get("account-a")!.items[0]!.id, state: "done", admin: true })).rejects.toThrow();
  });

  it("keeps local done and a user submission claim separate", async () => {
    const database = databaseFor(initialState());
    const controller = createHubController({ database: () => database, accountId: async () => "account-a", onChanged: async () => undefined, now: () => now });
    const itemId = database.journals.get("account-a")!.items[0]!.id;
    const done = await controller.mutate({ kind: "work", itemId, state: "done" });
    expect(done.items[0]).toMatchObject({ workState: "done", sourceObservation: { submissionStatus: "unknown" }, submissionEvidence: null, shouldRemind: true });
    const claimed = await controller.mutate({ kind: "claim", itemId, status: "submitted" });
    expect(claimed.items[0]?.userSubmissionClaim).toMatchObject({ kind: "user_claimed", status: "submitted", observedAt: now });
    expect(claimed.items[0]?.submissionEvidence).toBeNull();
    expect(claimed.items[0]?.sourceObservation.submissionStatus).toBe("unknown");
    expect(claimed.items[0]?.shouldRemind).toBe(true);
  });

  it("allows opening only explicitly allowlisted HTTPS source URLs", async () => {
    const validDb = databaseFor(initialState("https://courses.zju.edu.cn/course/1/assignment/2"));
    const valid = createHubController({ database: () => validDb, accountId: async () => "account-a", onChanged: async () => undefined, openExternal: mocked.openExternal, now: () => now });
    const itemId = validDb.journals.get("account-a")!.items[0]!.id;
    await expect(valid.openSource(itemId)).resolves.toEqual({ destination: "item" });
    expect(mocked.openExternal).toHaveBeenCalledWith("https://courses.zju.edu.cn/course/1/assignment/2");

    for (const badUrl of ["https://courses.zju.edu.cn.evil.test/a", "https://user@courses.zju.edu.cn/a", "https://courses.zju.edu.cn:444/a"]) {
      const db = databaseFor(initialState(badUrl));
      const controller = createHubController({ database: () => db, accountId: async () => "account-a", onChanged: async () => undefined, openExternal: mocked.openExternal, now: () => now });
      await expect(controller.openSource(db.journals.get("account-a")!.items[0]!.id)).rejects.toThrow(/PERMISSION_DENIED/);
    }

    const noSourceDb = databaseFor(initialState());
    const noSource = createHubController({ database: () => noSourceDb, accountId: async () => "account-a", onChanged: async () => undefined, openExternal: mocked.openExternal, now: () => now });
    await expect(noSource.openSource(noSourceDb.journals.get("account-a")!.items[0]!.id)).resolves.toEqual({ destination: "homepage" });
    expect(mocked.openExternal).toHaveBeenLastCalledWith("https://courses.zju.edu.cn/");
  });

  it("rejects registered calls from an unauthenticated account and blocks an old response after account switch", async () => {
    let accountId: string | null = null;
    registerHubHandlers({ database: () => databaseFor(initialState()), accountId: async () => accountId, onChanged: async () => undefined, now: () => now });
    const load = mocked.handlers.get("campusos:hub:load")!;
    await expect(load()).resolves.toBeNull();
    const mutate = mocked.handlers.get("campusos:hub:mutate")!;
    await expect(mutate({ kind: "claim", itemId: "id", status: "submitted" })).rejects.toThrow(/PERMISSION_DENIED/);

    accountId = "account-a";
    const state = initialState();
    const database = databaseFor(state);
    let changed!: () => void;
    const onChanged = vi.fn(() => new Promise<void>(resolve => { changed = resolve; }));
    const controller = createHubController({ database: () => database, accountId: async () => accountId, onChanged, now: () => now });
    const response = controller.mutate({ kind: "work", itemId: state.items[0]!.id, state: "done" });
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    accountId = "account-b";
    changed();
    await expect(response).rejects.toThrow(/账号已改变/);
  });
  it("receives a trusted handler payload directly, without a second event argument", async () => {
    const state = initialState();
    const database = databaseFor(state);
    registerHubHandlers({ database: () => database, accountId: async () => "account-a", onChanged: async () => undefined, now: () => now });
    const mutate = mocked.handlers.get("campusos:hub:mutate")!;
    const projection = await mutate({ kind: "work", itemId: state.items[0].id, state: "done" });
    expect(projection).toMatchObject({ items: [{ workState: "done", shouldRemind: true }] });
    await expect(mocked.handlers.get("campusos:hub:open-source")!(state.items[0].id)).resolves.toEqual({ destination: "homepage" });
  });
});
