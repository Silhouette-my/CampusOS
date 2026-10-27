import { describe, expect, it } from "vitest";
import type { LocalStateStorage } from "./hubInboxService";
import { loadHubOutbox, saveHubOutbox } from "./hubEventStore";
import { createHubOutbox, type HubOutbox } from "../../../shared/src/hubSubscriptions";
import { applyHubSync, createHubState } from "@campusos/shared";
import { recordHubEvents } from "./hubEventStore";

describe("Hub outbox persistence", () => {
  it("projects item scope and any matching source gap while detecting connector-specific health changes", () => {
    const values = new Map<string, unknown>();
    const storage: LocalStateStorage = {
      loadHubLocalState: (_account, key) => values.get(key) ?? null,
      saveHubLocalState: (_account, key, value) => { values.set(key, value); },
      transaction: operation => operation()
    };
    const now = "2026-10-14T10:00:00.000Z";
    const { state } = applyHubSync(createHubState("account-a"), {
      accountId: "account-a", connector: "learning", scope: "course:physics",
      attemptedAt: now, observedAt: now, coverage: "complete", successful: true,
      sourceStatus: "ok", fromCache: false, gapDetected: false,
      removalSemantics: true, warnings: [],
      assignments: [{ sourceId: "assignment", title: "Report", courseName: "Physics", dueAt: null, observedAt: now }]
    });
    const source = state.sources[0]!;
    state.sources.push({ ...source, connector: "other", gapDetected: true, status: "failed" });
    values.set("outbox", { ...createHubOutbox(), baselineEstablished: true });
    values.set("outbox-sources", [
      { connector: "learning", scope: source.scope, status: "ok", gap: false },
      { connector: "other", scope: source.scope, status: "ok", gap: false }
    ]);
    recordHubEvents(storage, "account-a", state, now);
    const outbox = loadHubOutbox(storage, "account-a");
    expect(outbox.events).toEqual([
      expect.objectContaining({ kind: "added", entityId: state.items[0]!.id, scope: source.scope, gap: true }),
      expect.objectContaining({ kind: "source.degraded", entityId: "other", scope: source.scope, gap: true })
    ]);
    recordHubEvents(storage, "account-a", state, now);
    expect(loadHubOutbox(storage, "account-a").events).toEqual(outbox.events);
  });

  it("round-trips resume boundaries and accepts pre-boundary persisted consumers", () => {
    const values = new Map<string, unknown>();
    const storage: LocalStateStorage = {
      loadHubLocalState: (_account, key) => values.get(key) ?? null,
      saveHubLocalState: (_account, key, value) => { values.set(key, value); },
      transaction: operation => operation()
    };
    const accountId = "account-a";
    const state: HubOutbox = {
      ...createHubOutbox(), baselineEstablished: true,
      consumers: [{ id: "notify", cursor: 3, rule: { id: "rule", scopes: ["course"], kinds: [], channel: "notification", enabled: true, quiet: false }, revoked: false, resumeThrough: 7 }]
    };
    saveHubOutbox(storage, accountId, state, "2026-10-14T10:00:00.000Z");
    expect(loadHubOutbox(storage, accountId).consumers[0]?.resumeThrough).toBe(7);

    const oldState = { ...state, consumers: state.consumers.map(({ id, cursor, rule, revoked }) => ({ id, cursor, rule, revoked })) };
    saveHubOutbox(storage, accountId, oldState, "2026-10-14T10:00:01.000Z");
    expect(loadHubOutbox(storage, accountId).consumers[0]?.resumeThrough).toBeUndefined();
  });
});
