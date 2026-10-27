import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CalendarEventPersonalization,
  CampusReminder,
  CampusWorkspaceSnapshot,
  LocalTaskRecord
} from "@campusos/shared";
import { applyHubSync, createHubState, projectHub, setHubWorkState } from "@campusos/shared";
import type { HubSyncInput, LearningAssignmentRecord } from "@campusos/shared";

const notificationState = vi.hoisted(() => ({
  supported: true,
  add: vi.fn(async () => undefined)
}));
const personalizationState = vi.hoisted(() => ({
  records: {} as Record<string, CalendarEventPersonalization>
}));

vi.mock("electron", () => ({
  Notification: {
    isSupported(): boolean {
      return notificationState.supported;
    }
  }
}));

vi.mock("./notificationCenter", () => ({
  addNotification: notificationState.add
}));
vi.mock("./deskCalendarStateStore", () => ({
  loadCalendarEventPersonalizations: () => personalizationState.records
}));

import {
  getReminderSchedulerState,
  scheduleWorkspaceReminders
} from "./reminderScheduler";
import { projectHubWorkspace } from "./hubWorkspace";

const now = new Date("2026-08-05T08:00:00.000Z");

const reminder = (overrides: Partial<CampusReminder> = {}): CampusReminder => ({
  id: "deadline-1-lead-15",
  title: "课程作业 即将截止",
  kind: "deadline",
  sourceId: "learning-platform",
  fireAt: new Date(now.getTime() + 60_000).toISOString(),
  eventStartAt: new Date(now.getTime() + 16 * 60_000).toISOString(),
  leadMinutes: 15,
  ...overrides
});

const snapshot = (reminders: CampusReminder[]): CampusWorkspaceSnapshot => ({
  generatedAt: now.toISOString(),
  term: {
    label: "2026-2027 秋冬",
    phase: "upcoming",
    currentWeek: null,
    progressPercent: 0
  },
  sourceStates: [],
  courses: [],
  todayCourses: [],
  deadlines: [],
  materials: [],
  downloads: [],
  reminders,
  summary: {
    readySources: 0,
    totalSources: 0,
    downloadsInFlight: 0,
    materialsReady: 0,
    remindersQueued: reminders.length,
    deadlinesDueSoon: 0
  }
});

const hubAssignment = (patch: Partial<LearningAssignmentRecord> = {}): LearningAssignmentRecord => ({
  sourceId: "assignment-1", title: "课程报告", courseName: "软件工程",
  dueAt: new Date(now.getTime() + 5 * 24 * 60 * 60_000).toISOString(), ...patch
});
const hubSync = (patch: Partial<HubSyncInput> = {}): HubSyncInput => ({
  accountId: "account-a", connector: "org.campusos.zju-learning", scope: "course:software", coverage: "complete",
  successful: true, attemptedAt: now.toISOString(), observedAt: now.toISOString(), sourceStatus: "ok", removalSemantics: true,
  assignments: [hubAssignment({ observedAt: now.toISOString() })], ...patch
});
const sourceBackedSnapshot = (
  state = applyHubSync(createHubState("account-a"), hubSync()).state,
  base = snapshot([])
): CampusWorkspaceSnapshot => {
  const projected = projectHubWorkspace(base, state, [15]);
  projected.hub = projectHub(state, state.sources.some(source => source.coverage === "partial") ? "partial" : "complete", now.toISOString());
  return projected;
};
const schedulerSettings = { enabled: true, leadMinutes: [15], savedAt: null, storagePath: null };

describe("offline fixture reminder output", () => {
  it("records fixture reminders without requesting a native notification", async () => {
    vi.useFakeTimers();
    vi.stubEnv("CAMPUSOS_FIXTURE_OFFLINE", "1");
    notificationState.add.mockClear();
    try {
      scheduleWorkspaceReminders(snapshot([reminder()]), schedulerSettings, now);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(notificationState.add).toHaveBeenCalledWith(expect.objectContaining({ showDesktop: false }));
    } finally {
      scheduleWorkspaceReminders(null, { ...schedulerSettings, enabled: false }, now);
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });
});

const localTask = (overrides: Partial<LocalTaskRecord> = {}): LocalTaskRecord => ({
  id: "local-1",
  status: "running",
  description: "",
  timeSpentMinutes: 0,
  timeNeededMinutes: 30,
  startAt: new Date(now.getTime() + 31 * 60_000).toISOString(),
  endAt: new Date(now.getTime() + 61 * 60_000).toISOString(),
  location: "自习室",
  title: "本地任务",
  breakable: true,
  type: "deadline",
  repeatType: "norepeat",
  repeatPeriod: 1,
  repeatEndsOn: "2026-08-05",
  blocksPlanning: true,
  fromId: null,
  ...overrides
});

describe("reminder scheduler", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    notificationState.supported = true;
    notificationState.add.mockClear();
    personalizationState.records = {};
    scheduleWorkspaceReminders(snapshot([]), {
      enabled: false,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires a valid future reminder into the notification center and updates scheduler state", async () => {
    const state = scheduleWorkspaceReminders(snapshot([reminder()]), {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);

    expect(state).toMatchObject({
      enabled: true,
      supported: true,
      scheduledCount: 1,
      nextFireAt: reminder().fireAt
    });

    await vi.advanceTimersByTimeAsync(60_000);

    expect(notificationState.add).toHaveBeenCalledWith(expect.objectContaining({
      id: "reminder:deadline-1-lead-15",
      kind: "assignment",
      title: "课程作业 即将截止",
      body: "将在 15 分钟后截止",
      source: "schedule",
      actionTarget: { viewId: "schedule" },
      showDesktop: true
    }));
    expect(getReminderSchedulerState()).toMatchObject({
      scheduledCount: 0,
      nextFireAt: null
    });
  });

  it("records a course reminder with its schedule source", async () => {
    const courseReminder = reminder({
      id: "course-1-lead-15",
      title: "数据结构",
      kind: "course",
      location: "教室 A"
    });

    scheduleWorkspaceReminders(snapshot([courseReminder]), {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(notificationState.add).toHaveBeenCalledWith(expect.objectContaining({
      kind: "course",
      title: "数据结构",
      body: "课程将在 15 分钟后开始，地点：教室 A",
      source: "schedule"
    }));
  });

  it("schedules a personalized reminder for a fallback upstream course", async () => {
    personalizationState.records = {
      "course:course-1": { note: "", reminderLeadMinutes: 15, updatedAt: now.toISOString() }
    };
    const courseStart = new Date(now.getTime() + 16 * 60_000).toISOString();
    const state = scheduleWorkspaceReminders({
      ...snapshot([]),
      courses: [{
        id: "course-1",
        title: "Fallback course",
        sourceId: "academic-affairs",
        startAt: courseStart,
        endAt: new Date(now.getTime() + 76 * 60_000).toISOString(),
        location: "Room A"
      }]
    }, {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);

    expect(state.scheduledCount).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notificationState.add).toHaveBeenCalledWith(expect.objectContaining({
      kind: "course",
      title: "Fallback course"
    }));
  });

  it("rejects an invalid fire time instead of scheduling an immediate notification", () => {
    const state = scheduleWorkspaceReminders(snapshot([
      reminder({ id: "invalid", fireAt: "not-a-date" })
    ]), {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);

    expect(state.scheduledCount).toBe(0);
    vi.runAllTimers();
    expect(notificationState.add).not.toHaveBeenCalled();
  });

  it("catches up a missed default lead while the course is still upcoming", () => {
    scheduleWorkspaceReminders({ ...snapshot([]), courses: [{
      id: "missed-course", title: "Upcoming course", sourceId: "academic-affairs", location: "Room A",
      startAt: new Date(now.getTime() + 10 * 60_000).toISOString(),
      endAt: new Date(now.getTime() + 70 * 60_000).toISOString()
    }] }, { enabled: true, leadMinutes: [15], savedAt: null, storagePath: null }, now);
    expect(notificationState.add).toHaveBeenCalledWith(expect.objectContaining({ id: "reminder:missed-course-lead-15" }));
  });

  it("never revives a past local deadline with stale running status", () => {
    scheduleWorkspaceReminders(snapshot([]), { enabled: true, leadMinutes: [15], savedAt: null, storagePath: null }, now, [localTask({
      endAt: new Date(now.getTime() - 5 * 60_000).toISOString(),
      startAt: new Date(now.getTime() - 60 * 60_000).toISOString(), status: "running"
    })]);
    expect(notificationState.add).not.toHaveBeenCalled();
  });

  it("cancels existing timers as soon as reminders are disabled", () => {
    scheduleWorkspaceReminders(snapshot([reminder()]), {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);

    const state = scheduleWorkspaceReminders(snapshot([reminder()]), {
      enabled: false,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);
    vi.runAllTimers();

    expect(state).toMatchObject({ enabled: false, scheduledCount: 0, nextFireAt: null });
    expect(notificationState.add).not.toHaveBeenCalled();
  });

  it("schedules a local task with its own lead time instead of the global value", async () => {
    const state = scheduleWorkspaceReminders(snapshot([]), {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now, [localTask({ reminderMode: "lead", reminderLeadMinutes: 60 })]);

    expect(state.scheduledCount).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(notificationState.add).toHaveBeenCalledWith(expect.objectContaining({
      title: "本地任务",
      body: "将在 60 分钟后开始",
      kind: "task"
    }));
  });

  it("catches up reminders fired within the last 24 hours and dedupes by occurrence id", async () => {
    const missed = reminder({ fireAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString() });
    scheduleWorkspaceReminders(snapshot([missed]), {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);
    await Promise.resolve();

    expect(notificationState.add).toHaveBeenCalledWith(expect.objectContaining({ id: `reminder:${missed.id}` }));

    notificationState.add.mockClear();
    scheduleWorkspaceReminders(snapshot([reminder({ fireAt: new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString() })]), {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);
    await Promise.resolve();
    expect(notificationState.add).not.toHaveBeenCalled();
  });

  it("does not schedule a local task whose reminder is disabled", () => {
    const state = scheduleWorkspaceReminders(snapshot([]), {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now, [localTask({ reminderMode: "none" })]);

    expect(state.scheduledCount).toBe(0);
  });

  it("course reminder appends departure prompt and respects courseReminderLeadMinutes", async () => {
    const courseStart = new Date(now.getTime() + 21 * 60_000).toISOString();
    scheduleWorkspaceReminders({
      ...snapshot([]),
      courses: [{
        id: "c-dept",
        title: "高等数学",
        sourceId: "academic-affairs",
        location: "东1-101",
        startAt: courseStart,
        endAt: new Date(now.getTime() + 66 * 60_000).toISOString()
      }]
    }, {
      enabled: true,
      leadMinutes: [15],
      courseReminderLeadMinutes: 20,
      departurePromptText: "勾勾够出发喽",
      savedAt: null,
      storagePath: null
    }, now);

    await vi.advanceTimersByTimeAsync(60_000);

    expect(notificationState.add).toHaveBeenCalledWith(expect.objectContaining({
      kind: "course",
      title: "高等数学 即将开始",
      body: "课程将在 20 分钟后开始，地点：东1-101\n勾勾够出发喽"
    }));
  });

  it("suppresses all deadline reminders when marked completed before 24h", () => {
    // Completed 22 hours ago (before the 24h checkpoint which was ~20.9 hours ago)
    personalizationState.records = {
      "deadline:d-done-early": {
        note: "",
        reminderLeadMinutes: null,
        completed: true,
        completedAt: new Date(now.getTime() - 22 * 60 * 60 * 1000).toISOString(),
        updatedAt: now.toISOString()
      }
    };
    const dueAt = new Date(now.getTime() + 185 * 60_000).toISOString();
    scheduleWorkspaceReminders({
      ...snapshot([]),
      deadlines: [{
        id: "d-done-early",
        title: "离散数学作业",
        sourceId: "learning-platform",
        dueAt,
        kind: "assignment",
        priority: "routine"
      }]
    }, {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);

    // Both 24h and 3h checkpoints are suppressed
    expect(notificationState.add).not.toHaveBeenCalled();
  });

  it("fires 24h reminder but suppresses 3h reminder when completed between 24h and 3h", async () => {
    // Completed 10 seconds ago (between 24h checkpoint and 3h checkpoint)
    personalizationState.records = {
      "deadline:d-done-mid": {
        note: "",
        reminderLeadMinutes: null,
        completed: true,
        completedAt: new Date(now.getTime() - 10_000).toISOString(),
        updatedAt: now.toISOString()
      }
    };
    const dueAt = new Date(now.getTime() + 185 * 60_000).toISOString();
    scheduleWorkspaceReminders({
      ...snapshot([]),
      deadlines: [{
        id: "d-done-mid",
        title: "离散数学作业",
        sourceId: "learning-platform",
        dueAt,
        kind: "assignment",
        priority: "routine"
      }]
    }, {
      enabled: true,
      leadMinutes: [15],
      savedAt: null,
      storagePath: null
    }, now);

    // 24h catch-up fired
    expect(notificationState.add).toHaveBeenCalledTimes(1);
    expect(notificationState.add).toHaveBeenCalledWith(expect.objectContaining({
      entityId: "d-done-mid-lead-1440"
    }));

    notificationState.add.mockClear();
    // Advance time past the 3h checkpoint (in 5 minutes)
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    // 3h checkpoint must NOT fire
    expect(notificationState.add).not.toHaveBeenCalled();
  });

  it("keeps source-backed reminders active after local done and legacy calendar completion", () => {
    const initial = applyHubSync(createHubState("account-a"), hubSync()).state;
    const completed = setHubWorkState(initial, initial.items[0]!.id, "done");
    const projected = sourceBackedSnapshot(completed);
    const eventId = projected.calendarEvents![0]!.id;
    personalizationState.records = {
      [`calendar:${eventId}`]: {
        note: "", reminderLeadMinutes: null, completed: true,
        completedAt: new Date(now.getTime() - 60_000).toISOString(), updatedAt: now.toISOString()
      }
    };

    expect(projected.hub?.items[0]).toMatchObject({ workState: "done", shouldRemind: true });
    expect(scheduleWorkspaceReminders(projected, schedulerSettings, now).scheduledCount).toBeGreaterThan(0);
  });

  it("stops reminders for a current source submission and resumes them when the source returns it", () => {
    const initial = applyHubSync(createHubState("account-a"), hubSync()).state;
    const submitted = applyHubSync(initial, hubSync({ assignments: [hubAssignment({
      submissionStatus: "submitted", submissionObservedAt: now.toISOString(), observedAt: now.toISOString()
    })] })).state;
    const submittedProjection = sourceBackedSnapshot(submitted);
    expect(submittedProjection.hub?.items[0]?.shouldRemind).toBe(false);
    expect(scheduleWorkspaceReminders(submittedProjection, schedulerSettings, now).scheduledCount).toBe(0);

    const returnedAt = new Date(now.getTime() + 1_000).toISOString();
    const returned = applyHubSync(submitted, hubSync({
      observedAt: returnedAt,
      assignments: [hubAssignment({ submissionRawStatus: "returned", submissionObservedAt: returnedAt, observedAt: returnedAt })]
    })).state;
    const returnedProjection = sourceBackedSnapshot(returned);
    expect(returnedProjection.hub?.items[0]?.submissionEvidence).toMatchObject({ kind: "source_observed", status: "returned" });
    expect(returnedProjection.hub?.items[0]?.shouldRemind).toBe(true);
    expect(scheduleWorkspaceReminders(returnedProjection, schedulerSettings, now).scheduledCount).toBeGreaterThan(0);
  });

  it("replaces old DDL reminder timers and keeps one timer per current reminder", async () => {
    const originalState = applyHubSync(createHubState("account-a"), hubSync()).state;
    const originalProjection = sourceBackedSnapshot(originalState);
    const originalScheduled = scheduleWorkspaceReminders(originalProjection, schedulerSettings, now);
    expect(originalScheduled.scheduledCount).toBe(3);
    expect(vi.getTimerCount()).toBe(3);

    const shiftedDueAt = new Date(now.getTime() + 7 * 24 * 60 * 60_000).toISOString();
    const shiftedState = applyHubSync(originalState, hubSync({ assignments: [hubAssignment({ dueAt: shiftedDueAt, observedAt: now.toISOString() })] })).state;
    const shiftedProjection = sourceBackedSnapshot(shiftedState, originalProjection);
    expect(shiftedProjection.deadlines[0]?.dueAt).toBe(shiftedDueAt);
    const shiftedScheduled = scheduleWorkspaceReminders(shiftedProjection, schedulerSettings, now);
    expect(shiftedScheduled.scheduledCount).toBe(3);
    expect(shiftedScheduled.nextFireAt).not.toBe(originalScheduled.nextFireAt);
    expect(vi.getTimerCount()).toBe(3);

    await vi.advanceTimersByTimeAsync(4 * 24 * 60 * 60_000);
    expect(notificationState.add).not.toHaveBeenCalled();
    expect(getReminderSchedulerState().scheduledCount).toBe(3);
  });

  it("does not freshen cached source observations and repeated scheduling does not duplicate timers", () => {
    const firstObservedAt = "2026-08-01T08:00:00.000Z";
    const initial = applyHubSync(createHubState("account-a"), hubSync({
      observedAt: firstObservedAt,
      assignments: [hubAssignment({ observedAt: firstObservedAt })]
    })).state;
    const cachedAt = new Date(now.getTime() + 1_000).toISOString();
    const cached = applyHubSync(initial, hubSync({
      attemptedAt: cachedAt, observedAt: cachedAt, fromCache: true, sourceStatus: "cached",
      assignments: [hubAssignment()]
    })).state;
    expect(cached.items[0]?.sourceObservation.observedAt).toBe(firstObservedAt);
    expect(cached.sources[0]?.lastSuccessAt).toBe(firstObservedAt);

    const projected = sourceBackedSnapshot(cached);
    const firstSchedule = scheduleWorkspaceReminders(projected, schedulerSettings, now);
    const secondSchedule = scheduleWorkspaceReminders(projected, schedulerSettings, now);
    expect(firstSchedule.scheduledCount).toBe(3);
    expect(secondSchedule.scheduledCount).toBe(3);
    expect(vi.getTimerCount()).toBe(3);
    expect(projected.hub?.sources[0]).toMatchObject({ status: "cached", lastSuccessAt: firstObservedAt });
  });
});
