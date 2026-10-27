import type { CampusWorkspaceSnapshot } from "@campusos/shared";
import type { AcademicCalendarBridge } from "@campusos/shared";
import type { AcademicCredentialBridge } from "./credentialBridge";
import type { ReminderBridge } from "./reminderBridge";
import type { PluginRuntimeBridge } from "./pluginBridge";
import type { DiagnosticBridge } from "./diagnosticBridge";
import type { ExportBridge } from "./exportBridge";
import type { DownloadBridge } from "./downloadBridge";
import type { ScheduleBridge } from "./scheduleBridge";
import type { AcademicBridge } from "./academicBridge";
import type { UpdateBridge } from "./updateBridge";
import type { AiAssistantBridge } from "./assistantBridge";
import type { AppLifecycleBridge } from "./appLifecycleBridge";
import type { NotificationCenterBridge } from "./notificationBridge";
import type { BackupBridge } from "./backupBridge";
import type { AppNavigationBridge } from "@campusos/shared";
import type { BriefBridge } from "@campusos/shared";
import type { CampusFeedBridge } from "@campusos/shared";
import type { FeedbackBridge } from "@campusos/shared";
import type { AnalyticsBridge } from "./analyticsBridge";
import type { DesktopPetControlBridge } from "@campusos/shared";
import type { HubBridge } from "./hubBridge";
import type { HubInboxBridge } from "./hubInboxBridge";
import type { HubToolsBridge } from "./hubToolsBridge";
import type { HubSiteBridge } from "./hubSiteBridge";
import type { HubAxBridge } from "./hubAxBridge";

export type CampusWorkspaceHydratedFrom = "disk" | "generated" | "synced";

export interface CampusShellInfo {
  platform: NodeJS.Platform;
  phase: string;
  storageMode: "sqlite";
}

export interface CampusWorkspaceRecord {
  snapshot: CampusWorkspaceSnapshot;
  savedAt: string;
  storagePath: string;
  hydratedFrom: CampusWorkspaceHydratedFrom;
}

export interface CampusWorkspaceBridge {
  hydrate: () => Promise<CampusWorkspaceRecord>;
  sync: () => Promise<CampusWorkspaceRecord>;
  subscribe?: (listener: () => void) => () => void;
}

export interface CampusosBridge {
  shell: CampusShellInfo;
  workspace: CampusWorkspaceBridge;
  hub?: HubBridge;
  inbox?: HubInboxBridge;
  hubTools?: HubToolsBridge;
  siteCapture?: HubSiteBridge;
  hubAx?: HubAxBridge;
  credentials: {
    academicAffairs: AcademicCredentialBridge;
  };
  reminders: ReminderBridge;
  downloads: DownloadBridge;
  academic?: AcademicBridge;
  schedule?: ScheduleBridge;
  assistant?: AiAssistantBridge;
  desktopPet?: DesktopPetControlBridge;
  brief?: BriefBridge;
  campusFeed?: CampusFeedBridge;
  academicCalendar?: AcademicCalendarBridge;
  desktopCalendarHost?: {
    start: () => Promise<{ running: boolean }>;
    stop: () => Promise<{ running: boolean }>;
    status: () => Promise<{ running: boolean }>;
    refreshFeed: () => Promise<{ ok: boolean }>;
  };
  plugins: PluginRuntimeBridge;
  diagnostics: DiagnosticBridge;
  exports: ExportBridge;
  updates: UpdateBridge;
  lifecycle?: AppLifecycleBridge;
  notifications?: NotificationCenterBridge;
  backup?: BackupBridge;
  navigation?: AppNavigationBridge;
  feedback?: FeedbackBridge;
  analytics?: AnalyticsBridge;
}
