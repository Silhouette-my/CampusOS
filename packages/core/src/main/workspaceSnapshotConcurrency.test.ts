import { describe, expect, it, vi } from "vitest";
import type { CampusWorkspaceSnapshot } from "@campusos/shared";

const state = vi.hoisted(() => ({
  stored: { snapshot: {} as CampusWorkspaceSnapshot, savedAt: "old", storagePath: null },
  reminderGate: null as Promise<void> | null,
  readError: null as Error | null,
  entered: null as (() => void) | null,
  refresh: vi.fn(async () => [])
}));
vi.mock("electron", () => ({ app: { getPath: () => "/synthetic" }, BrowserWindow: { getAllWindows: () => [] } }));
vi.mock("./trustedIpc", () => ({ registerTrustedIpcHandler: vi.fn() }));
vi.mock("./academicCredentialStore", () => ({ readAcademicCredentialRecord: async () => ({ verificationState: "unconfigured" }), readAcademicCredentialSecret: vi.fn() }));
vi.mock("./officialPluginRuntimeService", () => ({ getOfficialPluginRuntimeService: () => ({ loadInternal: async () => ({ plugins: [] }) }) }));
vi.mock("./officialCapabilityRepository", () => ({ getOfficialCapabilityRepository: () => ({ read: async () => [] }) }));
vi.mock("./officialDatabaseService", () => ({ getOfficialDatabaseService: () => ({ loadLocalTasks: () => null }) }));
vi.mock("./workspaceSnapshotStore", () => ({ createWorkspaceSnapshotStore: () => ({
  load: async () => {
    const error = state.readError;
    state.readError = null;
    if (error) throw error;
    return state.stored;
  },
  save: async (snapshot: typeof state.stored.snapshot) => (state.stored = { snapshot, savedAt: snapshot.generatedAt, storagePath: null })
}) }));
vi.mock("./reminderSettingsStore", () => ({ readReminderSettingsRecord: async () => {
  const gate = state.reminderGate;
  state.reminderGate = null;
  state.entered?.();
  if (gate) await gate;
  return { leadMinutes: [], enabled: false };
} }));
vi.mock("./reminderScheduler", () => ({ scheduleWorkspaceReminders: vi.fn() }));
vi.mock("./refreshCoordinator", () => ({ pluginRefreshCoordinator: { runAll: state.refresh } }));
vi.mock("./downloadIpc", () => ({ getWorkspaceDownloads: async () => [] }));
vi.mock("./gradeChangeNotification", () => ({ processGradeChangeNotification: vi.fn() }));
vi.mock("./learningAssessmentNotifications", () => ({ processLearningAssessmentNotifications: vi.fn() }));
vi.mock("./diagnosticLogStore", () => ({ appendDiagnosticEntry: vi.fn() }));
vi.mock("./e2eFixtureSources", () => ({ publishE2eFixtureCapabilities: vi.fn() }));
vi.mock("./officialAcademicCalendarRequest", () => ({ useE2eFixtureSources: () => false }));
vi.mock("./hubService", () => ({ hubProjection: vi.fn(), loadHubState: vi.fn(), syncHubAssignments: vi.fn() }));
vi.mock("./hubIpc", () => ({ registerHubHandlers: vi.fn() }));
vi.mock("./hubWorkspace", () => ({ projectHubWorkspace: vi.fn() }));
vi.mock("./e2eHubFixture", () => ({ HUB_FIXTURE_ACCOUNT_ID: "fixture", useOfflineHubFixture: () => false }));
vi.mock("./deskCalendarStateStore", () => ({ loadCalendarEventPersonalizations: () => ({}), saveCalendarEventPersonalization: vi.fn() }));
vi.mock("./hubOutboxDispatcher", () => ({ dispatchHubOutbox: vi.fn() }));
vi.mock("./notificationCenter", () => ({ addNotification: vi.fn() }));

import { hydrateCampusWorkspace, syncCampusWorkspace } from "./campusWorkspaceStore";
import { createEmptyWorkspaceSnapshot } from "./campusWorkspaceCapabilities";

describe("workspace snapshot mutation ordering", () => {
  it("finishes a pending hydrate before sync reads and persists its newer snapshot", async () => {
    state.stored.snapshot = { ...createEmptyWorkspaceSnapshot({ generatedAt: "2026-01-01T00:00:00.000Z" }), academicTimetable: undefined };
    const oldGeneratedAt = state.stored.snapshot.generatedAt;
    let release!: () => void;
    const entered = new Promise<void>(resolve => { state.entered = resolve; });
    state.reminderGate = new Promise<void>(resolve => { release = resolve; });
    const hydrate = hydrateCampusWorkspace();
    await entered;
    const sync = syncCampusWorkspace();
    await new Promise(resolve => setImmediate(resolve));
    const refreshesBeforeHydrateFinishes = state.refresh.mock.calls.length;
    release();
    await hydrate;
    const result = await sync;
    expect(refreshesBeforeHydrateFinishes).toBe(0);
    expect(state.refresh).toHaveBeenCalledTimes(1);
    expect(state.stored.snapshot.generatedAt).toBe(result.snapshot.generatedAt);
    expect(state.stored.snapshot.generatedAt).not.toBe(oldGeneratedAt);
  });

  it("allows the next mutation after a failed snapshot read", async () => {
    state.readError = new Error("synthetic database read failure");
    await expect(hydrateCampusWorkspace()).rejects.toThrow("synthetic database read failure");
    await expect(hydrateCampusWorkspace()).resolves.toMatchObject({ hydratedFrom: "disk" });
  });
});
