import { describe, expect, it } from "vitest";
import { applyHubSync, createHubState, parseHubState, projectHub } from "@campusos/shared";
import type { CampusWorkspaceSnapshot, HubSyncInput, LearningAssignmentRecord } from "@campusos/shared";
import { projectHubWorkspace } from "./hubWorkspace";

const generatedAt = "2026-08-05T08:00:00.000Z";
const observedAt = "2026-08-04T08:00:00.000Z";
const dueAt = "2026-08-10T12:00:00.000Z";
const assignment = (patch: Partial<LearningAssignmentRecord> = {}): LearningAssignmentRecord => ({
  sourceId: "assignment-1", title: "课程报告", courseName: "软件工程", dueAt, ...patch
});
const sync = (patch: Partial<HubSyncInput> = {}): HubSyncInput => ({
  accountId: "account-a", connector: "org.campusos.zju-learning", scope: "course:software", coverage: "complete",
  successful: true, attemptedAt: generatedAt, observedAt, sourceStatus: "ok", removalSemantics: true,
  assignments: [assignment({ observedAt })], ...patch
});
const stateWithAssignment = () => applyHubSync(createHubState("account-a"), sync()).state;

const workspace = (): CampusWorkspaceSnapshot => ({
  generatedAt, term: { label: "2026-2027 秋冬", phase: "upcoming", currentWeek: null, progressPercent: 0 },
  sourceStates: [], courses: [], todayCourses: [], deadlines: [], calendarEvents: [], materials: [], downloads: [], reminders: [],
  summary: { readySources: 0, totalSources: 0, downloadsInFlight: 0, materialsReady: 0, remindersQueued: 0, deadlinesDueSoon: 0 }
});

const project = (state: ReturnType<typeof stateWithAssignment>, base = workspace()): CampusWorkspaceSnapshot => {
  const projected = projectHubWorkspace(base, state, [15]);
  projected.hub = projectHub(state, state.sources.some(source => source.coverage === "partial") ? "partial" : "complete", generatedAt);
  return projected;
};

describe("Hub workspace projection", () => {
  it("round-trips source term identity through the Hub journal, calendar, and deadline", () => {
    const metadata = { courseId: "course-1", academicYearId: "12", semesterId: "34", semesterName: "2026-2027 秋冬学期" };
    const state = applyHubSync(createHubState("account-a"), sync({ assignments: [assignment(metadata)] })).state;
    const persisted = parseHubState(JSON.parse(JSON.stringify(state)));
    expect(persisted.items[0]?.assignment).toMatchObject(metadata);
    const projected = project(persisted);
    expect(projected.calendarEvents?.[0]).toMatchObject(metadata);
    expect(projected.deadlines[0]).toMatchObject(metadata);
    // A later source result without term fields must not discard the known identity.
    const next = applyHubSync(persisted, sync({ assignments: [assignment()] })).state;
    expect(next.items[0]?.assignment).toMatchObject(metadata);
  });

  it("retains the original deadline across a source gap and leaves missing submission status unknown", () => {
    const original = stateWithAssignment();
    const gapped = applyHubSync(original, sync({ coverage: "partial", gapDetected: true, assignments: [] })).state;
    const projected = project(gapped);
    expect(projected.deadlines).toHaveLength(1);
    expect(projected.deadlines[0]?.dueAt).toBe(dueAt);
    expect(projected.calendarEvents?.[0]?.submissionStatus).toBe("unknown");
    expect(projected.hub?.items[0]).toMatchObject({
      sourceObservation: { submissionStatus: "unknown", observedAt },
      shouldRemind: true
    });
  });

  it("replaces the canonical deadline when the source moves its due date", () => {
    const originalState = stateWithAssignment();
    const originalProjection = project(originalState);
    const shiftedDueAt = "2026-08-12T12:00:00.000Z";
    const shiftedState = applyHubSync(originalState, sync({
      observedAt: "2026-08-05T09:00:00.000Z",
      assignments: [assignment({ dueAt: shiftedDueAt, observedAt: "2026-08-05T09:00:00.000Z" })]
    })).state;
    const shifted = project(shiftedState, originalProjection);
    expect(shifted.calendarEvents).toHaveLength(1);
    expect(shifted.calendarEvents?.[0]).toMatchObject({ originId: "assignment-1", endAt: shiftedDueAt });
    expect(shifted.deadlines).toHaveLength(1);
    expect(shifted.deadlines[0]?.dueAt).toBe(shiftedDueAt);
  });

  it("preserves quiz and classroom activity timing in canonical calendar events", () => {
    const activityStart = "2026-08-06T10:00:00.000Z";
    const activityDue = "2026-08-07T12:00:00.000Z";
    const state = applyHubSync(createHubState("account-a"), sync({ assignments: [
      assignment({ sourceId: "quiz-1", title: "章节测验", activityType: "quiz", startAt: activityStart, dueAt: activityDue }),
      assignment({ sourceId: "classroom-1", title: "课堂互动", activityType: "classroom", startAt: activityStart, dueAt: activityDue })
    ] })).state;

    const projected = project(state);
    expect(projected.calendarEvents).toEqual(expect.arrayContaining([
      expect.objectContaining({ originId: "quiz-1", activityType: "quiz", startAt: activityStart, endAt: activityDue }),
      expect.objectContaining({ originId: "classroom-1", activityType: "classroom", startAt: activityStart, endAt: activityDue })
    ]));
  });
});

