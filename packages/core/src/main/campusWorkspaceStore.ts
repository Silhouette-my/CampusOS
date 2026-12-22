import { app, BrowserWindow } from "electron";
import { join } from "node:path";
import type {
  AcademicCalendarConfigData,
  AcademicGradesData,
  CalendarEventsData,
  LearningMaterialsData,
  LearningAssignmentsData,
  AcademicTimetableData,
  CapabilityRecord,
  LocalTaskRecord,
  PluginRuntimeSnapshot
} from "@campusos/shared";
import { registerTrustedIpcHandler } from "./trustedIpc";
import { manifest as zjuCalendarConfigManifest } from "@campusos/plugin-zju-calendar-config/manifest";
import { manifest as zjuGraduateManifest } from "@campusos/plugin-zju-graduate/manifest";
import { manifest as zjuUndergraduateManifest } from "@campusos/plugin-zju-undergraduate/manifest";
import { manifest as zjuLearningManifest } from "@campusos/plugin-zju-learning/manifest";
import type { CampusWorkspaceRecord } from "../shared/campusBridge";
import type {
  ReminderSchedulerState,
  ReminderSettingsRecord
} from "../shared/reminderBridge";
import { readAcademicCredentialRecord, readAcademicCredentialSecret } from "./academicCredentialStore";
import { readReminderSettingsRecord } from "./reminderSettingsStore";
import { scheduleWorkspaceReminders } from "./reminderScheduler";
import {
  pluginRefreshCoordinator,
  type RefreshSourceResult
} from "./refreshCoordinator";
import {
  createLiveWorkspaceSnapshot,
  createEmptyWorkspaceSnapshot,
  findAcademicCalendarRecord,
  findCalendarEventRecords,
  findLearningMaterialsRecord,
  mergeAcademicTimetableIntoWorkspace,
  mergeAcademicCalendarIntoWorkspace,
  mergeCalendarEventsIntoWorkspace,
  mergeLearningMaterialsIntoWorkspace,
  mergeWorkspaceSourceStates,
  pruneUnsupportedWorkspaceSources,
  pruneWorkspaceDeadlinesBeforeToday
} from "./campusWorkspaceCapabilities";
import { getOfficialCapabilityRepository } from "./officialCapabilityRepository";
import { getOfficialPluginRuntimeService } from "./officialPluginRuntimeService";
import { getWorkspaceDownloads } from "./downloadIpc";
import { getOfficialDatabaseService } from "./officialDatabaseService";
import { processGradeChangeNotification } from "./gradeChangeNotification";
import { processLearningAssessmentNotifications } from "./learningAssessmentNotifications";
import { createWorkspaceSnapshotStore } from "./workspaceSnapshotStore";
import { appendDiagnosticEntry } from "./diagnosticLogStore";
import { publishE2eFixtureCapabilities } from "./e2eFixtureSources";
import { useE2eFixtureSources } from "./officialAcademicCalendarRequest";
import { hubProjection, loadHubState, syncHubAssignments } from "./hubService";
import { registerHubHandlers } from "./hubIpc";
import { projectHubWorkspace } from "./hubWorkspace";
import { HUB_FIXTURE_ACCOUNT_ID, useOfflineHubFixture } from "./e2eHubFixture";
import { loadCalendarEventPersonalizations, saveCalendarEventPersonalization } from "./deskCalendarStateStore";
import { manifest as deadlineManifest } from "@campusos/plugin-deadline-assistant/manifest";
import { setHubWorkState } from "@campusos/shared";
import { dispatchHubOutbox } from "./hubOutboxDispatcher";
import { createHubDeliveryGate } from "./hubDeliveryGate";
import { addNotification } from "./notificationCenter";
import type { HubAction } from "../shared/hubBridge";

// Hydration also persists migrations/projections. Serialize every snapshot
// read-modify-write so a slow hydrate cannot overwrite a newer sync result.
let workspaceMutation: Promise<unknown> = Promise.resolve();
const mutateWorkspaceSnapshot = <T>(operation: () => Promise<T>): Promise<T> => {
  const result = workspaceMutation.then(operation);
  workspaceMutation = result.catch(() => undefined);
  return result;
};

export const currentHubAccountId = async (): Promise<string | null> => {
  if (useOfflineHubFixture()) return HUB_FIXTURE_ACCOUNT_ID;
  const credential = await readAcademicCredentialRecord();
  return credential.verificationState === "verified" ? credential.authenticatedProfile?.studentId ?? null : null;
};

const calendarHubEventId = (sourceId: string): string => `calendar:${deadlineManifest.id}:${sourceId}`;
const hubDeliveryGate = createHubDeliveryGate();

const dispatchHubChanges = async (accountId: string, resume: boolean): Promise<void> => {
  const warnings = await dispatchHubOutbox(getOfficialDatabaseService(), accountId, async (event, id, showDesktop) => {
    if ((await currentHubAccountId() ?? "local-manual") !== accountId) throw new Error("ACCOUNT_CHANGED");
    const summary = event.kind === "updates.summary";
    return addNotification({ id, kind: "sync", source: "system", title: summary ? "恢复后有待核对的变化" : event.gap ? "来源存在采集缺口" : "事项发生变化", body: summary ? "已汇总尚未处理的变化；休眠期间可能存在采集缺口，请核对来源。" : "请在总览查看已观察到的变化；此提示不代表来源覆盖完整。", actionTarget: "dashboard", entityId: event.entityId, showDesktop, desktopBody: summary ? "打开 CampusOS 核对已汇总的变化。" : "打开 CampusOS 核对来源变化。" });
  }, new Date(), process.env.CAMPUSOS_FIXTURE_OFFLINE === "1", { resume });
  // A slow consumer never prevents workspace sync. Its preview returns CURSOR_EXPIRED.
  if (warnings.length > 0) await appendDiagnosticEntry({
    module: "campus-hub",
    operation: "notification-cursor-expired",
    state: "unavailable",
    durationMs: 0,
    message: "A notification subscription missed retained changes and needs a fresh snapshot."
  }).catch(() => undefined);
};

export const deliverHubChanges = (accountId: string): Promise<void> => hubDeliveryGate.deliver(async resume => {
  const targetAccount = resume ? await currentHubAccountId() ?? "local-manual" : accountId;
  await dispatchHubChanges(targetAccount, resume);
});

export const suspendHubChangeDelivery = (): void => hubDeliveryGate.suspend();

export const resumeHubChangeDelivery = (): Promise<void> => hubDeliveryGate.resume(async resume => {
  // An earlier serialized delivery may already have consumed this wake boundary.
  if (!resume) return;
  await dispatchHubChanges(await currentHubAccountId() ?? "local-manual", true);
});

export const refreshPersistedHubProjection = (): Promise<void> => mutateWorkspaceSnapshot(async () => {
  const stored = await getWorkspaceSnapshotStore().load();
  const accountId = await currentHubAccountId();
  if (stored) {
    const snapshot = { ...stored.snapshot, hub: accountId ? hubProjection(
      loadHubState(getOfficialDatabaseService(), accountId), new Date().toISOString()
    ) : null };
    await getWorkspaceSnapshotStore().save(snapshot);
    scheduleWorkspaceReminders(snapshot, await readReminderSettingsRecord(), new Date(), readLocalReminderTasks());
  }
  if (accountId && await currentHubAccountId() === accountId) await deliverHubChanges(accountId);
  notifyCampusWorkspaceChanged();
});

/** Keep the existing calendar completion control as a local-work annotation. */
export const updateHubWorkFromCalendarCompletion = async (eventId: string, completed: boolean): Promise<void> => {
  const accountId = await currentHubAccountId();
  if (!accountId) return;
  const database = getOfficialDatabaseService();
  const state = loadHubState(database, accountId);
  const item = state.items.find(candidate => calendarHubEventId(candidate.source.sourceId) === eventId);
  if (!item) return; // Courses and local schedule tasks retain their existing path.
  database.saveHubJournal(accountId, setHubWorkState(state, item.id, completed ? "done" : "not_started"), new Date().toISOString());
  await refreshPersistedHubProjection();
};

export const applyHubActionSideEffects = async (action?: HubAction, expectedAccountId?: string): Promise<void> => {
  const accountId = await currentHubAccountId();
  if (expectedAccountId && accountId !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
  if (action?.kind === "work-batch" && action.expectedAccountId !== accountId) throw new Error("ACCOUNT_CHANGED");
  if (accountId && (action?.kind === "work" || action?.kind === "work-batch")) {
    const ids = new Set(action.kind === "work" ? [action.itemId] : action.itemIds);
    const items = loadHubState(getOfficialDatabaseService(), accountId).items.filter(item => ids.has(item.id));
    for (const item of items) {
      saveCalendarEventPersonalization(calendarHubEventId(item.source.sourceId), { completed: item.workState === "done" || item.workState === "archived" });
    }
    if (items.length > 0) {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send("campusos:schedule:changed");
    }
  }
  await refreshPersistedHubProjection();
};

const readLocalReminderTasks = (): LocalTaskRecord[] => {
  const stored = getOfficialDatabaseService().loadLocalTasks();
  return stored && Array.isArray(stored.tasks) ? stored.tasks as LocalTaskRecord[] : [];
};

const WORKSPACE_STORE_FILE = "campus-workspace.json";
export const CAMPUS_WORKSPACE_CHANGED_CHANNEL = "campusos:workspace:changed";

export const notifyCampusWorkspaceChanged = (): void => {
  for (const window of BrowserWindow.getAllWindows()) {
    window.webContents.send(CAMPUS_WORKSPACE_CHANGED_CHANNEL);
  }
};

const getLegacyWorkspaceStorePath = (): string =>
  join(app.getPath("userData"), "workspace", WORKSPACE_STORE_FILE);

const getWorkspaceSnapshotStore = () =>
  createWorkspaceSnapshotStore({
    database: getOfficialDatabaseService(),
    legacyStoragePath: getLegacyWorkspaceStorePath()
  });

const getAcademicConnectorSourceId = (
  program: "undergraduate" | "graduate"
): string =>
  program === "undergraduate" ? zjuUndergraduateManifest.id : zjuGraduateManifest.id;

const assertAcademicRefreshAvailable = async (
  refreshResults: readonly RefreshSourceResult[],
  program: "undergraduate" | "graduate",
  pluginRuntime: PluginRuntimeSnapshot
): Promise<void> => {
  const sourceId = getAcademicConnectorSourceId(program);
  const result = refreshResults.find((candidate) => candidate.sourceId === sourceId);

  if (result && result.status !== "unavailable") return;

  const connector = pluginRuntime.plugins.find((plugin) => plugin.id === sourceId);
  const registeredSources = refreshResults.map((candidate) => candidate.sourceId);
  await appendDiagnosticEntry({
    module: sourceId,
    operation: "academic-sync-availability",
    state: "unavailable",
    durationMs: 0,
    message: [
      `培养层次: ${program}`,
      `连接器状态: ${connector?.status ?? "未加载"}`,
      `刷新源: ${registeredSources.length > 0 ? registeredSources.join("、") : "无"}`
    ].join("；")
  }).catch(() => {});

  throw new Error(
    `教务数据同步失败：${result?.message ?? "真实教务连接器未启动。"}`
  );
};

const buildGeneratedRecord = async (
  hydratedFrom: "generated" | "synced",
  notifyGradeChanges = false,
  background = false
): Promise<CampusWorkspaceRecord> => {
  const now = new Date();
  const initialCredential = await readAcademicCredentialRecord();
  // A refresh stops at the authentication boundary.
  // Electron adaptation: validate the OS vault before any per-semester requests,
  // so one local decryption failure cannot masquerade as 16 upstream outages.
  // E2E fixture sources replace the external authenticated data boundary.
  if (initialCredential.verificationState === "verified" && !useE2eFixtureSources()) {
    await readAcademicCredentialSecret();
  }
  const credentialScope = (record: typeof initialCredential): string => JSON.stringify([record.verificationState, record.authenticatedProfile?.studentId, record.program]);
  const scopeKey = credentialScope(initialCredential);
  const pluginRuntime = await getOfficialPluginRuntimeService().loadInternal();
  const refreshResults = await pluginRefreshCoordinator.runAll({ background, scopeKey });
  if (useE2eFixtureSources()) {
    await publishE2eFixtureCapabilities(getOfficialCapabilityRepository(), now);
  }
  const academicCredential = await readAcademicCredentialRecord();
  if (credentialScope(academicCredential) !== scopeKey) throw new Error("账号已改变，请重新同步当前账号。");
  const verifiedAcademicAccountId =
    academicCredential.verificationState === "verified" &&
    academicCredential.authenticatedProfile
      ? academicCredential.authenticatedProfile.studentId
      : null;
  if (verifiedAcademicAccountId && academicCredential.program) {
    await assertAcademicRefreshAvailable(
      refreshResults,
      academicCredential.program,
      pluginRuntime
    );
  }
  const reminderSettings = await readReminderSettingsRecord();
  if (notifyGradeChanges && verifiedAcademicAccountId && academicCredential.program) {
    const connectorSourceId = getAcademicConnectorSourceId(academicCredential.program);
    const gradeRecords = await getOfficialCapabilityRepository().read<AcademicGradesData>(
      "academic.grades@1"
    );
    const gradeRecord = gradeRecords.find(
      (record) =>
        record.providerId === connectorSourceId &&
        record.accountId === verifiedAcademicAccountId
    ) ?? null;
    const connectorStatus = refreshResults.find(
      (result) => result.sourceId === connectorSourceId
    )?.status ?? "unavailable";
    await processGradeChangeNotification({
      accountId: verifiedAcademicAccountId,
      connectorStatus,
      gradeRecord,
      enabled: reminderSettings.gradeChangesEnabled !== false,
      database: getOfficialDatabaseService()
    });
  }
  const baseSnapshot = verifiedAcademicAccountId
    ? createLiveWorkspaceSnapshot({
        generatedAt: now.toISOString(),
        accountId: verifiedAcademicAccountId
      })
    : createEmptyWorkspaceSnapshot({
        generatedAt: now.toISOString()
      });
  const eventRecords =
    await getOfficialCapabilityRepository().read<CalendarEventsData>(
      "calendar.events@1"
    );
  const calendarRecords =
    await getOfficialCapabilityRepository().read<AcademicCalendarConfigData>(
      "academic.calendar-config@1"
    );
  const learningMaterialRecords =
    await getOfficialCapabilityRepository().read<LearningMaterialsData>(
      "learning.materials@1"
    );
  const calendarPluginActive = pluginRuntime.plugins.some(
    (plugin) =>
      plugin.id === zjuCalendarConfigManifest.id && plugin.status === "active"
  );
  const activeEventProviderIds = pluginRuntime.plugins
    .filter(
      (plugin) =>
        plugin.status === "active" &&
        plugin.manifest.provides.includes("calendar.events@1")
    )
    .map((plugin) => plugin.id);
  const calendarSnapshot = mergeAcademicCalendarIntoWorkspace(
    baseSnapshot,
    calendarPluginActive
      ? findAcademicCalendarRecord(
          calendarRecords,
          zjuCalendarConfigManifest.id
        )
      : null
  );
  const eventSnapshot = mergeCalendarEventsIntoWorkspace(
    calendarSnapshot,
    findCalendarEventRecords(
      eventRecords,
      activeEventProviderIds,
      verifiedAcademicAccountId
    ),
    reminderSettings.leadMinutes
  );
  const materialSnapshot = mergeLearningMaterialsIntoWorkspace(
    eventSnapshot,
    findLearningMaterialsRecord(
      learningMaterialRecords,
      zjuLearningManifest.id,
      verifiedAcademicAccountId
    )
  );
  const sourceRecords = (await Promise.all([
    "academic.timetable@1", "academic.exams@1", "academic.grades@1", "practice.records@1", "learning.assignments@1"
  ].map((capability) => getOfficialCapabilityRepository().read<unknown>(capability as `${string}@${number}`)))).flat();
  const mergedSnapshot = mergeWorkspaceSourceStates(
    materialSnapshot,
    [...sourceRecords, ...learningMaterialRecords, ...findCalendarEventRecords(eventRecords, activeEventProviderIds, verifiedAcademicAccountId)],
    getAcademicConnectorSourceId(academicCredential.program ?? "undergraduate"),
    verifiedAcademicAccountId
  );
  const downloads = await getWorkspaceDownloads();
  const previousTimetable = (await getWorkspaceSnapshotStore().load())?.snapshot.academicTimetable;
  const activeTimetableProviderIds = pluginRuntime.plugins
    .filter((plugin) => plugin.status === "active" && plugin.manifest.provides.includes("academic.timetable@1"))
    .map((plugin) => plugin.id);
  const snapshot = {
    ...mergeAcademicTimetableIntoWorkspace(
      { ...mergedSnapshot, academicTimetable: previousTimetable },
      sourceRecords.filter((record) => record.capability === "academic.timetable@1") as CapabilityRecord<AcademicTimetableData>[],
      calendarPluginActive
        ? findAcademicCalendarRecord(calendarRecords, zjuCalendarConfigManifest.id)
        : null,
      verifiedAcademicAccountId ?? "",
      verifiedAcademicAccountId ? activeTimetableProviderIds : [],
      calendarPluginActive
    ),
    downloads,
    summary: {
      ...mergedSnapshot.summary,
      downloadsInFlight: downloads.filter((item) => item.status === "queued" || item.status === "syncing")
        .length
    }
  };
  if (credentialScope(await readAcademicCredentialRecord()) !== scopeKey) throw new Error("账号已改变，请重新同步当前账号。");
  const hubAccountId = useOfflineHubFixture() ? HUB_FIXTURE_ACCOUNT_ID : verifiedAcademicAccountId;
  const assignmentRecord = sourceRecords.find(record => record.capability === "learning.assignments@1" &&
    record.providerId === zjuLearningManifest.id && record.accountId === hubAccountId) as CapabilityRecord<LearningAssignmentsData> | undefined;
  const hub = hubAccountId ? syncHubAssignments(getOfficialDatabaseService(), hubAccountId,
    zjuLearningManifest.id, assignmentRecord ?? null, now.toISOString(), Object.fromEntries(
      Object.entries(loadCalendarEventPersonalizations()).filter(([id]) => id.startsWith(`calendar:${deadlineManifest.id}:`))
        .map(([id, value]) => [id.slice(`calendar:${deadlineManifest.id}:`.length), value.completed === true])
    )) : null;
  const annotatedSnapshot = hubAccountId ? projectHubWorkspace(snapshot,
    loadHubState(getOfficialDatabaseService(), hubAccountId), reminderSettings.leadMinutes) : snapshot;
  const stored = await getWorkspaceSnapshotStore().save({ ...annotatedSnapshot, hub });
  scheduleWorkspaceReminders(stored.snapshot, reminderSettings, new Date(), readLocalReminderTasks());
  if (hubAccountId && await currentHubAccountId() === hubAccountId) await deliverHubChanges(hubAccountId);
  if (verifiedAcademicAccountId) {
    const assignments = await getOfficialCapabilityRepository().read<LearningAssignmentsData>("learning.assignments@1");
    await processLearningAssessmentNotifications({ accountId: verifiedAcademicAccountId,
      record: assignments.find(record => record.accountId === verifiedAcademicAccountId) ?? null,
      enabled: reminderSettings.enabled, database: getOfficialDatabaseService(), refreshStartedAt: now });
  }

  return {
    snapshot: stored.snapshot,
    savedAt: stored.savedAt,
    storagePath: stored.storagePath,
    hydratedFrom
  };
};

export const hydrateCampusWorkspace =
  (): Promise<CampusWorkspaceRecord> => mutateWorkspaceSnapshot(async () => {
    const snapshotStore = getWorkspaceSnapshotStore();
    const stored = await snapshotStore.load();

    if (stored) {
      const reminderSettings = await readReminderSettingsRecord();
      const hubAccountId = await currentHubAccountId();
      let snapshot = pruneWorkspaceDeadlinesBeforeToday(
        pruneUnsupportedWorkspaceSources(stored.snapshot),
        new Date().toISOString(),
        reminderSettings.leadMinutes
      );
      snapshot = { ...snapshot, hub: hubAccountId ? hubProjection(
        loadHubState(getOfficialDatabaseService(), hubAccountId), new Date().toISOString()
      ) : null };
      // Migrate snapshots written before the academicTimetable projection was
      // introduced from Core's already-persisted, account-scoped capability cache.
      // No connector activation or upstream request occurs on this startup path.
      if (!snapshot.academicTimetable) {
        const credential = await readAcademicCredentialRecord();
        if (credential.verificationState === "verified" && credential.authenticatedProfile && credential.program) {
          const accountId = credential.authenticatedProfile.studentId;
          const providerId = getAcademicConnectorSourceId(credential.program);
          const [timetableRecords, calendarRecords] = await Promise.all([
            getOfficialCapabilityRepository().read<AcademicTimetableData>("academic.timetable@1"),
            getOfficialCapabilityRepository().read<AcademicCalendarConfigData>("academic.calendar-config@1")
          ]);
          snapshot = mergeAcademicTimetableIntoWorkspace(
            snapshot,
            timetableRecords,
            findAcademicCalendarRecord(calendarRecords, zjuCalendarConfigManifest.id),
            accountId,
            [providerId]
          );
        }
      }
      const hydrated = snapshot === stored.snapshot
        ? stored
        : await snapshotStore.save(snapshot);
      scheduleWorkspaceReminders(hydrated.snapshot, reminderSettings, new Date(), readLocalReminderTasks());

      return {
        snapshot: hydrated.snapshot,
        savedAt: hydrated.savedAt,
        storagePath: hydrated.storagePath,
        hydratedFrom: "disk"
      };
    }

    return buildGeneratedRecord("generated");
  });

let pendingWorkspaceSync: { background: boolean; operation: Promise<CampusWorkspaceRecord> } | null = null;
export const syncCampusWorkspace = async (
  options: { notifyGradeChanges?: boolean; background?: boolean } = {}
): Promise<CampusWorkspaceRecord> => {
  const current = pendingWorkspaceSync;
  if (current) {
    // Manual refresh bypasses a background throttle once its in-flight work finishes.
    if (!options.background && current.background) {
      await current.operation.catch(() => undefined);
      return syncCampusWorkspace(options);
    }
    return current.operation;
  }
  const operation = mutateWorkspaceSnapshot(() => buildGeneratedRecord("synced", options.notifyGradeChanges !== false, options.background === true))
    .finally(() => { if (pendingWorkspaceSync?.operation === operation) pendingWorkspaceSync = null; });
  pendingWorkspaceSync = { background: options.background === true, operation };
  return operation;
};

export const rescheduleCampusWorkspaceReminders = async (
  settings: ReminderSettingsRecord,
  now = new Date()
): Promise<ReminderSchedulerState> => mutateWorkspaceSnapshot(async () => {
  const snapshotStore = getWorkspaceSnapshotStore();
  const stored = await snapshotStore.load();
  if (!stored) return scheduleWorkspaceReminders(null, settings, now, readLocalReminderTasks());

  const snapshot = pruneWorkspaceDeadlinesBeforeToday(
    stored.snapshot,
    now.toISOString(),
    settings.leadMinutes
  );
  if (snapshot !== stored.snapshot) {
    await snapshotStore.save(snapshot);
    notifyCampusWorkspaceChanged();
  }

  return scheduleWorkspaceReminders(snapshot, settings, now, readLocalReminderTasks());
});

export const registerCampusWorkspaceHandlers = (options?: { onSynced?: () => void | Promise<void> }): void => {
  registerHubHandlers({
    database: getOfficialDatabaseService,
    accountId: currentHubAccountId,
    onChanged: async (action) => {
      await applyHubActionSideEffects(action);
      if (options?.onSynced) await options.onSynced();
    }
  });
  registerTrustedIpcHandler("campusos:workspace:hydrate", async () =>
    hydrateCampusWorkspace()
  );
  registerTrustedIpcHandler("campusos:workspace:sync", async () => {
    const result = await syncCampusWorkspace();
    if (options?.onSynced) await options.onSynced();
    notifyCampusWorkspaceChanged();
    return result;
  });
};
