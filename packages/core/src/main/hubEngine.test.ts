import { describe, expect, it } from "vitest";
import {
  applyHubSync,
  acknowledgeHubChanges,
  createHubState,
  linkHubItems,
  parseHubState,
  postponeHubItem,
  projectHub,
  recordUserSubmissionClaim,
  setHubWorkState,
  unlinkHubItems
} from "@campusos/shared";
import type { HubSyncInput, LearningAssignmentRecord } from "@campusos/shared";
type TestAssignment = LearningAssignmentRecord & { observedAt?: string; submissionRawStatus?: string; submissionObservedAt?: string };

const now = "2026-10-14T01:00:00.000Z";
const assignment = (sourceId: string, patch: Partial<TestAssignment> = {}) => ({
  sourceId, title: "Lab report", courseName: "Physics", dueAt: null, ...patch
});
const sync = (patch: Partial<HubSyncInput> = {}): HubSyncInput => ({
  accountId: "account-a", connector: "zju-learning", scope: "course:physics",
  coverage: "complete", successful: true, observedAt: now, attemptedAt: now,
  sourceStatus: "ok", removalSemantics: true, assignments: [assignment("a")], ...patch
});
const first = () => applyHubSync(createHubState("account-a"), sync()).state;

describe("Campus Hub pure engine", () => {
  it("rejects account mismatch", () => {
    expect(() => applyHubSync(createHubState("account-a"), sync({ accountId: "account-b" }))).toThrow(/account mismatch/);
    expect(() => applyHubSync(createHubState("account-a"), sync({ sourceStatus: "failed" }))).toThrow(/successful sync/);
  });

  it("records failed/cached source health even with no items and no freshness upgrade", () => {
    const empty = createHubState("account-a");
    const failed = applyHubSync(empty, sync({ successful: false, sourceStatus: "failed", coverage: "unknown", assignments: [] })).state;
    expect(projectHub(failed, "unknown", now).sources[0]).toMatchObject({ status: "failed", lastSuccessAt: null, coverage: "unknown" });
    const observed = applyHubSync(empty, sync({ assignments: [assignment("a", { observedAt: "2026-10-10T00:00:00.000Z" })] })).state;
    const cached = applyHubSync(observed, sync({ fromCache: true, sourceStatus: "cached", assignments: [assignment("a", { observedAt: "2026-10-10T00:00:00.000Z" })] })).state;
    expect(cached.items[0]?.sourceObservation.observedAt).toBe("2026-10-10T00:00:00.000Z");
    expect(cached.sources[0]?.lastSuccessAt).toBe(now);
    expect(cached.sources[0]?.status).toBe("cached");
    const unknownCache = applyHubSync(empty, sync({ fromCache: true, sourceStatus: "cached", assignments: [assignment("cached-only")] })).state;
    expect(unknownCache.items[0]).toMatchObject({ sourceObservation: { observedAt: null }, submissionEvidence: null });
  });

  it("does not let older cached records replace newer assignment or submission evidence", () => {
    const newerAt = "2026-10-16T00:00:00.000Z";
    const newer = applyHubSync(first(), sync({ observedAt: newerAt, attemptedAt: newerAt, assignments: [assignment("a", {
      title: "Current title", dueAt: "2026-10-20T00:00:00Z", observedAt: newerAt,
      submissionStatus: "submitted", submissionObservedAt: newerAt
    })] })).state;
    const priorItem = newer.items[0]!;
    const staleCache = applyHubSync(newer, sync({
      fromCache: true, sourceStatus: "cached", observedAt: "2026-10-15T00:00:00.000Z", attemptedAt: "2026-10-17T00:00:00.000Z",
      assignments: [assignment("a", { title: "Old title", dueAt: "2026-10-18T00:00:00Z", observedAt: "2026-10-15T00:00:00.000Z", submissionStatus: "pending", submissionObservedAt: "2026-10-15T00:00:00.000Z" })]
    })).state;
    expect(staleCache.items[0]?.assignment).toEqual(priorItem.assignment);
    expect(staleCache.items[0]?.submissionEvidence).toEqual(priorItem.submissionEvidence);
    expect(staleCache.items[0]?.sourceObservation).toEqual(priorItem.sourceObservation);
    expect(staleCache.sources[0]?.lastSuccessAt).toBe(newerAt);
  });

  it("keeps last successful observation monotonic when sync results arrive out of order", () => {
    const state = first();
    const outOfOrder = applyHubSync(state, sync({
      observedAt: "2026-10-12T00:00:00.000Z", attemptedAt: "2026-10-15T00:00:00.000Z"
    })).state;
    expect(outOfOrder.sources[0]?.lastSuccessAt).toBe(now);
  });

  it("retains missing items for partial/unknown coverage and defaults complete removal semantics off", () => {
    const state = first();
    for (const coverage of ["partial", "unknown"] as const) {
      const result = applyHubSync(state, sync({ coverage, assignments: [] }));
      expect(result.state.items[0]?.removedAt).toBeUndefined();
    }
    const result = applyHubSync(state, sync({ assignments: [], removalSemantics: false }));
    expect(result.state.items[0]?.removedAt).toBeUndefined();
  });

  it("removes only on successful explicit complete gap-free query and repeat sync is idempotent", () => {
    const state = first();
    const removed = applyHubSync(state, sync({ assignments: [] }));
    expect(removed.state.items[0]?.removedAt).toBe(now);
    expect(removed.changes).toEqual([{ itemId: state.items[0]!.id, kind: "removed", before: "Lab report", after: null }]);
    const repeated = applyHubSync(removed.state, sync({ assignments: [] }));
    expect(repeated.changes).toEqual([]);
    expect(repeated.state.items[0]?.removedAt).toBe(now);
    const gap = applyHubSync(state, sync({ assignments: [], gapDetected: true }));
    expect(gap.state.items[0]?.removedAt).toBeUndefined();
  });

  it("reports assignment changes while identical syncs produce no changes", () => {
    const state = first();
    expect(applyHubSync(state, sync()).changes).toEqual([]);
    const changed = applyHubSync(state, sync({ assignments: [assignment("a", { title: "Updated", dueAt: "2026-10-20T00:00:00Z", submissionStatus: "pending", submissionObservedAt: now })] }));
    expect(changed.changes.map((change) => change.kind)).toEqual(["title_changed", "due_changed", "submission_changed"]);
    expect(changed.state.revision).toBe(2);
    expect(changed.state.changeJournal.map((change) => [change.kind, change.before, change.after])).toEqual([
      ["added", undefined, "Lab report"],
      ["title_changed", "Lab report", "Updated"],
      ["due_changed", null, "2026-10-20T00:00:00Z"],
      ["submission_changed", null, "pending"]
    ]);
    expect(projectHub(changed.state, "complete", now).pendingChanges).toHaveLength(4);
    const acknowledged = acknowledgeHubChanges(changed.state, changed.state.changeJournal.map((change) => change.id), now);
    expect(projectHub(acknowledged, "complete", now).pendingChanges).toEqual([]);
    expect(acknowledged.items).toEqual(changed.state.items);
  });

  it("keeps local work completion separate from current source submission evidence", () => {
    const state = first();
    const id = state.items[0]!.id;
    const done = setHubWorkState(state, id, "done");
    expect(projectHub(done, "complete", now).items[0]?.shouldRemind).toBe(true);
    const submitted = applyHubSync(done, sync({ assignments: [assignment("a", { submissionStatus: "submitted", submissionObservedAt: now })] })).state;
    expect(projectHub(submitted, "complete", now).items[0]?.shouldRemind).toBe(false);
    const returned = applyHubSync(submitted, sync({ assignments: [assignment("a", { submissionRawStatus: "returned", submissionObservedAt: now })] })).state;
    expect(projectHub(returned, "complete", now).items[0]?.shouldRemind).toBe(true);
    const claimed = recordUserSubmissionClaim(state, id, "submitted", now);
    expect(projectHub(claimed, "complete", now).items[0]?.shouldRemind).toBe(true);
    const claimAfterSourceSubmit = recordUserSubmissionClaim(submitted, id, "not_submitted", now);
    expect(claimAfterSourceSubmit.items[0]?.submissionEvidence).toEqual(submitted.items[0]?.submissionEvidence);
    expect(claimAfterSourceSubmit.items[0]?.userSubmissionClaim?.status).toBe("not_submitted");
    expect(projectHub(claimAfterSourceSubmit, "complete", now).items[0]?.shouldRemind).toBe(false);
  });

  it("preserves unknown due dates and postpones reminders without changing the deadline", () => {
    const state = first();
    const id = state.items[0]!.id;
    const postponed = postponeHubItem(state, id, "2026-10-15T00:00:00Z");
    expect(projectHub(postponed, "complete", now).items[0]).toMatchObject({ shouldRemind: false, assignment: { dueAt: null } });
    expect(projectHub(postponed, "complete", "2026-10-16T00:00:00Z").items[0]?.shouldRemind).toBe(true);
  });

  it("keeps assignment requirements and attachments as plain source text", () => {
    const state = applyHubSync(createHubState("account-a"), sync({ assignments: [assignment("a", { activityType: "quiz", startAt: "2026-10-14T00:00:00Z", upstreamUpdatedAt: "2026-10-13T00:00:00Z", description: "<p>提交&nbsp;报告</p>", attachments: ["guide.pdf"] })] })).state;
    expect(state.items[0]?.assignment).toMatchObject({ activityType: "quiz", startAt: "2026-10-14T00:00:00Z", upstreamUpdatedAt: "2026-10-13T00:00:00Z", description: "提交 报告", attachments: ["guide.pdf"] });
    const refreshed = applyHubSync(state, sync({ assignments: [assignment("a")] })).state;
    expect(refreshed.items[0]?.assignment).toMatchObject({ activityType: "quiz", startAt: "2026-10-14T00:00:00Z", upstreamUpdatedAt: "2026-10-13T00:00:00Z", description: "提交 报告", attachments: ["guide.pdf"] });
  });

  it("links only explicit item pairs and unlinks reversibly without dropping evidence", () => {
    const withTwo = applyHubSync(first(), sync({ connector: "pta", scope: "course:physics", assignments: [assignment("b", { title: "same-looking assignment", submissionStatus: "submitted", submissionObservedAt: now })] })).state;
    const [left, right] = withTwo.items;
    const linked = linkHubItems(withTwo, left!.id, right!.id, now);
    expect(linked.links).toHaveLength(1);
    expect(projectHub(linked, "complete", now).items).toHaveLength(1);
    expect(projectHub(linked, "complete", now).items[0]?.linkedItemIds).toEqual([left!.id, right!.id].sort());
    expect(projectHub(linked, "complete", now).items[0]?.shouldRemind).toBe(true);
    const unlinked = unlinkHubItems(linked, right!.id, left!.id);
    expect(unlinked.links).toHaveLength(0);
    expect(unlinked.items).toEqual(withTwo.items);
    expect(projectHub(unlinked, "complete", now).items).toHaveLength(2);
    expect(unlinkHubItems(withTwo, "missing", "also-missing").items).toEqual(withTwo.items);
  });

  it("keeps a linked reminder until every active source has current submitted evidence", () => {
    const zju = applyHubSync(first(), sync({ assignments: [assignment("a", { dueAt: "2026-10-20T00:00:00Z", submissionStatus: "submitted", submissionObservedAt: now, observedAt: now })] })).state;
    const both = applyHubSync(zju, sync({ connector: "pta", scope: "course:physics", assignments: [assignment("b", { dueAt: "2026-10-18T00:00:00Z", submissionStatus: "pending", submissionObservedAt: now, observedAt: now })] })).state;
    const zjuItem = both.items.find((item) => item.source.connector === "zju-learning")!;
    const ptaItem = both.items.find((item) => item.source.connector === "pta")!;
    const linked = linkHubItems(both, zjuItem.id, ptaItem.id, now);
    const projected = projectHub(linked, "partial", now).items[0]!;
    expect(projected.shouldRemind).toBe(true);
    expect(projected.submissionConflict).toBe(true);
    expect(projected.linkedItems).toHaveLength(2);
    expect(projected.assignment.dueAt).toBe("2026-10-18T00:00:00Z");

    const submittedBoth = applyHubSync(linked, sync({ connector: "pta", scope: "course:physics", assignments: [assignment("b", { dueAt: "2026-10-18T00:00:00Z", submissionStatus: "submitted", submissionObservedAt: now, observedAt: now })] })).state;
    expect(projectHub(submittedBoth, "complete", now).items[0]?.shouldRemind).toBe(false);
  });

  it("validates deterministic source ids on persisted state", () => {
    expect(parseHubState(first())).toEqual(first());
    const corrupted = first();
    corrupted.items[0]!.id = "user-editable-task-id";
    expect(() => parseHubState(corrupted)).toThrow(/source identity/);
    const invalid = first();
    invalid.sources[0]!.status = "unsupported" as never;
    expect(() => parseHubState(invalid)).toThrow(/source state/);
    const invalidEvidence = first();
    const legacyItem = invalidEvidence.items[0] as unknown as { submissionEvidence: { kind: "user_claimed"; status: "submitted"; rawStatus: null; observedAt: string } | null };
    legacyItem.submissionEvidence = { kind: "user_claimed", status: "submitted", rawStatus: null, observedAt: now };
    expect(() => parseHubState(invalidEvidence)).toThrow(/source submission evidence kind/);
  });
});
