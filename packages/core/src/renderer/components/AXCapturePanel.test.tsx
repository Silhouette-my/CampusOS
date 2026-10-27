/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HubProjection } from "@campusos/shared";
import type { HubAxBridge } from "../../shared/hubAxBridge";
import { AXCapturePanel } from "./AXCapturePanel";

afterEach(() => { cleanup(); });
const hub = { accountId: "account-a", sources: [], items: [], coverage: "unknown", warnings: [], pendingChanges: [] } as unknown as HubProjection;
const metadata = { app: "wechat" as const, conversationTitle: "课程群", coverage: "descriptor-only" as const, elements: [{ path: "p:0.1", role: "AXHeading", attributes: ["AXRole", "AXTitle"] }] };
const createBridge = (overrides: Partial<HubAxBridge> = {}): HubAxBridge => ({
  status: vi.fn(async () => ({ available: true, permission: "unknown" as const, messageListSupport: "unverified" as const })),
  probeCurrent: vi.fn(async () => metadata),
  captureSelection: vi.fn(async () => ({ staged: true as const, id: "draft-1", expiresAt: "later" })),
  ...overrides
});

const selectScopeAndAcknowledge = (mode: "selection" | "probe" = "selection", title = "课程群"): void => {
  fireEvent.change(screen.getByLabelText("目标窗口的精确标题"), { target: { value: title } });
  if (mode === "probe") fireEvent.change(screen.getByLabelText("AX 操作"), { target: { value: mode } });
  fireEvent.click(screen.getByLabelText(mode === "selection" ? /我确认读取所选应用/ : /我确认只探测/));
};

describe("AXCapturePanel", () => {
  it("never reads on mount or before explicit target acknowledgement and click", async () => {
    const bridge = createBridge();
    render(<AXCapturePanel bridge={bridge} hub={hub} />);
    await screen.findByText(/真实消息列表适配尚未验证/);
    expect(bridge.captureSelection).not.toHaveBeenCalled();
    expect(bridge.probeCurrent).not.toHaveBeenCalled();
    expect(screen.getByLabelText("AX 操作")).toHaveProperty("value", "selection");
    fireEvent.change(screen.getByLabelText("聊天应用"), { target: { value: "wechat" } });
    fireEvent.change(screen.getByLabelText("目标窗口的精确标题"), { target: { value: "课程群" } });
    const action = screen.getByRole("button", { name: "读取目标窗口的选择文字" });
    expect((action as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(action);
    expect(bridge.captureSelection).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText(/我确认读取所选应用/));
    expect(bridge.captureSelection).not.toHaveBeenCalled();
    fireEvent.click(action);
    await screen.findByText("选择文字已送入待审核区");
    expect(bridge.captureSelection).toHaveBeenCalledTimes(1);
    expect(bridge.captureSelection).toHaveBeenCalledWith({ app: "wechat", conversationTitle: "课程群", expectedAccountId: "account-a" });
    expect(screen.getByText(/内容尚未保存/)).toBeTruthy();
  });

  it("performs a metadata-only probe after a separate explicit acknowledgement", async () => {
    const bridge = createBridge();
    render(<AXCapturePanel bridge={bridge} hub={hub} />);
    await screen.findByText(/真实消息列表适配尚未验证/);
    fireEvent.change(screen.getByLabelText("聊天应用"), { target: { value: "wechat" } });
    selectScopeAndAcknowledge("probe");
    expect(bridge.probeCurrent).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "探测目标窗口结构（仅元数据）" }));
    const probe = await screen.findByLabelText("窗口结构元数据");
    expect(probe.textContent).toContain("p:0.1");
    expect(bridge.probeCurrent).toHaveBeenCalledWith({ app: "wechat", conversationTitle: "课程群", expectedAccountId: "account-a" });
    expect(bridge.captureSelection).not.toHaveBeenCalled();
  });

  it("clears acknowledgement and prior results when app, title, mode, or account changes", async () => {
    const bridge = createBridge();
    const { rerender } = render(<AXCapturePanel bridge={bridge} hub={hub} />);
    await screen.findByText(/真实消息列表适配尚未验证/);
    selectScopeAndAcknowledge();
    fireEvent.click(screen.getByRole("button", { name: "读取目标窗口的选择文字" }));
    await screen.findByText("选择文字已送入待审核区");

    fireEvent.change(screen.getByLabelText("聊天应用"), { target: { value: "wechat" } });
    expect((screen.getByLabelText(/我确认读取所选应用/) as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText("选择文字已送入待审核区")).toBeNull();
    fireEvent.click(screen.getByLabelText(/我确认读取所选应用/));
    fireEvent.change(screen.getByLabelText("目标窗口的精确标题"), { target: { value: "另一个标题" } });
    expect((screen.getByLabelText(/我确认读取所选应用/) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByLabelText(/我确认读取所选应用/));
    fireEvent.change(screen.getByLabelText("AX 操作"), { target: { value: "probe" } });
    expect((screen.getByLabelText(/我确认只探测/) as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByLabelText(/我确认只探测/));
    fireEvent.click(screen.getByRole("button", { name: "探测目标窗口结构（仅元数据）" }));
    await screen.findByLabelText("窗口结构元数据");
    rerender(<AXCapturePanel bridge={bridge} hub={{ ...hub, accountId: "account-b" }} />);
    await waitFor(() => expect((screen.getByLabelText(/我确认只探测/) as HTMLInputElement).checked).toBe(false));
    expect(screen.queryByLabelText("窗口结构元数据")).toBeNull();
  });

  it("makes a single bridge call even on a rapid double click while busy", async () => {
    let resolveCapture: ((value: { staged: true; id: string; expiresAt: string }) => void) | undefined;
    const bridge = createBridge({ captureSelection: vi.fn(() => new Promise<{ staged: true; id: string; expiresAt: string }>(resolve => { resolveCapture = resolve; })) });
    render(<AXCapturePanel bridge={bridge} hub={hub} />);
    await screen.findByText(/真实消息列表适配尚未验证/);
    selectScopeAndAcknowledge();
    const action = screen.getByRole("button", { name: "读取目标窗口的选择文字" });
    fireEvent.click(action);
    fireEvent.click(action);
    expect(bridge.captureSelection).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "正在执行…" })).toHaveProperty("disabled", true);
    await act(async () => { resolveCapture?.({ staged: true, id: "draft-1", expiresAt: "later" }); });
    expect(await screen.findByText("选择文字已送入待审核区")).toBeTruthy();
  });

  it("discards stale results after a scope change, then permits a fresh single read", async () => {
    let resolveCapture: ((value: { staged: true; id: string; expiresAt: string }) => void) | undefined;
    const bridge = createBridge({ captureSelection: vi.fn()
      .mockImplementationOnce(() => new Promise<{ staged: true; id: string; expiresAt: string }>(resolve => { resolveCapture = resolve; }))
      .mockResolvedValue({ staged: true as const, id: "draft-2", expiresAt: "later" }) });
    render(<AXCapturePanel bridge={bridge} hub={hub} />);
    await screen.findByText(/真实消息列表适配尚未验证/);
    selectScopeAndAcknowledge();
    fireEvent.click(screen.getByRole("button", { name: "读取目标窗口的选择文字" }));
    fireEvent.change(screen.getByLabelText("目标窗口的精确标题"), { target: { value: "另一个标题" } });
    await act(async () => { resolveCapture?.({ staged: true, id: "stale-draft", expiresAt: "later" }); });
    expect(screen.queryByText("选择文字已送入待审核区")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    const action = screen.getByRole("button", { name: "读取目标窗口的选择文字" });
    expect((action as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/我确认读取所选应用/));
    fireEvent.click(action);
    await screen.findByText("选择文字已送入待审核区");
    expect(bridge.captureSelection).toHaveBeenCalledTimes(2);
    expect(bridge.captureSelection).toHaveBeenLastCalledWith({ app: "dingtalk", conversationTitle: "另一个标题", expectedAccountId: "account-a" });
  });

  it("releases busy after an account change while discarding the old account result", async () => {
    let resolveCapture: ((value: { staged: true; id: string; expiresAt: string }) => void) | undefined;
    const bridge = createBridge({ captureSelection: vi.fn()
      .mockImplementationOnce(() => new Promise<{ staged: true; id: string; expiresAt: string }>(resolve => { resolveCapture = resolve; }))
      .mockResolvedValue({ staged: true as const, id: "draft-b", expiresAt: "later" }) });
    const { rerender } = render(<AXCapturePanel bridge={bridge} hub={hub} />);
    await screen.findByText(/真实消息列表适配尚未验证/);
    selectScopeAndAcknowledge();
    fireEvent.click(screen.getByRole("button", { name: "读取目标窗口的选择文字" }));
    rerender(<AXCapturePanel bridge={bridge} hub={{ ...hub, accountId: "account-b" }} />);
    await waitFor(() => expect((screen.getByLabelText(/我确认读取所选应用/) as HTMLInputElement).checked).toBe(false));
    expect(screen.getByRole("button", { name: "正在执行…" })).toHaveProperty("disabled", true);
    await act(async () => { resolveCapture?.({ staged: true, id: "old-account-draft", expiresAt: "later" }); });
    expect(screen.queryByText("选择文字已送入待审核区")).toBeNull();
    const action = screen.getByRole("button", { name: "读取目标窗口的选择文字" });
    expect((action as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText(/我确认读取所选应用/));
    fireEvent.click(action);
    await screen.findByText("选择文字已送入待审核区");
    expect(bridge.captureSelection).toHaveBeenCalledTimes(2);
    expect(bridge.captureSelection).toHaveBeenLastCalledWith({ app: "dingtalk", conversationTitle: "课程群", expectedAccountId: "account-b" });
  });

  it("keeps the action disabled when the helper is unavailable and permission unknown", async () => {
    const bridge = createBridge({ status: vi.fn(async () => ({ available: false, permission: "unknown" as const, messageListSupport: "unverified" as const })) });
    render(<AXCapturePanel bridge={bridge} hub={hub} />);
    await screen.findByText(/真实消息列表适配尚未验证/);
    expect((screen.getByRole("button", { name: "读取目标窗口的选择文字" }) as HTMLButtonElement).disabled).toBe(true);
    expect(bridge.captureSelection).not.toHaveBeenCalled();
  });
});
