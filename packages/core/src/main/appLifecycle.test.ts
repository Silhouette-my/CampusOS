import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const electronState = vi.hoisted(() => ({
  userDataPath: "",
  appPath: "",
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  loginItemSettings: vi.fn(),
  quit: vi.fn(),
  showMessageBox: vi.fn(),
  trayImagePaths: [] as string[],
  sessionCreatedListeners: [] as Array<(session: { webRequest: { onBeforeRequest: (listener: (details: { url: string }, callback: (result: { cancel: boolean }) => void) => void) => void } }) => void>,
  trayInstances: [] as Array<{
    setToolTip: ReturnType<typeof vi.fn>;
    setContextMenu: ReturnType<typeof vi.fn>;
    listeners: Map<string, () => void>;
  }>,
  menuTemplate: [] as Array<{
    label?: string;
    click?: () => void | Promise<void>;
    enabled?: boolean;
    submenu?: Array<{ label?: string; click?: () => void | Promise<void> }>;
  }>
}));

vi.mock("electron", () => ({
  app: {
    on: vi.fn((event: string, listener: (session: { webRequest: { onBeforeRequest: (listener: (details: { url: string }, callback: (result: { cancel: boolean }) => void) => void) => void } }) => void) => {
      if (event === "session-created") electronState.sessionCreatedListeners.push(listener);
      return {};
    }),
    getPath: vi.fn(() => electronState.userDataPath),
    getAppPath: vi.fn(() => electronState.appPath),
    isPackaged: false,
    setLoginItemSettings: electronState.loginItemSettings,
    quit: electronState.quit
  },
  BrowserWindow: class {},
  dialog: {
    showMessageBox: electronState.showMessageBox
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (...args: unknown[]) => unknown) => {
      electronState.handlers.set(channel, handler);
    })
  },
  Menu: {
    buildFromTemplate: vi.fn((template: typeof electronState.menuTemplate) => {
      electronState.menuTemplate = template;
      return template;
    })
  },
  Tray: vi.fn().mockImplementation((imagePath: string) => {
    electronState.trayImagePaths.push(imagePath);
    const instance = {
      setToolTip: vi.fn(),
      setContextMenu: vi.fn(),
      listeners: new Map<string, () => void>(),
      on: vi.fn((event: string, listener: () => void) => {
        instance.listeners.set(event, listener);
      })
    };
    electronState.trayInstances.push(instance);
    return instance;
  })
}));

vi.mock("./ipcSecurity", () => ({
  assertTrustedRenderer: vi.fn()
}));

vi.mock("./deskCalendarHost", () => ({
  launchDeskCalendar: vi.fn(),
  closeDeskCalendar: vi.fn(),
  isDeskCalendarRunning: vi.fn(() => false),
  openDeskCalendarSettings: vi.fn(),
  enforceDeskCalendarAutoStartDependency: vi.fn()
}));

const temporaryDirectories: string[] = [];

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  electronState.handlers.clear();
  electronState.sessionCreatedListeners.length = 0;
  electronState.appPath = join(process.cwd(), "out", "main");
  electronState.trayInstances.length = 0;
  electronState.trayImagePaths.length = 0;
  electronState.menuTemplate = [];
});

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })
  ));
});

const createStorageRoot = async (): Promise<string> => {
  const directory = await mkdtemp(join(tmpdir(), "campusos-lifecycle-"));
  temporaryDirectories.push(directory);
  electronState.userDataPath = directory;
  return directory;
};

const handlerFor = (channel: string): ((...args: unknown[]) => unknown) => {
  const handler = electronState.handlers.get(channel);
  if (!handler) throw new Error(`handler not registered: ${channel}`);
  return handler;
};

const createWindow = () => {
  const listeners = new Map<string, (event: { preventDefault: ReturnType<typeof vi.fn> }) => Promise<void>>();
  return {
    listeners,
    on: vi.fn((event: string, listener: (event: { preventDefault: ReturnType<typeof vi.fn> }) => Promise<void>) => {
      listeners.set(event, listener);
    }),
    hide: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    restore: vi.fn(),
    isDestroyed: vi.fn(() => false),
    isMinimized: vi.fn(() => true)
  };
};

describe("app lifecycle", () => {
  it("does not change operating-system login startup settings in offline fixture mode", async () => {
    const previous = process.env.CAMPUSOS_FIXTURE_OFFLINE;
    process.env.CAMPUSOS_FIXTURE_OFFLINE = "1";
    try {
      await createStorageRoot();
      const lifecycle = await import("./appLifecycle");
      lifecycle.registerAppLifecycleHandlers();

      await handlerFor("campusos:lifecycle:load")({});
      await handlerFor("campusos:lifecycle:save")({}, { launchAtLogin: true });

      expect(electronState.loginItemSettings).not.toHaveBeenCalled();
    } finally {
      if (previous === undefined) delete process.env.CAMPUSOS_FIXTURE_OFFLINE;
      else process.env.CAMPUSOS_FIXTURE_OFFLINE = previous;
    }
  });

  it("blocks non-loopback Electron session requests in offline fixture mode", async () => {
    const previous = process.env.CAMPUSOS_FIXTURE_OFFLINE;
    process.env.CAMPUSOS_FIXTURE_OFFLINE = "1";
    try {
      const lifecycle = await import("./appLifecycle");
      expect(lifecycle.campusIconPath).toBeTypeOf("function");
      const registerSessionGuard = electronState.sessionCreatedListeners[0];
      expect(registerSessionGuard).toBeTypeOf("function");
      let requestListener: ((details: { url: string }, callback: (result: { cancel: boolean }) => void) => void) | undefined;
      registerSessionGuard?.({ webRequest: { onBeforeRequest: (listener) => { requestListener = listener; } } });
      const request = (url: string): { cancel: boolean } => {
        let result = { cancel: false };
        requestListener?.({ url }, (next) => { result = next; });
        return result;
      };

      expect(request("http://127.0.0.1:5173/src/main.tsx")).toEqual({ cancel: false });
      expect(request("ws://127.0.0.1:5173/")).toEqual({ cancel: false });
      expect(request("file:///tmp/campusos-renderer/index.html")).toEqual({ cancel: true });
      expect(request("https://courses.zju.edu.cn/")).toEqual({ cancel: true });
      expect(request("http://192.0.2.1/")).toEqual({ cancel: true });
    } finally {
      if (previous === undefined) delete process.env.CAMPUSOS_FIXTURE_OFFLINE;
      else process.env.CAMPUSOS_FIXTURE_OFFLINE = previous;
    }
  });
  it("notifies calendar settings on both enabling and disabling login startup", async () => {
    await createStorageRoot();
    const host = await import("./deskCalendarHost");
    const notify = vi.spyOn(host, "enforceDeskCalendarAutoStartDependency").mockImplementation(() => undefined);
    try {
      const lifecycle = await import("./appLifecycle");
      lifecycle.registerAppLifecycleHandlers();
      await handlerFor("campusos:lifecycle:save")({}, { launchAtLogin: true });
      expect(notify).toHaveBeenLastCalledWith(true);
      await handlerFor("campusos:lifecycle:save")({}, { launchAtLogin: false });
      expect(notify).toHaveBeenLastCalledWith(false);
    } finally {
      notify.mockRestore();
    }
  });
  it("offers one pet menu action and changes its label with the enabled state", async () => {
    await createStorageRoot();
    const lifecycle = await import("./appLifecycle");
    let enabled = false;
    const toggle = vi.fn(async () => { enabled = !enabled; });
    await lifecycle.createCampusTray({ desktopPet: { isVisible: () => enabled, toggle } });
    expect(electronState.menuTemplate.filter(item => item.label?.includes("桌宠")).map(item => item.label)).toEqual(["显示桌宠"]);
    electronState.menuTemplate.find(item => item.label === "显示桌宠")?.click?.();
    await vi.waitFor(() => expect(electronState.menuTemplate.filter(item => item.label?.includes("桌宠")).map(item => item.label)).toEqual(["关闭桌宠"]));
    electronState.menuTemplate.find(item => item.label === "关闭桌宠")?.click?.();
    await vi.waitFor(() => expect(electronState.menuTemplate.filter(item => item.label?.includes("桌宠")).map(item => item.label)).toEqual(["显示桌宠"]));
  });
  it("loads defaults and persists lifecycle settings through IPC", async () => {
    const storageRoot = await createStorageRoot();
    const lifecycle = await import("./appLifecycle");
    lifecycle.registerAppLifecycleHandlers();

    const initial = await handlerFor("campusos:lifecycle:load")({});
    expect(initial).toMatchObject({
      launchAtLogin: false,
      closeBehavior: "ask",
      notificationEnabled: false,
      notificationPrompted: false
    });

    const saved = await handlerFor("campusos:lifecycle:save")({}, {
      launchAtLogin: true,
      notificationEnabled: false,
      notificationPrompted: true
    });
    expect(saved).toMatchObject({ launchAtLogin: true, notificationEnabled: false });
    expect(electronState.loginItemSettings).toHaveBeenLastCalledWith({
      openAtLogin: true,
      args: ["--hidden"]
    });
    await expect(readFile(join(storageRoot, "settings", "app-lifecycle.json"), "utf8"))
      .resolves.toContain('"notificationPrompted": true');
    await expect(lifecycle.getAppLifecycleSettings()).resolves.toMatchObject({ launchAtLogin: true });
  });

  it("asks once on close and remembers the selected tray behavior", async () => {
    await createStorageRoot();
    electronState.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: true });
    const lifecycle = await import("./appLifecycle");
    const window = createWindow();
    await lifecycle.attachMainWindowLifecycle(window as never);

    const preventDefault = vi.fn();
    await window.listeners.get("close")?.({ preventDefault });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(window.hide).toHaveBeenCalledOnce();
    await expect(lifecycle.getAppLifecycleSettings()).resolves.toMatchObject({
      closeBehavior: "hide-to-tray"
    });
  });

  it("keeps asking when the user chooses a one-time action", async () => {
    await createStorageRoot();
    electronState.showMessageBox.mockResolvedValue({ response: 0, checkboxChecked: false });
    const lifecycle = await import("./appLifecycle");
    const window = createWindow();
    await lifecycle.attachMainWindowLifecycle(window as never);
    await window.listeners.get("close")?.({ preventDefault: vi.fn() });
    expect(electronState.showMessageBox).toHaveBeenCalledOnce();
    await expect(lifecycle.getAppLifecycleSettings()).resolves.toMatchObject({ closeBehavior: "ask" });
  });

  it("does not hide or quit when closing is cancelled", async () => {
    await createStorageRoot();
    electronState.showMessageBox.mockResolvedValue({ response: 2, checkboxChecked: false });
    const lifecycle = await import("./appLifecycle");
    const window = createWindow();
    await lifecycle.attachMainWindowLifecycle(window as never);
    await window.listeners.get("close")?.({ preventDefault: vi.fn() });
    expect(window.hide).not.toHaveBeenCalled();
    expect(electronState.quit).not.toHaveBeenCalled();
  });

  it("builds tray actions and supports hidden startup and explicit quit", async () => {
    await createStorageRoot();
    const lifecycle = await import("./appLifecycle");
    const window = createWindow();
    await lifecycle.attachMainWindowLifecycle(window as never);
    await lifecycle.createCampusTray();

    expect(electronState.trayImagePaths[0]).toBe(
      join(process.cwd(), "..", "..", "build", process.platform === "darwin" ? "icon.png" : "icon.ico")
    );
    expect(electronState.trayImagePaths[0]).not.toBe(process.execPath);

    electronState.trayInstances[0]?.listeners.get("double-click")?.();
    expect(window.restore).toHaveBeenCalledOnce();
    expect(window.show).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();

    electronState.menuTemplate.find((item) => item.label === "退出 CampusOS")?.click?.();
    expect(electronState.quit).toHaveBeenCalledOnce();

    process.argv.push("--hidden");
    try {
      expect(lifecycle.shouldStartHidden()).toBe(true);
    } finally {
      process.argv.splice(process.argv.lastIndexOf("--hidden"), 1);
    }

    lifecycle.markCampusAppQuitting();
    const preventDefault = vi.fn();
    await window.listeners.get("close")?.({ preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });
});
