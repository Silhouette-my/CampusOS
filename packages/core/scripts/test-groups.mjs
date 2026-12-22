// Every group includes the shared data/account/IPC boundary tests. Keep each
// business test in one group; the full core suite is the union below.
export const testGroups = {
  base: {
    description: "账号隔离、SQLite/迁移与 IPC 权限边界",
    files: [
      "src/main/accountProfileStore.test.ts",
      "src/main/databaseService.test.ts",
      "src/main/schemaMigration.test.ts",
      "src/main/ipcSchemas.test.ts",
      "src/main/ipcSecurity.test.ts",
      "src/main/trustedIpc.test.ts"
    ]
  },
  workspace: {
    description: "启动、工作空间投影与首次设置",
    files: [
      "src/main/appLifecycle.test.ts",
      "src/main/capabilityRepository.test.ts",
      "src/main/campusWorkspaceCapabilities.test.ts",
      "src/renderer/views/DashboardView.test.ts",
      "src/renderer/components/OnboardingWizard.test.ts"
    ]
  },
  calendar: {
    description: "日历、日程、桌历与提醒持久化",
    files: [
      "src/main/calendarDataService.test.ts",
      "src/main/deskCalendarHost.test.ts",
      "src/main/notificationPersistence.regression.test.ts",
      "src/main/reminderScheduler.test.ts",
      "src/main/scheduleDomain.test.ts",
      "src/main/scheduleIpc.test.ts",
      "src/renderer/components/NotificationCenter.test.tsx",
      "src/renderer/views/ScheduleView.test.tsx"
    ]
  },
  learning: {
    description: "校园资讯、学习连接器与统一认证",
    files: [
      "src/main/campusFeedService.test.ts",
      "src/main/campusFeedSources.test.ts",
      "src/main/campusFeedStore.test.ts",
      "src/main/zjuHubEvidence.test.ts",
      "src/main/zjuLearningConnector.test.ts",
      "src/shared/academicTerm.test.ts",
      "src/main/zjuUnifiedAuth.test.ts"
    ]
  },
  materials: {
    description: "资料下载与站点快照",
    files: [
      "src/main/downloadEngine.test.ts",
      "src/main/downloadIpc.test.ts",
      "src/main/siteSnapshotEngine.test.ts"
    ]
  },
  plugins: {
    description: "插件包签名、能力授权、沙箱与运行时",
    files: [
      "src/main/offlineFixtureRequestPolicy.test.ts",
      "src/main/packageSignature.test.ts",
      "src/main/pluginCapabilityAccess.test.ts",
      "src/main/pluginLifecycle.test.ts",
      "src/main/thirdPartyHeadlessSandbox.test.ts",
      "src/main/thirdPartyPluginPolicy.test.ts",
      "src/main/pluginRuntime.test.ts",
      "src/main/pluginRuntimeIpc.test.ts"
    ]
  },
  hub: {
    description: "Hub 工作流、收件箱、捕获与本地宿主",
    files: [
      "src/main/hubAxCapture.test.ts",
      "src/main/hubCalendar.test.ts",
      "src/main/hubDeliveryGate.test.ts",
      "src/main/hubEngine.test.ts",
      "src/main/hubEventStore.test.ts",
      "src/main/hubHostBusiness.test.ts",
      "src/main/hubHostController.test.ts",
      "src/main/hubHostPreferenceStore.test.ts",
      "src/main/hubInboxIpc.test.ts",
      "src/main/hubInboxService.test.ts",
      "src/main/hubIpc.test.ts",
      "src/main/hubLocalHost.test.ts",
      "src/main/hubOutboxDispatcher.test.ts",
      "src/main/hubPagination.test.ts",
      "src/main/hubService.test.ts",
      "src/main/hubSiteCapture.test.ts",
      "src/main/hubSubscriptions.test.ts",
      "src/main/hubTodoHub.test.ts",
      "src/main/hubTodoHubSqlite.test.ts",
      "src/main/hubWorkspace.test.ts",
      "src/renderer/components/HubPanel.test.tsx",
      "src/renderer/components/InboxPanel.test.tsx",
      "src/renderer/components/TodoHubImportPanel.test.tsx"
    ]
  }
};

export const coreTestFiles = [...new Set(Object.values(testGroups).flatMap((group) => group.files))];

export function selectTestGroups(names) {
  if (names.length === 0) throw new Error("Usage: pnpm test:group <group> [...groups] [Vitest options]");
  for (const name of names) {
    if (!Object.hasOwn(testGroups, name)) {
      throw new Error(`Unknown test group: ${name}. Use pnpm test:group --list-groups.`);
    }
  }
  return [...new Set([...testGroups.base.files, ...names.flatMap((name) => testGroups[name].files)])];
}
