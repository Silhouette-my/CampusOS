import { app, BrowserWindow, dialog, powerMonitor, safeStorage } from "electron";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { getOfficialDatabaseService } from "./officialDatabaseService";
import { currentHubAccountId, refreshPersistedHubProjection, notifyCampusWorkspaceChanged, deliverHubChanges, applyHubActionSideEffects, suspendHubChangeDelivery, resumeHubChangeDelivery } from "./campusWorkspaceStore";
import { createInboxController, registerInboxHandlers } from "./hubInboxIpc";
import { loadHubState } from "./hubService";
import { createTaskRecord } from "./scheduleDomain";
import { loadScheduleTasks } from "./scheduleIpc";
import { startHubLocalHost, hubHostOperations } from "./hubLocalHost";
import { createHubHostController } from "./hubHostController";
import { createHubHostPreferenceStore } from "./hubHostPreferenceStore";
import { createHubHostBusiness } from "./hubHostBusiness";
import { registerTrustedIpcHandler } from "./trustedIpc";
import { appendDiagnosticEntry } from "./diagnosticLogStore";
import { createSiteCaptureController } from "./hubSiteCapture";
import { createHubAxCapture, AX_APPS } from "./hubAxCapture";
import { isSecureStorageAvailable } from "./secureStorage";
import { createTodoHubController } from "./hubTodoHub";
import { registerTodoHubHandlers } from "./hubTodoHubIpc";

let powerLifecycleRegistered = false;

const registerHubPowerLifecycle = (): void => {
  if (powerLifecycleRegistered) return;
  powerLifecycleRegistered = true;
  powerMonitor.on("suspend", suspendHubChangeDelivery);
  powerMonitor.on("resume", () => {
    const startedAt = Date.now();
    void resumeHubChangeDelivery().catch(() => appendDiagnosticEntry({
      module: "campus-hub",
      operation: "resume-notification-summary",
      state: "unavailable",
      durationMs: Date.now() - startedAt,
      message: "Could not persist the summary for changes observed while the app was asleep."
    }).catch(() => undefined));
  });
};

export const registerHubRuntime = async (): Promise<void> => {
  // registerHubRuntime runs after app readiness; powerMonitor cannot be used earlier.
  registerHubPowerLifecycle();
  const storage = getOfficialDatabaseService();
  const accountId = async () => await currentHubAccountId() ?? "local-manual";
  const onInboxChanged = async () => {
    notifyCampusWorkspaceChanged();
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send("campusos:schedule:changed");
    await refreshPersistedHubProjection();
    await deliverHubChanges(await accountId());
  };
  const inbox = createInboxController({ storage, accountId,
    itemIds: account => loadHubState(storage, account).items.map(item => item.id),
    saveTask: input => {
      const task = createTaskRecord(input);
      storage.saveLocalTasks([...loadScheduleTasks().tasks, task], new Date().toISOString());
      return task.id;
    },
    onChanged: onInboxChanged,
    onPendingChanged: () => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send("campusos:inbox:pending-changed");
    }
  });
  registerInboxHandlers(inbox);
  const todoHub = createTodoHubController({ storage, accountId, onChanged: onInboxChanged,
    codec: {
      encode: text => {
        if (!isSecureStorageAvailable()) throw new Error("PERMISSION_REQUIRED: 系统安全存储不可用，来源配置不会明文保存。");
        return safeStorage.encryptString(text).toString("base64");
      },
      decode: text => safeStorage.decryptString(Buffer.from(text, "base64"))
    }
  });
  registerTodoHubHandlers(todoHub);
  const ax = createHubAxCapture({
    executablePath: app.isPackaged ? join(process.resourcesPath, "helpers", "campusos-ax-helper") : join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "..", "dist", "ax-helper", "campusos-ax-helper"),
    accountId,
    stage: (input, account) => inbox.stage(input, account)
  });
  const axScope = z.strictObject({ app: z.enum(AX_APPS), conversationTitle: z.string().trim().min(1).max(256), expectedAccountId: z.string().min(1) });
  registerTrustedIpcHandler("campusos:ax:status", () => ax.status());
  registerTrustedIpcHandler("campusos:ax:probe-current", (value: unknown) => {
    const input = axScope.parse(value);
    return ax.probeCurrent({ app: input.app, conversationTitle: input.conversationTitle }, input.expectedAccountId);
  });
  registerTrustedIpcHandler("campusos:ax:capture-selection", (value: unknown) => {
    const input = axScope.parse(value);
    return ax.captureSelection({ app: input.app, conversationTitle: input.conversationTitle }, input.expectedAccountId);
  });
  registerTrustedIpcHandler("campusos:inbox:cached-news", () => storage.listCampusFeedItems(50).map(({ item }) => {
    const news = z.object({ id: z.string(), title: z.string(), summary: z.string().nullable(), url: z.string() }).parse(item);
    const url = new URL(news.url); if (url.protocol !== "https:" || url.username || url.password) throw new Error("INVALID_SOURCE");
    url.search = ""; url.hash = ""; return { ...news, url: url.href };
  }));
  const site = createSiteCaptureController({ storage, accountId,
    codec: {
      encode: text => {
        if (!isSecureStorageAvailable()) throw new Error("PERMISSION_REQUIRED");
        return safeStorage.encryptString(text).toString("base64");
      },
      decode: text => safeStorage.decryptString(Buffer.from(text, "base64"))
    },
    onChanged: () => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send("campusos:site:changed"); },
    onCommitted: async expectedAccount => {
      if (await accountId() !== expectedAccount) throw new Error("ACCOUNT_CHANGED");
      await refreshPersistedHubProjection();
      await deliverHubChanges(expectedAccount);
    }
  });
  registerTrustedIpcHandler("campusos:site:pending", () => site.pending());
  registerTrustedIpcHandler("campusos:site:review", (input: Parameters<typeof site.review>[0]) => site.review(input));
  registerTrustedIpcHandler("campusos:site:confirm", (input: Parameters<typeof site.confirm>[0]) => site.confirm(input));
  registerTrustedIpcHandler("campusos:site:discard", (input: Parameters<typeof site.discard>[0]) => site.discard(input));
  registerTrustedIpcHandler("campusos:site:saved", (input: Parameters<typeof site.saved>[0]) => site.saved(input));
  const execute = createHubHostBusiness({ storage, accountId, inbox, site, changed: applyHubActionSideEffects });
  // Main enters this only after Electron's existing single-instance lock succeeds.
  const directory = join(app.getPath("userData"), "hub-host");
  const controller = createHubHostController({
    store: createHubHostPreferenceStore(join(app.getPath("userData"), "settings")),
    envEnabled: process.env.CAMPUSOS_LOCAL_HOST === "1",
    directory,
    start: async () => await startHubLocalHost({ directory, enabled: true, business: { getAccountId: accountId, execute } })
  });
  await controller.initialize();
  registerTrustedIpcHandler("campusos:hub-tools:status", () => controller.status());
  registerTrustedIpcHandler("campusos:hub-tools:set-enabled", async (value: unknown) => controller.setEnabled(z.boolean().parse(value)));
  registerTrustedIpcHandler("campusos:hub-tools:export-calendar", async (value: unknown) => {
    const itemIds = z.array(z.string().min(1)).min(1).max(100).parse(value);
    const account = await accountId();
    const result = await execute(account, "calendar.export", { itemIds }) as { ics: string; eventCount: number; warnings: string[] };
    const selected = await dialog.showSaveDialog({ defaultPath: "CampusOS.ics", filters: [{ name: "日历文件", extensions: ["ics"] }] });
    if (selected.canceled || !selected.filePath) return { canceled: true, eventCount: 0, warnings: [] };
    if (await accountId() !== account) throw new Error("ACCOUNT_CHANGED");
    await writeFile(selected.filePath, result.ics, { flag: "wx", mode: 0o600 });
    return { canceled: false, eventCount: result.eventCount, warnings: result.warnings };
  });
  registerTrustedIpcHandler("campusos:hub-tools:grant", async (value: unknown) => {
    const host = controller.currentHost();
    if (!host) throw new Error("HOST_UNAVAILABLE");
    const input = z.strictObject({ clientId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/), operations: z.array(z.enum(hubHostOperations)).min(1).max(hubHostOperations.length) }).parse(value);
    return host.grantClient(input.clientId, input.operations);
  });
  registerTrustedIpcHandler("campusos:hub-tools:revoke", async (value: unknown) => {
    const host = controller.currentHost();
    if (!host) throw new Error("HOST_UNAVAILABLE");
    return host.revokeClient(z.string().regex(/^[a-z][a-z0-9-]{0,63}$/).parse(value));
  });
  registerTrustedIpcHandler("campusos:hub-tools:operation", async (value: unknown) => {
    const request = z.strictObject({ operation: z.enum(hubHostOperations), args: z.record(z.string(), z.unknown()) }).parse(value);
    return execute(await accountId(), request.operation, request.args);
  });
  let shutdownStarted = false;
  app.on("before-quit", event => {
    if (shutdownStarted) return;
    event.preventDefault(); shutdownStarted = true;
    site.close();
    todoHub.close();
    const startedAt = Date.now();
    void controller.close().catch(() => appendDiagnosticEntry({
      module: "campus-hub", operation: "close-local-host", state: "unavailable",
      durationMs: Date.now() - startedAt, message: "The local interface could not finish its shutdown cleanup."
    }).catch(() => undefined)).finally(() => app.quit());
  });
};
