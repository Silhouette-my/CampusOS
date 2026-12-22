/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HubInboxState } from "../../../../shared/src/hubInbox";
import type { TodoHubBridge, TodoHubConnectionState, TodoHubPreview, TodoHubPreviewRow } from "../../shared/hubTodoHubBridge";
import { TodoHubImportPanel } from "./TodoHubImportPanel";

afterEach(cleanup);

const paths = { executablePath: "/Users/test/.local/bin/todohub", databasePath: "/Users/test/.local/share/todohub/todohub.db" };
const connection = (accountId: string, configured = true): TodoHubConnectionState => ({
  accountId, connection: configured ? paths : null, suggestedPaths: paths
});
const state = (accountId: string, revision = 1): HubInboxState => ({ version: 1, accountId, revision, records: [], workspaces: [] });
const item = (overrides: Partial<TodoHubPreviewRow> = {}): TodoHubPreviewRow => ({
  key: "dingtalk:chat-1:msg-1", source: "dingtalk", chatId: "chat-1", chatName: "课程通知群",
  chatType: "group", messageId: "msg-1", sender: "老师", messageAt: "2026-10-27T09:00:00+08:00",
  rawDeadline: "10月31日前", score: 2, reasons: ["招募"], needsConfirm: true, llmUsed: false,
  summary: "提交社会实践申请", excerpt: "同学们请于本周五前提交申请表。", status: "open",
  createdAt: "2026-10-27T09:00:01+08:00", updatedAt: "2026-10-27T09:00:01+08:00",
  media: { kind: "file", fileName: "暑期社会实践队伍招募信息汇总表.xlsx", localPath: "/Users/test/Downloads/summary.xlsx" },
  imported: false, recordId: null, changedSinceImport: false, canImport: true, blockedReason: null,
  ...overrides
});
const snapshot = (accountId = "account-a", rows: TodoHubPreviewRow[] = [item()]): TodoHubPreview => ({
  id: "preview-1", accountId, databasePath: paths.databasePath,
  generatedAt: "2026-10-27T09:10:00+08:00", expiresAt: "2026-10-27T09:15:00+08:00", rows
});
const todoBridge = (overrides: Partial<TodoHubBridge> = {}): TodoHubBridge => ({
  load: vi.fn(async () => connection("account-a")),
  configure: vi.fn(async input => connection(input.expectedAccountId)),
  preview: vi.fn(async input => snapshot(input.expectedAccountId)),
  importSelected: vi.fn(async input => ({ state: state(input.expectedAccountId, 2), imported: input.keys.length, skipped: 0 })),
  disconnect: vi.fn(async input => connection(input.expectedAccountId, false)),
  ...overrides
});

describe("TodoHubImportPanel", () => {
  it("offers the detected local database up front and connects only after a click", async () => {
    const bridge = todoBridge({ load: vi.fn(async () => ({ ...connection("account-a", false), suggestedAvailable: true })) });
    render(<TodoHubImportPanel bridge={bridge} accountId="account-a" onImported={vi.fn()} />);
    const connect = await screen.findByRole("button", { name: "连接本地 TodoHub" });
    expect(screen.getByText("已找到本地 TodoHub")).toBeTruthy();
    expect(screen.getByText(paths.databasePath)).toBeTruthy();
    expect(bridge.configure).not.toHaveBeenCalled();
    expect(bridge.preview).not.toHaveBeenCalled();
    fireEvent.click(connect);
    await waitFor(() => expect(bridge.configure).toHaveBeenCalledWith({ ...paths, expectedAccountId: "account-a" }));
    expect(await screen.findByText("本地候选库已连接")).toBeTruthy();
    expect(bridge.preview).not.toHaveBeenCalled();
    expect(bridge.importSelected).not.toHaveBeenCalled();
  });

  it("saves connection settings explicitly, previews after refresh, then imports selected records into Inbox only", async () => {
    const bridge = todoBridge();
    const onImported = vi.fn();
    render(<TodoHubImportPanel bridge={bridge} accountId="account-a" onImported={onImported} />);

    expect(await screen.findByRole("button", { name: "读取候选预览" })).toHaveProperty("disabled", false);
    fireEvent.change(screen.getByLabelText("todohub 命令路径"), { target: { value: "/Users/test/.local/bin/todohub" } });
    fireEvent.change(screen.getByLabelText("todohub 候选库路径"), { target: { value: "/Users/test/.local/share/todohub/todohub.db" } });
    fireEvent.click(screen.getByRole("button", { name: "保存连接" }));
    await waitFor(() => expect(bridge.configure).toHaveBeenCalledWith({ ...paths, expectedAccountId: "account-a" }));

    fireEvent.click(screen.getByRole("button", { name: "读取候选预览" }));
    expect(await screen.findByText("提交社会实践申请")).toBeTruthy();
    expect(screen.getByText(/10月31日前.*精度\/时区未验证/)).toBeTruthy();
    expect(screen.getByText(/附件：暑期社会实践队伍招募信息汇总表\.xlsx/)).toBeTruthy();
    const sourceDetails = screen.getByText("来源详情").closest("details");
    expect(sourceDetails?.open).toBe(false);
    fireEvent.click(screen.getByText("来源详情"));
    expect(sourceDetails?.open).toBe(true);
    expect(screen.getByText(/本地附件路径（不打开文件）：\/Users\/test\/Downloads\/summary\.xlsx/)).toBeTruthy();
    expect(bridge.importSelected).not.toHaveBeenCalled();
    expect(onImported).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("选择候选：提交社会实践申请"));
    fireEvent.click(screen.getByRole("button", { name: "确认导入入箱（1）" }));
    await waitFor(() => expect(bridge.importSelected).toHaveBeenCalledWith({
      expectedAccountId: "account-a", previewId: "preview-1", keys: ["dingtalk:chat-1:msg-1"]
    }));
    expect(onImported).toHaveBeenCalledWith(state("account-a", 2));
    expect(await screen.findByText(/已导入 1 条候选/)).toBeTruthy();
    expect(bridge.disconnect).not.toHaveBeenCalled();
  });

  it("keeps completed, ignored, blocked and already-imported rows unselectable", async () => {
    const rows = [
      item(),
      item({ key: "wechat:chat-2:msg-2", source: "wechat", summary: "上游已完成", status: "done" }),
      item({ key: "qq:chat-3:msg-3", source: "qq", summary: "上游已忽略", status: "ignored" }),
      item({ key: "dingtalk:chat-4:msg-4", summary: "已导入项目", imported: true, recordId: "record-4", canImport: false }),
      item({ key: "wechat:chat-5:msg-5", source: "wechat", summary: "原文不可用", canImport: false, blockedReason: "上游没有原文片段" })
    ];
    const bridge = todoBridge({ preview: vi.fn(async input => snapshot(input.expectedAccountId, rows)) });
    render(<TodoHubImportPanel bridge={bridge} accountId="account-a" onImported={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "读取候选预览" }));
    await screen.findByText("上游已完成");

    const all = screen.getByLabelText("TodoHub来源状态筛选");
    fireEvent.change(all, { target: { value: "all" } });
    expect(screen.getByLabelText("选择候选：上游已完成")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("选择候选：上游已忽略")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("选择候选：已导入项目")).toHaveProperty("disabled", true);
    expect(screen.getByLabelText("选择候选：原文不可用")).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "确认导入入箱（0）" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByLabelText("选择候选：提交社会实践申请"));
    expect(screen.getByRole("button", { name: "确认导入入箱（1）" })).toHaveProperty("disabled", false);
  });

  it("drops an in-flight preview when the CampusOS account changes", async () => {
    let finish!: (result: TodoHubPreview) => void;
    const bridge = todoBridge({
      load: vi.fn().mockResolvedValueOnce(connection("account-a")).mockResolvedValueOnce(connection("account-b")),
      preview: vi.fn(() => new Promise<TodoHubPreview>(resolve => { finish = resolve; }))
    });
    const onImported = vi.fn();
    const { rerender } = render(<TodoHubImportPanel bridge={bridge} accountId="account-a" onImported={onImported} />);
    fireEvent.click(await screen.findByRole("button", { name: "读取候选预览" }));
    await waitFor(() => expect(bridge.preview).toHaveBeenCalledOnce());
    rerender(<TodoHubImportPanel bridge={bridge} accountId="account-b" onImported={onImported} />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledTimes(2));
    await act(async () => { finish(snapshot("account-a", [item({ summary: "账号A的私有候选" })])); });
    expect(screen.queryByText("账号A的私有候选")).toBeNull();
    expect(screen.getByRole("button", { name: "读取候选预览" })).toHaveProperty("disabled", false);
    expect(onImported).not.toHaveBeenCalled();
  });

  it("does not apply a late configure response after an A→B→A account switch", async () => {
    let finishConfigure!: (value: TodoHubConnectionState) => void;
    const bridge = todoBridge({
      load: vi.fn().mockResolvedValueOnce(connection("account-a")).mockResolvedValueOnce(connection("account-b")).mockResolvedValueOnce(connection("account-a")),
      configure: vi.fn(() => new Promise<TodoHubConnectionState>(resolve => { finishConfigure = resolve; }))
    });
    const props = { bridge, onImported: vi.fn() };
    const { rerender } = render(<TodoHubImportPanel {...props} accountId="account-a" />);
    await waitFor(() => expect((screen.getByRole("button", { name: "保存连接" }) as HTMLButtonElement).disabled).toBe(false));
    const commandPath = screen.getByLabelText("todohub 命令路径");
    fireEvent.change(commandPath, { target: { value: "/alternate/a/todohub" } });
    fireEvent.click(screen.getByRole("button", { name: "保存连接" }));
    await waitFor(() => expect(bridge.configure).toHaveBeenCalledOnce());

    rerender(<TodoHubImportPanel {...props} accountId="account-b" />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledTimes(2));
    rerender(<TodoHubImportPanel {...props} accountId="account-a" />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledTimes(3));
    await act(async () => {
      finishConfigure({ accountId: "account-a", connection: { ...paths, executablePath: "/alternate/a/todohub" }, suggestedPaths: paths });
    });
    expect((screen.getByLabelText("todohub 命令路径") as HTMLInputElement).value).toBe(paths.executablePath);
  });

  it("lets the user disconnect during preview and drops the cancelled snapshot result", async () => {
    let finishPreview!: (value: TodoHubPreview) => void;
    const bridge = todoBridge({
      preview: vi.fn(() => new Promise<TodoHubPreview>(resolve => { finishPreview = resolve; })),
      disconnect: vi.fn(async input => connection(input.expectedAccountId, false))
    });
    render(<TodoHubImportPanel bridge={bridge} accountId="account-a" onImported={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "读取候选预览" }));
    await waitFor(() => expect(bridge.preview).toHaveBeenCalledOnce());
    const disconnect = screen.getByRole("button", { name: "断开连接" }) as HTMLButtonElement;
    expect(disconnect.disabled).toBe(false);
    fireEvent.click(disconnect);
    await waitFor(() => expect(bridge.disconnect).toHaveBeenCalledWith({ expectedAccountId: "account-a" }));
    expect(await screen.findByText("连接已断开；已导入入箱记录保留，之后不会自动重新出现为新候选。"));
    await act(async () => { finishPreview(snapshot("account-a", [item({ summary: "已取消的私有预览" })])); });
    expect(screen.queryByText("已取消的私有预览")).toBeNull();
    expect(screen.queryByRole("button", { name: "确认导入入箱（1）" })).toBeNull();
  });

  it("does not publish a late import after an A→B→A account switch", async () => {
    let finishImport!: (value: { state: HubInboxState; imported: number; skipped: number }) => void;
    const bridge = todoBridge({
      load: vi.fn().mockResolvedValueOnce(connection("account-a")).mockResolvedValueOnce(connection("account-b")).mockResolvedValueOnce(connection("account-a")),
      importSelected: vi.fn(() => new Promise<{ state: HubInboxState; imported: number; skipped: number }>(resolve => { finishImport = resolve; }))
    });
    const onImported = vi.fn();
    const props = { bridge, onImported };
    const { rerender } = render(<TodoHubImportPanel {...props} accountId="account-a" />);
    fireEvent.click(await screen.findByRole("button", { name: "读取候选预览" }));
    fireEvent.click(await screen.findByLabelText("选择候选：提交社会实践申请"));
    fireEvent.click(screen.getByRole("button", { name: "确认导入入箱（1）" }));
    await waitFor(() => expect(bridge.importSelected).toHaveBeenCalledOnce());
    rerender(<TodoHubImportPanel {...props} accountId="account-b" />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledTimes(2));
    rerender(<TodoHubImportPanel {...props} accountId="account-a" />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledTimes(3));
    await act(async () => { finishImport({ state: state("account-a", 2), imported: 1, skipped: 0 }); });
    expect(onImported).not.toHaveBeenCalled();
    expect(screen.queryByText(/已导入 1 条候选/)).toBeNull();
  });
});
