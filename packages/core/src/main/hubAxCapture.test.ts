import { describe, expect, it, vi } from "vitest";
import { createHubAxCapture, type AXCaptureRequest } from "./hubAxCapture";

const scope = { app: "lark" as const, conversationTitle: "课程讨论" };
const visibleRequest: AXCaptureRequest = { ...scope, maximumMessages: 100 };
const response = (requestID: string, command = "capture-visible", overrides: Record<string, unknown> = {}) => JSON.stringify({ protocolVersion: 1, requestID, ok: true, command, message: "ok", app: "lark", coverage: "loaded-ui", conversationTitle: "课程讨论", messages: [{ text: "明天交作业" }], ...overrides });

describe("hub AX capture broker", () => {
  it("keeps message-list support explicitly unverified and preserves the legacy refusal", async () => {
    const stage = vi.fn();
    const broker = createHubAxCapture({ executablePath: "/trusted/CampusOSAXHelper", accountId: async () => "account-a", stage, run: async (_path, request) => response(request.requestID, "capture-visible", { ok: false, code: "PROFILE_UNVERIFIED", fallback: "C0" }) });
    expect(broker.status()).toEqual({ available: false, permission: "unknown", messageListSupport: "unverified" });
    await expect(broker.captureVisible(visibleRequest, "account-a")).rejects.toThrow("PROFILE_UNVERIFIED");
    expect(stage).not.toHaveBeenCalled();
  });

  it("probes bounded descriptor metadata only under the explicit account and exact scope", async () => {
    const stage = vi.fn();
    const run = vi.fn(async (_path, request) => response(request.requestID, "probe-current", {
      coverage: "descriptor-only", elements: [{ path: "p:0.2.1", role: "AXHeading", attributes: ["AXRole", "AXTitle"] }]
    }));
    const broker = createHubAxCapture({ executablePath: "/trusted/CampusOSAXHelper", accountId: async () => "account-a", stage, run });
    await expect(broker.probeCurrent(scope, "account-a")).resolves.toEqual({ ...scope, coverage: "descriptor-only", elements: [{ path: "p:0.2.1", role: "AXHeading", attributes: ["AXRole", "AXTitle"] }] });
    expect(run.mock.calls[0]?.[1]).toMatchObject({ protocolVersion: 1, command: "probe-current", app: "lark", scope: { conversationTitle: scope.conversationTitle } });
    expect(stage).not.toHaveBeenCalled();
  });

  it("stages selected text with a warning that it may be composer text", async () => {
    const stage = vi.fn(async () => ({ staged: true as const, id: "draft-1", expiresAt: "later" }));
    const run = vi.fn(async (_path, request) => response(request.requestID, "capture-selection", { coverage: "user-selection", selectedText: "准备发送的草稿" }));
    const broker = createHubAxCapture({ executablePath: "/trusted/CampusOSAXHelper", accountId: async () => "account-a", stage, run });
    await expect(broker.captureSelection(scope, "account-a")).resolves.toEqual({ staged: true, id: "draft-1", expiresAt: "later" });
    expect(run.mock.calls[0]?.[1]).toMatchObject({ protocolVersion: 1, command: "capture-selection", app: "lark", scope: { conversationTitle: scope.conversationTitle } });
    expect(stage).toHaveBeenCalledWith({ title: "飞书 · 课程讨论 · 当前选择文字", source: "manual", text: expect.stringContaining("可能来自编辑框/消息输入区") }, "account-a");
    expect(stage).toHaveBeenCalledWith(expect.objectContaining({ text: expect.stringContaining("准备发送的草稿") }), "account-a");
  });

  it("rejects stale account, invalid scope and wrong helper metadata without staging", async () => {
    const stage = vi.fn();
    const broker = createHubAxCapture({ executablePath: "/trusted/helper", accountId: async () => "account-b", stage, run: async (_path, request) => response(request.requestID) });
    await expect(broker.probeCurrent(scope, "account-a")).rejects.toThrow("ACCOUNT_CHANGED");
    await expect(broker.captureSelection({ ...scope, conversationTitle: "  " }, "account-b")).rejects.toThrow("SCOPE_NOT_VISIBLE");
    expect(stage).not.toHaveBeenCalled();

    const mismatch = createHubAxCapture({ executablePath: "/trusted/helper", accountId: async () => "account-a", stage, run: async (_path, request) => response(request.requestID, "probe-current", { coverage: "descriptor-only", conversationTitle: "other", elements: [] }) });
    await expect(mismatch.probeCurrent(scope, "account-a")).rejects.toThrow("INVALID_RESPONSE");
    expect(stage).not.toHaveBeenCalled();
  });

  it("rechecks account before staging and maps helper errors to fixed codes", async () => {
    let reads = 0;
    const stage = vi.fn();
    const broker = createHubAxCapture({ executablePath: "/trusted/helper", accountId: async () => ++reads === 1 ? "account-a" : "account-b", stage, run: async (_path, request) => response(request.requestID, "capture-selection", { coverage: "user-selection", selectedText: "text" }) });
    await expect(broker.captureSelection(scope, "account-a")).rejects.toThrow("ACCOUNT_CHANGED");
    expect(stage).not.toHaveBeenCalled();

    for (const code of ["AX_PERMISSION_REQUIRED", "APP_NOT_RUNNING", "WINDOW_UNAVAILABLE", "SCOPE_AMBIGUOUS", "SCOPE_CHANGED"]) {
      const failed = createHubAxCapture({ executablePath: "/trusted/helper", accountId: async () => "account-a", stage, run: async (_path, request) => response(request.requestID, "probe-current", { ok: false, code, appVersion: "private-version" }) });
      await expect(failed.probeCurrent(scope, "account-a")).rejects.toThrow(code);
    }
    expect(stage).not.toHaveBeenCalled();
  });
});
