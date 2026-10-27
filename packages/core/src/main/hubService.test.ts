import { describe, expect, it } from "vitest";
import type { CapabilityRecord, LearningAssignmentsData } from "@campusos/shared";
import { loadHubState, mutateHubState, syncHubAssignments, type HubStorage } from "./hubService";

const account = "account-a";
const connector = "zju-learning";
const observedAt = "2026-10-10T10:00:00.000Z";
const attemptedAt = "2026-10-14T10:00:00.000Z";

const record = (patch: Partial<CapabilityRecord<LearningAssignmentsData>> = {}): CapabilityRecord<LearningAssignmentsData> => ({
  capability: "learning.assignments@1",
  accountId: account,
  providerId: connector,
  state: "live",
  updatedAt: observedAt,
  data: {
    sync: { scope: "course:physics", scopeDescription: "Physics", observedAt, coverage: "complete", gapDetected: false, removalSemantics: true },
    assignments: [{ sourceId: "assignment-1", title: "Report", courseName: "Physics", dueAt: null, observedAt }]
  },
  ...patch
});

const storage = (): HubStorage & { journals: Map<string, unknown> } => {
  const journals = new Map<string, unknown>();
  return {
    journals,
    loadHubJournal: (accountId) => journals.get(accountId) ?? null,
    saveHubJournal: (accountId, state) => { journals.set(accountId, state); },
    transaction: (operation) => operation()
  } as HubStorage & { journals: Map<string, unknown> };
};

describe("hub service", () => {
  it("rejects a capability published for another account or provider", () => {
    const database = storage();
    expect(() => syncHubAssignments(database, account, connector, record({ accountId: "account-b" }), attemptedAt)).toThrow(/scope mismatch/);
    expect(() => syncHubAssignments(database, account, connector, record({ providerId: "another-provider" }), attemptedAt)).toThrow(/scope mismatch/);
    expect(database.journals.size).toBe(0);
  });

  it("keeps repeated identical syncs idempotent", () => {
    const database = storage();
    const first = syncHubAssignments(database, account, connector, record(), attemptedAt);
    const second = syncHubAssignments(database, account, connector, record(), attemptedAt);
    expect(second.items).toEqual(first.items);
    expect(second.pendingChanges).toEqual(first.pendingChanges);
    expect(loadHubState(database, account).revision).toBe(1);
  });

  it("seeds newly discovered local completion without submission evidence and preserves an explicit reset", () => {
    const database = storage();
    const completed = syncHubAssignments(database, account, connector, record(), attemptedAt, { "assignment-1": true });
    expect(completed.items[0]).toMatchObject({ workState: "done", sourceObservation: { submissionStatus: "unknown" }, submissionEvidence: null });

    const itemId = completed.items[0]!.id;
    const reset = mutateHubState(loadHubState(database, account), { kind: "work", itemId, state: "not_started" }, attemptedAt);
    database.saveHubJournal(account, reset, attemptedAt);
    const repeated = syncHubAssignments(database, account, connector, record(), "2026-10-15T10:00:00.000Z", { "assignment-1": true });
    expect(repeated.items[0]?.workState).toBe("not_started");
    expect(repeated.items[0]?.submissionEvidence).toBeNull();
  });

  it("retains cached and partial missing items without freshening source timestamps", () => {
    const database = storage();
    syncHubAssignments(database, account, connector, record(), attemptedAt);
    const before = loadHubState(database, account).items[0]!;

    const cached = record({
      state: "cache",
      updatedAt: attemptedAt,
      data: { ...record().data!, assignments: [{ sourceId: "assignment-1", title: "Stale report", courseName: "Physics", dueAt: null }] }
    });
    syncHubAssignments(database, account, connector, cached, "2026-10-15T10:00:00.000Z");
    let item = loadHubState(database, account).items[0]!;
    expect(item.assignment.title).toBe("Report");
    expect(item.sourceObservation.observedAt).toBe(before.sourceObservation.observedAt);
    expect(loadHubState(database, account).sources[0]?.lastSuccessAt).toBe(observedAt);

    const partial = record({
      data: { ...record().data!, sync: { ...record().data!.sync!, coverage: "partial", gapDetected: true }, assignments: [] }
    });
    syncHubAssignments(database, account, connector, partial, "2026-10-16T10:00:00.000Z");
    item = loadHubState(database, account).items[0]!;
    expect(item.removedAt).toBeUndefined();
    expect(item.sourceObservation.observedAt).toBe(before.sourceObservation.observedAt);
    expect(loadHubState(database, account).sources[0]).toMatchObject({ coverage: "partial", gapDetected: true });
  });
});

