/* @vitest-environment jsdom */

import { createElement } from "react";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CampusDownloadTask, CampusWorkspaceSnapshot } from "@campusos/shared";

const bridgeState = vi.hoisted(() => ({
  hydrate: vi.fn(),
  sync: vi.fn(),
  listDownloads: vi.fn()
}));

vi.mock("../lib/campusBridge", () => ({
  hydrateCampusWorkspaceRecord: bridgeState.hydrate,
  syncCampusWorkspaceRecord: bridgeState.sync
}));

vi.mock("../lib/downloadBridge", () => ({
  listDownloads: bridgeState.listDownloads
}));

import { useCampusWorkspace } from "./useCampusWorkspace";

const snapshot: CampusWorkspaceSnapshot = {
  generatedAt: "2026-08-05T00:00:00.000Z",
  term: {
    label: "2026-2027 秋冬学期",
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
  reminders: [],
  summary: {
    readySources: 0,
    totalSources: 0,
    downloadsInFlight: 0,
    materialsReady: 0,
    remindersQueued: 0,
    deadlinesDueSoon: 0
  }
};

const completedDownload: CampusDownloadTask = {
  id: "completed-download",
  title: "completed.pdf",
  courseName: "E2E Course",
  sourceId: "academic-affairs",
  progress: 100,
  status: "ready",
  targetPath: "downloads/completed.pdf"
};

describe("useCampusWorkspace download updates", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("does not replace a newer sync result with an earlier hydration reply", async () => {
    let finishHydration!: (value: unknown) => void;
    bridgeState.hydrate.mockImplementationOnce(() => new Promise(resolve => { finishHydration = resolve; }));
    const next = { ...snapshot, generatedAt: "2026-08-06T00:00:00.000Z" };
    bridgeState.sync.mockResolvedValueOnce({ snapshot: next, hydratedFrom: "synced" });
    const { result } = renderHook(() => useCampusWorkspace());
    let hydration!: Promise<void>;
    act(() => { hydration = result.current.load(); });
    await act(async () => { await result.current.sync(); });
    await act(async () => {
      finishHydration({ snapshot, hydratedFrom: "disk" });
      await hydration;
    });
    expect(result.current.snapshot).toEqual(next);
    expect(result.current.hydratedFrom).toBe("synced");
  });

  it("does not let a superseded hydration clear the loading state or report an old error", async () => {
    let failHydration!: (error: Error) => void;
    let finishSync!: (value: unknown) => void;
    bridgeState.hydrate.mockImplementationOnce(() => new Promise((_, reject) => { failHydration = reject; }));
    bridgeState.sync.mockImplementationOnce(() => new Promise(resolve => { finishSync = resolve; }));
    const { result } = renderHook(() => useCampusWorkspace());
    let hydration!: Promise<void>;
    let sync!: Promise<void>;
    act(() => { hydration = result.current.load(); sync = result.current.sync(); });
    await act(async () => { failHydration(new Error("old request")); await hydration; });
    expect(result.current.loading).toBe(true);
    expect(result.current.error).toBeNull();
    await act(async () => { finishSync({ snapshot, hydratedFrom: "synced" }); await sync; });
    expect(result.current.loading).toBe(false);
  });

  it("merges the latest download queue without rehydrating the stale snapshot", async () => {
    bridgeState.hydrate.mockResolvedValue({
      snapshot,
      savedAt: "2026-08-05T00:00:00.000Z",
      storagePath: "workspace.sqlite",
      hydratedFrom: "disk"
    });
    bridgeState.listDownloads.mockResolvedValue([completedDownload]);

    let state: ReturnType<typeof useCampusWorkspace> | null = null;
    const Probe = (): null => {
      state = useCampusWorkspace();
      return null;
    };

    render(createElement(Probe));
    await act(async () => {
      await state?.load();
    });
    await act(async () => {
      await state?.refreshDownloads();
    });

    await waitFor(() => {
      expect(state?.snapshot?.downloads).toEqual([completedDownload]);
      expect(state?.snapshot?.summary.downloadsInFlight).toBe(0);
    });
    expect(bridgeState.hydrate).toHaveBeenCalledOnce();
    expect(bridgeState.sync).not.toHaveBeenCalled();
    expect(bridgeState.listDownloads).toHaveBeenCalledOnce();
  });
});
