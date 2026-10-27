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
