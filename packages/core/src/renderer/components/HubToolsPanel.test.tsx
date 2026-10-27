/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HubConsumer, HubEvent } from "../../../../shared/src/hubSubscriptions";
import type { HubProjection } from "@campusos/shared";
import type { HubToolsBridge } from "../../shared/hubToolsBridge";
import { HubToolsPanel } from "./HubToolsPanel";

afterEach(cleanup);

const event: HubEvent = {
  cursor: 3, id: "event-3", entityId: "fixture-item", revision: 2, kind: "due_changed",
  scope: "course:fixture", observedAt: "2026-10-14T08:00:00.000Z", gap: false
};
const consumer = (cursor = 2, patch: Partial<HubConsumer> = {}): HubConsumer => ({
  id: "fixture-subscription", cursor,
  rule: { id: "fixture-subscription", scopes: ["course:fixture"], kinds: ["due_changed"], channel: "inbox", enabled: true, quiet: false },
  revoked: false, ...patch
});
const bridge = (overrides: Partial<HubToolsBridge> = {}): HubToolsBridge => ({
  status: vi.fn(async () => ({ available: false, directory: null, requiresDesktopHost: true })),
  setEnabled: vi.fn(async () => ({ available: true, directory: "/tmp/synthetic-host", requiresDesktopHost: true })),
  grant: vi.fn(async () => undefined), revoke: vi.fn(async () => undefined),
  operation: vi.fn(async (operation: string, args: Record<string, unknown>) => {
    if (operation === "subscriptions.list") return [consumer()];
    if (operation === "subscriptions.preview") return { events: [event], gap: false, nextCursor: 3 };
    return args;
  }),
  exportCalendar: vi.fn(async () => ({ canceled: false, eventCount: 0, warnings: [] })),
  ...overrides
});

describe("HubToolsPanel subscriptions", () => {
  it("starts and stops the local interface only on explicit user actions", async () => {
    let enabled = false;
    const status = () => ({ available: enabled, directory: enabled ? "/tmp/synthetic-host" : null, requiresDesktopHost: true, clients: [] });
    const api = bridge({ status: vi.fn(async () => status()), setEnabled: vi.fn(async value => { enabled = value; return status(); }) });
    render(<HubToolsPanel bridge={api} />);
    await screen.findByText(/fixture-subscription/);
    expect(api.setEnabled).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "开启本地接口" }));
    await screen.findByRole("button", { name: "关闭本地接口并撤销连接" });
    expect(api.setEnabled).toHaveBeenCalledWith(true);
    expect(api.grant).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭本地接口并撤销连接" }));
    await screen.findByRole("button", { name: "开启本地接口" });
    expect(api.setEnabled).toHaveBeenLastCalledWith(false);
  });

  it("grants browser preview and transient handoff without persistence permission", async () => {
    const api = bridge({ status: vi.fn(async () => ({ available: true, directory: "/tmp/synthetic-host", requiresDesktopHost: true, clients: [] })) });
    render(<HubToolsPanel bridge={api} />);
    await screen.findByText(/fixture-subscription/);
    fireEvent.click(screen.getByText("浏览器接入"));
    fireEvent.click(screen.getByRole("button", { name: "授权浏览器预览与待审核" }));
    await waitFor(() => expect(api.grant).toHaveBeenCalledWith({ clientId: "browser-extension", operations: ["capture.preview", "capture.stage"] }));
  });

  it("sets an explicit event-kind filter and shows existing rules", async () => {
    const api = bridge();
    render(<HubToolsPanel bridge={api} />);
    await screen.findByText(/fixture-subscription/);
    expect(screen.getAllByText(/截止时间变化/).length).toBeGreaterThan(1);
    expect(screen.getByLabelText("手动捕获已保存")).toBeTruthy();
    expect(screen.getByLabelText("已确认加入日程")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("订阅名称"), { target: { value: "new-subscription" } });
    fireEvent.change(screen.getByLabelText("订阅来源范围"), { target: { value: "manual" } });
    fireEvent.click(screen.getByLabelText("截止时间变化"));
    fireEvent.click(screen.getByRole("button", { name: "预览规则并确认订阅" }));
    await waitFor(() => expect(api.operation).toHaveBeenCalledWith("subscriptions.set", expect.objectContaining({
      consumerId: "new-subscription", rule: expect.objectContaining({ scopes: ["manual"], kinds: ["due_changed"] })
    })));
  });

  it("renders metadata-only previews and acknowledges only after an explicit click", async () => {
    const api = bridge();
    const hub = { accountId: "account-a", sources: [], items: [], coverage: "unknown", warnings: [], pendingChanges: [] } as unknown as HubProjection;
    render(<HubToolsPanel bridge={api} hub={hub} />);
    await screen.findByText(/fixture-subscription/);
    fireEvent.click(screen.getByRole("button", { name: "预览待处理变化" }));
    const preview = await screen.findByLabelText("订阅待处理预览");
    expect(within(preview).getByText(/due_changed · course:fixture/)).toBeTruthy();
    expect(api.operation).toHaveBeenCalledWith("subscriptions.preview", { consumerId: "fixture-subscription" });
    expect(api.operation).not.toHaveBeenCalledWith("subscriptions.ack", expect.anything());
    fireEvent.click(within(preview).getByRole("button", { name: "确认消费本页" }));
    await waitFor(() => expect(api.operation).toHaveBeenCalledWith("subscriptions.ack", { consumerId: "fixture-subscription", cursor: 3, expectedAccountId: "account-a" }));
  });

  it("requires an extra explicit acknowledgement when the preview contains a gap", async () => {
    const api = bridge({ operation: vi.fn(async (operation: string) => {
      if (operation === "subscriptions.list") return [consumer()];
      if (operation === "subscriptions.preview") return { events: [{ ...event, gap: true }], gap: true, nextCursor: 3 };
      return undefined;
    }) });
    render(<HubToolsPanel bridge={api} />);
    await screen.findByText(/fixture-subscription/);
    fireEvent.click(screen.getByRole("button", { name: "预览待处理变化" }));
    const preview = await screen.findByLabelText("订阅待处理预览");
    const ack = within(preview).getByRole("button", { name: "确认消费本页" }) as HTMLButtonElement;
    expect(ack.disabled).toBe(true);
    fireEvent.click(within(preview).getByLabelText(/我已注意到采集缺口/));
    expect(ack.disabled).toBe(false);
  });

  it("does not acknowledge failed or stale previews", async () => {
    const failed = bridge({ operation: vi.fn(async (operation: string) => {
      if (operation === "subscriptions.list") return [consumer()];
      if (operation === "subscriptions.preview") throw new Error("CURSOR_EXPIRED");
      return undefined;
    }) });
    const { rerender } = render(<HubToolsPanel bridge={failed} />);
    await screen.findByText(/fixture-subscription/);
    fireEvent.click(screen.getByRole("button", { name: "预览待处理变化" }));
    expect((await screen.findByRole("alert")).textContent).toContain("CURSOR_EXPIRED");
    expect(failed.operation).not.toHaveBeenCalledWith("subscriptions.ack", expect.anything());

    let listCalls = 0;
    const stale = bridge({ operation: vi.fn(async (operation: string) => {
      if (operation === "subscriptions.list") return [consumer(++listCalls === 1 ? 2 : 3)];
      if (operation === "subscriptions.preview") return { events: [event], gap: false, nextCursor: 3 };
      return undefined;
    }) });
    rerender(<HubToolsPanel bridge={stale} />);
    await screen.findByText(/fixture-subscription/);
    fireEvent.click(screen.getByRole("button", { name: "预览待处理变化" }));
    const preview = await screen.findByLabelText("订阅待处理预览");
    fireEvent.click(within(preview).getByRole("button", { name: "确认消费本页" }));
    expect(await screen.findByText("账号或订阅游标已变化；未确认消费，请重新预览。")).toBeTruthy();
    expect(stale.operation).not.toHaveBeenCalledWith("subscriptions.ack", expect.anything());
  });

  it("clears a preview on account switch and binds acknowledgement to the preview account", async () => {
    const api = bridge();
    const accountA = { accountId: "account-a", sources: [], items: [], coverage: "unknown", warnings: [], pendingChanges: [] } as unknown as HubProjection;
    const accountB = { ...accountA, accountId: "account-b" };
    const { rerender } = render(<HubToolsPanel bridge={api} hub={accountA} />);
    await screen.findByText(/fixture-subscription/);
    fireEvent.click(screen.getByRole("button", { name: "预览待处理变化" }));
    expect(await screen.findByLabelText("订阅待处理预览")).toBeTruthy();
    rerender(<HubToolsPanel bridge={api} hub={accountB} />);
    expect(screen.queryByLabelText("订阅待处理预览")).toBeNull();
    expect(api.operation).not.toHaveBeenCalledWith("subscriptions.ack", expect.anything());
  });
});
