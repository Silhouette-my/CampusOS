import { contextBridge, ipcRenderer } from "electron";

// 桌面日历窗口的受控桥：仅暴露日历读取、显式事项编辑和窗口控制。
contextBridge.exposeInMainWorld("deskCalendar", {
  platform: process.platform,
  desktopLayer: process.platform === "win32",
  onDoubleClickTime: (listener: (duration: number) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, duration: number) => listener(duration);
    ipcRenderer.on("campusos:desk-calendar:input-settings", handler);
    return () => ipcRenderer.removeListener("campusos:desk-calendar:input-settings", handler);
  },
  openPanel: (input: unknown) => ipcRenderer.invoke("campusos:desk-calendar:panel:open", input),
  getPanel: () => ipcRenderer.invoke("campusos:desk-calendar:panel:init"),
  closePanel: () => ipcRenderer.invoke("campusos:desk-calendar:panel:close"),
  dragStart: () => ipcRenderer.send("campusos:desk-calendar:drag-start"),
  resizeStart: () => ipcRenderer.send("campusos:desk-calendar:resize-start"),
  resizeMove: () => ipcRenderer.send("campusos:desk-calendar:resize-move"),
  resizeEnd: () => ipcRenderer.send("campusos:desk-calendar:resize-end"),
  onWheel: (listener: (values: number[]) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, values: number[]) => listener(values);
    ipcRenderer.on("campusos:desk-calendar:wheel", handler);
    return () => ipcRenderer.removeListener("campusos:desk-calendar:wheel", handler);
  },
  getCalendarData: (range?: { startAt: string; endAt: string }) => ipcRenderer.invoke("campusos:desk-calendar:data", range),
  subscribe: (listener: (data: unknown) => void) => {
    const channel = "campusos:desk-calendar:changed";
    const handler = (_event: Electron.IpcRendererEvent, data: unknown) => listener(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  setTransparency: (value: number) => ipcRenderer.send("campusos:desk-calendar:transparency", value),
  getSettings: () => ipcRenderer.invoke("campusos:desk-calendar:settings:load"),
  saveSettings: (patch: Record<string, unknown>) => ipcRenderer.invoke("campusos:desk-calendar:settings:save", patch),
  subscribeSettings: (listener: (settings: unknown) => void) => {
    const channel = "campusos:desk-calendar:settings-changed";
    const handler = (_event: Electron.IpcRendererEvent, settings: unknown) => listener(settings);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  onOpenSettings: (listener: () => void) => {
    const channel = "campusos:desk-calendar:open-settings";
    const handler = () => listener();
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  completeTask: (id: string, completed: boolean, occurrenceKey?: string) =>
    ipcRenderer.invoke("campusos:desk-calendar:complete-task", id, completed, occurrenceKey),
  openZhiyunClassroom: (input: { courseName: string; teacher?: string | null; startAt?: string | null; customUrl?: string | null }) =>
    ipcRenderer.invoke("campusos:desk-calendar:zhiyun:open", input),
  saveEvent: (input: Record<string, unknown>) =>
    ipcRenderer.invoke("campusos:desk-calendar:save-event", input),
  moveWindow: (dx: number, dy: number) => ipcRenderer.send("campusos:desk-calendar:drag-move", { dx, dy }),
  dragEnd: () => ipcRenderer.send("campusos:desk-calendar:drag-end"),
  closeWindow: () => ipcRenderer.send("campusos:desk-calendar:close")
});
