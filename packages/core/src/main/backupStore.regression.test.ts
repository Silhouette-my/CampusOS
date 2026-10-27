import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  handlers: new Map<string, (event: unknown, input?: unknown) => Promise<unknown>>(),
  selectedPath: "",
  saveTasks: vi.fn(),
  restoreNotifications: vi.fn(),
  currentTasks: [{ id: "existing", title: "Keep", startAt: "2026-10-23T00:00:00Z", endAt: "2026-10-23T01:00:00Z" }]
}));
vi.mock("electron", () => ({
  dialog: { showOpenDialog: async () => ({ canceled: false, filePaths: [state.selectedPath] }) }
}));
vi.mock("./trustedIpc", () => ({
  registerTrustedIpcHandler: (channel: string, handler: (input?: unknown) => Promise<unknown>) =>
    state.handlers.set(channel, (_event, input) => handler(input))
}));
vi.mock("./officialDatabaseService", () => ({
  getOfficialDatabaseService: () => ({
    loadLocalTasks: () => ({ tasks: state.currentTasks }),
    saveLocalTasks: state.saveTasks,
    transaction: (run: () => void) => run()
  })
}));
vi.mock("./appLifecycle", () => ({}));
vi.mock("./notificationCenter", async importOriginal => ({
  ...await importOriginal<typeof import("./notificationCenter")>(),
  addNotification: vi.fn(), readNotificationRecords: vi.fn(),
  restoreNotificationRecords: state.restoreNotifications
}));
import { registerBackupHandlers } from "./backupStore";

let directory: string;
beforeEach(async () => {
  vi.clearAllMocks();
  directory = await mkdtemp(join(tmpdir(), "campus-backup-boundary-"));
  state.selectedPath = join(directory, "backup.json");
  registerBackupHandlers();
});
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });
const invoke = (action: string, input?: unknown) => state.handlers.get(`campusos:backup:${action}`)!({}, input);

describe("backup restore file boundary", () => {
  it.each([null, {}, { id: "broken", createdAt: "not-a-time" }])("rejects malformed notifications before either collection is written: %j", async notification => {
    await writeFile(state.selectedPath, JSON.stringify({ schemaVersion: 1, tasks: { tasks: [] }, notifications: [notification] }));
    await expect(invoke("preview")).rejects.toThrow("无效通知");
    expect(state.saveTasks).not.toHaveBeenCalled();
    expect(state.restoreNotifications).not.toHaveBeenCalled();
  });

  it("keeps normalizable legacy notification fields", async () => {
    const notification = { id: "legacy", title: "Legacy", body: "Body", kind: "system", state: "read", createdAt: "2026-10-23T00:00:00Z" };
    await writeFile(state.selectedPath, JSON.stringify({ schemaVersion: 1, tasks: { tasks: [] }, notifications: [notification] }));
    await invoke("preview");
    await invoke("restore", "replace");
    expect(state.restoreNotifications).toHaveBeenCalledWith([expect.objectContaining({ ...notification, source: "system", createdAt: "2026-10-23T00:00:00.000Z", expiresAt: expect.any(String) })], "replace");
  });

  it.each([undefined, null, 42, {}, { tasks: null }, { tasks: [null] }, { tasks: [{ id: "broken" }] }])(
    "rejects malformed task storage before replacing local data: %j", async tasks => {
      await writeFile(state.selectedPath, JSON.stringify({ schemaVersion: 1, notifications: [], tasks }));
      await expect(invoke("preview")).rejects.toThrow();
      expect(state.saveTasks).not.toHaveBeenCalled();
      expect(state.restoreNotifications).not.toHaveBeenCalled();
    }
  );

  it("revalidates changed content at restore before any mutation", async () => {
    await writeFile(state.selectedPath, JSON.stringify({ schemaVersion: 1, notifications: [], tasks: { tasks: [] } }));
    await expect(invoke("preview")).resolves.toMatchObject({ taskCount: 0 });
    await writeFile(state.selectedPath, JSON.stringify({ schemaVersion: 1, notifications: [], tasks: {} }));
    await expect(invoke("restore", "replace")).rejects.toThrow("结构无效");
    expect(state.saveTasks).not.toHaveBeenCalled();
    expect(state.restoreNotifications).not.toHaveBeenCalled();
  });

  it("merges normalized legacy tasks while retaining current duplicate ids", async () => {
    const task = { title: "Incoming", startAt: "2026-10-23T02:00:00Z", endAt: "2026-10-23T03:00:00Z" };
    await writeFile(state.selectedPath, JSON.stringify({ schemaVersion: 1, notifications: [], tasks: {
      tasks: [{ ...task, id: "existing" }, { ...task, id: "new" }]
    } }));
    await invoke("preview");
    await invoke("restore", "merge");
    const saved = state.saveTasks.mock.calls[0][0];
    expect(saved).toHaveLength(2);
    expect(saved[0]).toEqual(state.currentTasks[0]);
    expect(saved[1]).toMatchObject({ id: "new", type: "deadline", status: "running", title: "Incoming" });
    expect(state.restoreNotifications).toHaveBeenCalledWith([], "merge");
  });
});
