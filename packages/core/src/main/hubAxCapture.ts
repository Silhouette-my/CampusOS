import { spawn } from "node:child_process";
import { accessSync, constants } from "node:fs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { CaptureInput } from "../../../shared/src/hubInbox";
import type { AXApp, AXCaptureStatus, AXProbeResult, AXStagedReceipt } from "../shared/hubAxBridge";

export const AX_APPS = ["dingtalk", "wechat", "qq", "lark"] as const;

export type AXCaptureRequest = {
  app: AXApp;
  conversationTitle: string;
  maximumMessages: number;
};

type AXHelperRequest =
  | { command: "capture-visible"; app: AXApp; scope: { conversationTitle: string; maximumMessages: number }; protocolVersion: 1; requestID: string }
  | { command: "probe-current" | "capture-selection"; app: AXApp; scope: { conversationTitle: string }; protocolVersion: 1; requestID: string };

const responseSchema = z.strictObject({
  protocolVersion: z.literal(1), requestID: z.string().optional(), ok: z.boolean(), command: z.string(),
  code: z.string().optional(), message: z.string(), fallback: z.string().optional(), permission: z.string().optional(), profiles: z.array(z.unknown()).optional(), app: z.string().optional(),
  coverage: z.string().optional(), conversationTitle: z.string().optional(), appVersion: z.string().max(128).optional(),
  messages: z.array(z.strictObject({ text: z.string().max(65_536) })).max(100).optional(),
  elements: z.array(z.strictObject({ path: z.string().min(1).max(128), role: z.string().min(1).max(80), attributes: z.array(z.string().min(1).max(80)).max(32) })).max(200).optional(),
  selectedText: z.string().max(65_536).optional()
});

const labels: Record<AXApp, string> = { dingtalk: "钉钉", wechat: "微信", qq: "QQ", lark: "飞书" };
const fixedErrorCodes = new Set(["UNSUPPORTED_UI", "PROFILE_UNVERIFIED", "PERMISSION_REQUIRED", "PERMISSION_DENIED", "AX_PERMISSION_REQUIRED", "APP_NOT_RUNNING", "WINDOW_UNAVAILABLE", "APP_VERSION_UNAVAILABLE", "SCOPE_NOT_VISIBLE", "SCOPE_NOT_FOUND", "SCOPE_MISMATCH", "SCOPE_AMBIGUOUS", "SCOPE_CHANGED", "AMBIGUOUS_SCOPE", "SELECTION_UNAVAILABLE", "PROBE_LIMIT_EXCEEDED", "LIMIT_EXCEEDED", "AX_READ_FAILED", "CAPTURE_TIMEOUT", "OUTPUT_LIMIT", "HELPER_UNAVAILABLE", "INVALID_RESPONSE", "CAPTURE_FAILED", "ACCOUNT_CHANGED"]);
const publicError = (code: string): Error => new Error(fixedErrorCodes.has(code) ? code : "CAPTURE_FAILED");

const readResponse = (stdout: string): z.infer<typeof responseSchema> => {
  const trimmed = stdout.trim();
  if (!trimmed || Buffer.byteLength(trimmed, "utf8") > 1_048_576 || trimmed.includes("\n")) throw publicError("INVALID_RESPONSE");
  let parsed: unknown;
  try { parsed = JSON.parse(trimmed); } catch { throw publicError("INVALID_RESPONSE"); }
  const result = responseSchema.safeParse(parsed);
  if (!result.success) throw publicError("INVALID_RESPONSE");
  return result.data;
};

const runHelper = (executablePath: string, request: AXHelperRequest, timeoutMs: number, signal?: AbortSignal): Promise<string> => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(publicError("CAPTURE_FAILED")); return; }
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(executablePath, [], { stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
  } catch {
    reject(publicError("HELPER_UNAVAILABLE")); return;
  }
  let output = "";
  let settled = false;
  const finish = (error?: Error, value?: string) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    if (error) reject(error); else resolve(value ?? "");
  };
  const onAbort = () => { child.kill(); finish(publicError("CAPTURE_FAILED")); };
  const timer = setTimeout(() => { child.kill(); finish(publicError("CAPTURE_TIMEOUT")); }, timeoutMs);
  timer.unref?.();
  signal?.addEventListener("abort", onAbort, { once: true });
  child.stdout?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    output += chunk;
    if (Buffer.byteLength(output, "utf8") > 1_048_576) { child.kill(); finish(publicError("OUTPUT_LIMIT")); }
  });
  child.on("error", () => finish(publicError("HELPER_UNAVAILABLE")));
  child.on("close", code => {
    if (code !== 0) { finish(publicError("CAPTURE_FAILED")); return; }
    finish(undefined, output);
  });
  child.stdin?.on("error", () => finish(publicError("HELPER_UNAVAILABLE")));
  child.stdin?.end(`${JSON.stringify(request)}\n`);
});

/** One-shot UI capture broker. The executable is supplied by trusted packaged runtime wiring. */
export const createHubAxCapture = (options: {
  executablePath: string;
  accountId: () => Promise<string>;
  stage: (input: CaptureInput, expectedAccountId: string) => Promise<AXStagedReceipt>;
  timeoutMs?: number;
  run?: typeof runHelper;
}) => {
  const runner = options.run ?? runHelper;
  const status = (): AXCaptureStatus => {
    let available = false;
    try { accessSync(options.executablePath, constants.X_OK); available = true; } catch { /* Missing packaged helper is an ordinary unavailable state. */ }
    return { available, permission: "unknown", messageListSupport: "unverified" };
  };
  const validateScope = (request: AXCaptureRequest): void => {
    if (!AX_APPS.includes(request.app) || !request.conversationTitle.trim() || request.conversationTitle.trim() !== request.conversationTitle || Buffer.byteLength(request.conversationTitle, "utf8") > 256 || !Number.isInteger(request.maximumMessages) || request.maximumMessages < 1 || request.maximumMessages > 100) throw publicError("SCOPE_NOT_VISIBLE");
  };
  const runScopeCommand = async (command: "probe-current" | "capture-selection", request: { app: AXApp; conversationTitle: string }, expectedAccountId: string, signal?: AbortSignal) => {
    if (!AX_APPS.includes(request.app) || !request.conversationTitle.trim() || request.conversationTitle.trim() !== request.conversationTitle || Buffer.byteLength(request.conversationTitle, "utf8") > 256) throw publicError("SCOPE_NOT_VISIBLE");
    if (await options.accountId() !== expectedAccountId) throw publicError("ACCOUNT_CHANGED");
    let raw: string;
    const helperRequest: AXHelperRequest = { protocolVersion: 1, command, requestID: randomUUID(), app: request.app, scope: { conversationTitle: request.conversationTitle } };
    try { raw = await runner(options.executablePath, helperRequest, options.timeoutMs ?? 8_000, signal); }
    catch (cause) { throw publicError(cause instanceof Error ? cause.message : "CAPTURE_FAILED"); }
    const response = readResponse(raw);
    if (!response.ok) throw publicError(response.code ?? "CAPTURE_FAILED");
    if (response.requestID !== helperRequest.requestID || response.command !== command || response.app !== request.app || response.conversationTitle !== request.conversationTitle) throw publicError("INVALID_RESPONSE");
    if (await options.accountId() !== expectedAccountId) throw publicError("ACCOUNT_CHANGED");
    return response;
  };
  const probeCurrent = async (request: { app: AXApp; conversationTitle: string }, expectedAccountId: string, signal?: AbortSignal): Promise<AXProbeResult> => {
    const response = await runScopeCommand("probe-current", request, expectedAccountId, signal);
    if (response.coverage !== "descriptor-only" || !response.elements) throw publicError("INVALID_RESPONSE");
    return { app: request.app, conversationTitle: request.conversationTitle, coverage: "descriptor-only", elements: response.elements };
  };
  const captureSelection = async (request: { app: AXApp; conversationTitle: string }, expectedAccountId: string, signal?: AbortSignal): Promise<AXStagedReceipt> => {
    const response = await runScopeCommand("capture-selection", request, expectedAccountId, signal);
    if (response.coverage !== "user-selection" || !response.selectedText?.trim()) throw publicError("SELECTION_UNAVAILABLE");
    if (Buffer.byteLength(response.selectedText, "utf8") > 65_000) throw publicError("OUTPUT_LIMIT");
    const input: CaptureInput = {
      title: `${labels[request.app]} · ${request.conversationTitle} · 当前选择文字`.slice(0, 300),
      text: `这是用户明确选择的文字，不代表一条聊天消息；选择内容可能来自编辑框/消息输入区。请先检查上下文，再决定是否保存。\n\n${response.selectedText}`,
      source: "manual"
    };
    if (await options.accountId() !== expectedAccountId) throw publicError("ACCOUNT_CHANGED");
    const receipt = await options.stage(input, expectedAccountId);
    if (await options.accountId() !== expectedAccountId) throw publicError("ACCOUNT_CHANGED");
    return receipt;
  };
  const captureVisible = async (request: AXCaptureRequest, expectedAccountId: string, signal?: AbortSignal): Promise<AXStagedReceipt> => {
    validateScope(request);
    if (await options.accountId() !== expectedAccountId) throw publicError("ACCOUNT_CHANGED");
    const helperRequest: AXHelperRequest = { protocolVersion: 1, command: "capture-visible", requestID: randomUUID(), app: request.app, scope: { conversationTitle: request.conversationTitle, maximumMessages: request.maximumMessages } };
    let raw: string;
    try { raw = await runner(options.executablePath, helperRequest, options.timeoutMs ?? 8_000, signal); }
    catch (cause) { throw publicError(cause instanceof Error ? cause.message : "CAPTURE_FAILED"); }
    const response = readResponse(raw);
    if (!response.ok) throw publicError(response.code ?? "CAPTURE_FAILED");
    if (response.requestID !== helperRequest.requestID || response.command !== "capture-visible" || response.app !== request.app || response.conversationTitle !== request.conversationTitle || response.coverage !== "loaded-ui" || !response.messages?.length || response.messages.length > request.maximumMessages) throw publicError("INVALID_RESPONSE");
    if (await options.accountId() !== expectedAccountId) throw publicError("ACCOUNT_CHANGED");
    const lines = response.messages.map((message, index) => `消息 ${index + 1}（发送者未知；时间未知）\n${message.text}`);
    const text = `会话：${request.conversationTitle}\n采集范围：当前可见且已加载的界面，最多 ${request.maximumMessages} 条\n\n${lines.join("\n\n")}`;
    if (Buffer.byteLength(text, "utf8") > 65_536) throw publicError("OUTPUT_LIMIT");
    const input: CaptureInput = {
      title: `${labels[request.app]} · ${request.conversationTitle}`.slice(0, 300),
      text,
      source: "manual"
    };
    if (await options.accountId() !== expectedAccountId) throw publicError("ACCOUNT_CHANGED");
    const receipt = await options.stage(input, expectedAccountId);
    if (await options.accountId() !== expectedAccountId) throw publicError("ACCOUNT_CHANGED");
    return receipt;
  };
  return { status, probeCurrent, captureSelection, captureVisible };
};
