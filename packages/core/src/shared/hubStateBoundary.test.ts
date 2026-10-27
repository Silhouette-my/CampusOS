import { describe, expect, it } from "vitest";
import { applyHubSync, createHubState, parseHubState } from "../../../shared/src/hubEngine";

const timestamp = "2026-10-23T08:00:00Z";
const initialState = () => applyHubSync(createHubState("fixture"), {
  accountId: "fixture", connector: "fixture", scope: "course", coverage: "partial",
  successful: true, sourceStatus: "ok", attemptedAt: timestamp, observedAt: timestamp,
  assignments: [{ sourceId: "a", title: "Task", courseName: "Course", dueAt: timestamp, observedAt: timestamp }]
}).state;

describe("persisted Hub timestamps", () => {
  it.each(["dueAt", "observedAt", "attemptedAt"])("rejects a numeric %s instead of coercing it to a year", field => {
    const state = initialState();
    const target = field === "dueAt" ? state.items[0]!.assignment
      : field === "observedAt" ? state.items[0]!.sourceObservation : state.sources[0]!;
    Object.assign(target, { [field]: 2026 });
    expect(() => parseHubState(state)).toThrow(/valid timestamp/);
  });

  it("retains valid persisted timestamp strings", () => {
    const state = initialState();
    expect(parseHubState(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });
});
