import { describe, expect, it } from "vitest";
import { appendHubEvents, createHubOutbox, type HubEvent } from "../../../shared/src/hubSubscriptions";
import { applyZdbkObservation, createZdbkSnapshotState } from "../../../shared/src/siteSnapshotEngine";

const before = "2026-10-22T00:00:00Z";
const after = "2026-10-23T00:00:00Z";

describe("snapshot indexes preserve order and identity", () => {
  it("updates existing applications in place and appends new rows in observation order", () => {
    const state = {
      ...createZdbkSnapshotState(),
      applications: ["a", "b", "unseen"].map(applicationId => ({
        applicationId, title: applicationId, rawStatus: "已提交", status: "submitted" as const, observedAt: before
      }))
    };
    const original = structuredClone(state);
    const applications = ["b", "d", "a", "c"].map(applicationId => ({
      applicationId, title: applicationId, rawStatus: "审批通过", status: "approved" as const
    }));
    const result = applyZdbkObservation(state, { outcome: "success", attemptedAt: after, observedAt: after, applications });
    expect(result.state.applications.map(row => row.applicationId)).toEqual(["a", "b", "unseen", "d", "c"]);
    expect(result.changes.map(change => change.applicationId)).toEqual(["a", "b"]);
    expect(result.state.applications[2]).toBe(state.applications[2]);
    expect(result.state.revision).toBe(1);
    expect(state).toEqual(original);
  });

  it("keeps the first occurrence and assigns cursors before capacity trimming", () => {
    const event = (id: string): Omit<HubEvent, "cursor"> => ({
      id, entityId: id, revision: 1, kind: "changed", scope: "fixture", observedAt: after, gap: false
    });
    const baseline = appendHubEvents(createHubOutbox(), []);
    const state = appendHubEvents(baseline, [event("a"), event("b")]);
    const original = structuredClone(state);
    const result = appendHubEvents(state, [event("b"), event("c"), { ...event("c"), revision: 2 }, event("a"), event("d")], 3);
    expect(result.events.map(({ id, cursor, revision }) => ({ id, cursor, revision }))).toEqual([
      { id: "b", cursor: 2, revision: 1 }, { id: "c", cursor: 3, revision: 1 }, { id: "d", cursor: 4, revision: 1 }
    ]);
    expect(result.nextCursor).toBe(5);
    expect(state).toEqual(original);
  });
});
