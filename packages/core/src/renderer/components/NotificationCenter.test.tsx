/* @vitest-environment jsdom */

import { createElement } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotificationCenterBridge, NotificationRecord } from "../../shared/notificationBridge";
import { NotificationCenter } from "./NotificationCenter";

const record = (overrides: Partial<NotificationRecord> = {}): NotificationRecord => ({
  id: "n-1",
  kind: "system",
  title: "测试通知",
  body: "通知正文",
  state: "unread",
  createdAt: "2026-08-25T01:00:00.000Z",
  expiresAt: "2026-09-24T01:00:00.000Z",
  actionTarget: null,
  source: "system",
  ...overrides
});

const createBridge = (records: NotificationRecord[]): NotificationCenterBridge & { state: NotificationRecord[] } => {
  let current = records;
  const bridge: NotificationCenterBridge & { state: NotificationRecord[] } = {
    state: current,
    load: vi.fn(async () => current),
    markRead: vi.fn(async (id: string) => { current = current.map((entry) => entry.id === id ? { ...entry, state: "read" } : entry); return current; }),
    markUnread: vi.fn(async (id: string) => { current = current.map((entry) => entry.id === id ? { ...entry, state: "unread" } : entry); return current; }),
    markHandled: vi.fn(async (id: string) => { current = current.map((entry) => entry.id === id ? { ...entry, state: "handled" } : entry); return current; }),
    markAllRead: vi.fn(async () => { current = current.map((entry) => entry.state === "unread" ? { ...entry, state: "read" } : entry); return current; }),
    batchMark: vi.fn(async (ids: string[], state: "read" | "unread" | "handled") => { current = current.map((entry) => ids.includes(entry.id) ? { ...entry, state } : entry); return current; }),
    clearExpired: vi.fn(async () => current),
    clearAll: vi.fn(async () => { current = current.map((entry) => ({ ...entry, state: "handled" })); return current; }),
    subscribe: vi.fn(() => () => undefined)
  };
  return bridge;
};

const mountWithBridge = (bridge: NotificationCenterBridge): void => {
  (window as unknown as { campusos?: { notifications: NotificationCenterBridge } }).campusos = { notifications: bridge };
  render(createElement(NotificationCenter));
};

afterEach(() => {
  cleanup();
  delete (window as unknown as { campusos?: unknown }).campusos;
});

describe("NotificationCenter", () => {
  it("opens on unread and keeps read notices in the explicit all view", async () => {
    const bridge = createBridge([record(), record({ id: "n-2", title: "已读通知", state: "read" })]);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());

    expect(screen.getByText(/通知/).textContent).toContain("1");
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    expect(screen.getByRole("dialog", { name: "通知中心" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "未读" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "未读" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("测试通知")).toBeTruthy();
    expect(screen.queryByText("已读通知")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    expect(screen.getByText("已读通知")).toBeTruthy();
  });

  it("marks an unread item read on click and filters by state", async () => {
    const bridge = createBridge([record()]);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    fireEvent.click(screen.getByRole("button", { name: /测试通知/ }));
    await waitFor(() => expect(bridge.markRead).toHaveBeenCalledWith("n-1"));
    await waitFor(() => expect(screen.queryByText("测试通知")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "未读" }));
    expect(screen.getByText("没有未读通知")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "已读" }));
    expect(screen.getByText("测试通知")).toBeTruthy();
  });

  it("jumps to the action target before marking read", async () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const bridge = createBridge([record({ actionTarget: "schedule" })]);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    fireEvent.click(screen.getByRole("button", { name: /测试通知/ }));
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({ type: "campusos:navigate", detail: "schedule" }));
    await waitFor(() => expect(bridge.markRead).toHaveBeenCalledWith("n-1"));
  });

  it("marks all read and clears all through the bridge", async () => {
    const bridge = createBridge([record(), record({ id: "n-2", state: "read" })]);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    fireEvent.click(screen.getByRole("button", { name: "全部已读" }));
    await waitFor(() => expect(bridge.markAllRead).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "全部处理" }));
    await waitFor(() => expect(bridge.clearAll).toHaveBeenCalled());
    expect(screen.getByText("没有未读通知")).toBeTruthy();
  });

  it("multi-selects items and applies a batch state", async () => {
    const bridge = createBridge([record(), record({ id: "n-2", title: "另一条" })]);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    fireEvent.click(screen.getByRole("button", { name: "多选" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择通知：测试通知" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择通知：另一条" }));
    fireEvent.click(screen.getByRole("button", { name: "批量已读" }));

    await waitFor(() => expect(bridge.batchMark).toHaveBeenCalledWith(["n-1", "n-2"], "read"));
  });

  it("groups campus feed notifications, previews selected details separately, and handles navigation", async () => {
    const dispatchSpy = vi.spyOn(window, "dispatchEvent");
    const feedRecords = [
      record({ id: "feed-1", kind: "feed", title: "奖学金通知", body: "摘要一", source: "campus-feed", sourceLabel: "学工门户", groupId: "batch-1", actionTarget: { viewId: "campus-feed", entityId: "item-1" } }),
      record({ id: "feed-2", kind: "feed", title: "活动通知", body: "摘要二", source: "campus-feed", sourceLabel: "学工门户", groupId: "batch-1", entityId: "item-2" })
    ];
    const bridge = createBridge(feedRecords);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    fireEvent.click(screen.getByRole("button", { name: /学工门户/ }));
    fireEvent.click(screen.getByRole("button", { name: /奖学金通知/ }));
    await waitFor(() => expect(bridge.markRead).toHaveBeenCalledWith("feed-1"));
    await waitFor(() => expect(screen.getByRole("button", { name: "未读" }).getAttribute("aria-pressed")).toBe("true"));
    expect(screen.queryByRole("button", { name: /奖学金通知/ })).toBeNull();
    expect(screen.getByRole("region", { name: "资讯详情：奖学金通知" })).toBeTruthy();
    expect(screen.getByText("摘要一")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "未读" }));
    expect(screen.queryByRole("region", { name: "资讯详情：奖学金通知" })).toBeNull();
    expect(screen.getByText("活动通知")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    fireEvent.click(screen.getByRole("button", { name: /奖学金通知/ }));

    fireEvent.click(screen.getByRole("button", { name: "查看详情" }));
    expect(dispatchSpy).toHaveBeenCalledWith(expect.objectContaining({
      type: "campusos:navigate",
      detail: { viewId: "campus-feed", entityId: "item-1" }
    }));
    await waitFor(() => expect(bridge.markHandled).toHaveBeenCalledWith("feed-1"));
  });

  it("separates read and unread records inside one feed group without losing either", async () => {
    const bridge = createBridge([
      record({ id: "feed-new", kind: "feed", title: "新通知", source: "campus-feed", sourceLabel: "学工门户", groupId: "batch-mix" }),
      record({ id: "feed-old", kind: "feed", title: "已读通知", state: "read", source: "campus-feed", sourceLabel: "学工门户", groupId: "batch-mix" })
    ]);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));

    expect(screen.queryByText("已读通知")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    fireEvent.click(screen.getByRole("button", { name: /学工门户/ }));
    expect(screen.getByText("新通知")).toBeTruthy();
    expect(screen.getByText("已读通知")).toBeTruthy();
    expect(screen.getByText("未读 1 条 · 已读 1 条")).toBeTruthy();
  });

  it("sorts all notifications unread first, then by creation time", async () => {
    const bridge = createBridge([
      record({ id: "old-unread", title: "较早未读", createdAt: "2026-08-24T01:00:00.000Z" }),
      record({ id: "new-read", title: "较新的已读", state: "read", createdAt: "2026-08-26T01:00:00.000Z" })
    ]);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    fireEvent.click(screen.getByRole("button", { name: "全部" }));
    expect(Array.from(document.querySelectorAll(".notification-summary strong"), (item) => item.textContent)).toEqual([
      "较早未读", "较新的已读"
    ]);
  });

  it("resets the view to unread after Escape or an outside click", async () => {
    const bridge = createBridge([record(), record({ id: "n-2", title: "已读通知", state: "read" })]);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    fireEvent.click(screen.getByRole("button", { name: "已读" }));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    expect(screen.getByRole("button", { name: "未读" }).getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "已读" }));
    fireEvent.pointerDown(document.body);
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    expect(screen.getByRole("button", { name: "未读" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("clears selections when the active filter changes", async () => {
    const bridge = createBridge([record(), record({ id: "n-2", title: "已读通知", state: "read" })]);
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    fireEvent.click(screen.getByRole("button", { name: "多选" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "选择通知：测试通知" }));
    fireEvent.click(screen.getByRole("button", { name: "已读" }));
    expect(screen.queryByRole("button", { name: "批量处理" })).toBeNull();
    expect(bridge.batchMark).not.toHaveBeenCalled();
  });

  it("paginates long notification lists while keeping older items reachable", async () => {
    const bridge = createBridge(Array.from({ length: 15 }, (_, index) => record({
      id: `n-${index}`,
      title: `未读通知 ${index}`,
      createdAt: new Date(Date.now() - (15 - index) * 60_000).toISOString(),
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString()
    })));
    mountWithBridge(bridge);
    await waitFor(() => expect(bridge.load).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /通知/ }));
    expect(screen.getByText("未读通知 14")).toBeTruthy();
    expect(screen.queryByText("未读通知 2")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "加载更多（还有 3 条）" }));
    expect(screen.getByText("未读通知 2")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /加载更多/ })).toBeNull();
  });
});
