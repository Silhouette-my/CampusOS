import { dialog } from "electron";
import { readFile, writeFile } from "node:fs/promises";
import type { BackupPreview, BackupRestoreMode } from "../shared/backupBridge";
import type { NotificationRecord } from "../shared/notificationBridge";
import { registerTrustedIpcHandler } from "./trustedIpc";
import { getOfficialDatabaseService } from "./officialDatabaseService";
import { addNotification, normalizeNotificationRecord, readNotificationRecords, restoreNotificationRecords } from "./notificationCenter";
import { normalizeTaskSeries } from "./scheduleDomain";
import type { LocalTaskRecord } from "@campusos/shared";

interface BackupPayload {
  schemaVersion: 1;
  exportedAt: string;
  tasks: { tasks: LocalTaskRecord[] };
  notifications: NotificationRecord[];
}
let selectedImportPath: string | null = null;

const readPayload = async (filePath: string): Promise<BackupPayload> => {
  const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
  if (typeof parsed !== "object" || parsed === null) throw new Error("备份文件版本或结构无效。");
  const candidate = parsed as Partial<BackupPayload>;
  if (candidate.schemaVersion !== 1 || !Array.isArray(candidate.notifications) ||
    typeof candidate.tasks !== "object" || candidate.tasks === null || !Array.isArray(candidate.tasks.tasks) ||
    candidate.tasks.tasks.some(task => typeof task !== "object" || task === null)) {
    throw new Error("备份文件版本或结构无效。");
  }
  // Validate the entire task collection before replace/merge can mutate storage.
  // Keep the same legacy task normalization used by the schedule reader.
  const tasks = normalizeTaskSeries(candidate.tasks.tasks);
  const notifications = candidate.notifications.map(value => {
    const record = normalizeNotificationRecord(value);
    if (!record) throw new Error("备份文件包含无效通知，尚未修改本地数据。");
    return record;
  });
  return {
    schemaVersion: 1,
    exportedAt: typeof candidate.exportedAt === "string" ? candidate.exportedAt : new Date().toISOString(),
    tasks: { tasks },
    notifications
  };
};

const preview = (filePath: string, payload: BackupPayload): BackupPreview => ({
  filePath,
  taskCount: payload.tasks.tasks.length,
  notificationCount: payload.notifications.length,
  containsCredentials: false
});

export const registerBackupHandlers = (): void => {
  registerTrustedIpcHandler("campusos:backup:export", async () => {
    const result = await dialog.showSaveDialog({ title: "导出 CampusOS 备份", defaultPath: "CampusOS-backup.json", filters: [{ name: "CampusOS 备份", extensions: ["json"] }] });
    if (result.canceled || !result.filePath) return null;
    const database = getOfficialDatabaseService();
    const payload = { schemaVersion: 1, exportedAt: new Date().toISOString(), tasks: database.loadLocalTasks() ?? { tasks: [], savedAt: new Date(0).toISOString() }, notifications: await readNotificationRecords() };
    await writeFile(result.filePath, JSON.stringify(payload, null, 2), "utf8");
    return { filePath: result.filePath, taskCount: Array.isArray(payload.tasks.tasks) ? payload.tasks.tasks.length : 0 };
  });
  registerTrustedIpcHandler("campusos:backup:preview", async () => {
    const result = await dialog.showOpenDialog({ title: "选择 CampusOS 备份", properties: ["openFile"], filters: [{ name: "CampusOS 备份", extensions: ["json"] }] });
    if (result.canceled || !result.filePaths[0]) return null;
    const filePath = result.filePaths[0];
    const payload = await readPayload(filePath);
    selectedImportPath = filePath;
    return preview(filePath, payload);
  });
  registerTrustedIpcHandler("campusos:backup:restore", async (mode: BackupRestoreMode) => {
    if (mode !== "merge" && mode !== "replace") throw new Error("恢复模式无效。");
    if (!selectedImportPath) throw new Error("请先预览备份文件。");
    const payload = await readPayload(selectedImportPath);
    const database = getOfficialDatabaseService();
    const incomingTasks = payload.tasks.tasks;
    const currentTasks = (database.loadLocalTasks()?.tasks ?? []) as LocalTaskRecord[];
    const currentIds = new Set(currentTasks.map(task => task.id));
    const tasks = mode === "replace"
      ? incomingTasks
      : [...currentTasks, ...incomingTasks.filter(task => !currentIds.has(task.id))];
    database.transaction(() => {
      database.saveLocalTasks(tasks, new Date().toISOString());
      restoreNotificationRecords(payload.notifications as NotificationRecord[], mode);
    });
    await addNotification({ kind: "system", title: "备份已恢复", body: mode === "replace" ? "本地任务已按备份替换。" : "本地任务已与备份合并。", showDesktop: false });
    return preview(selectedImportPath, payload);
  });
};
