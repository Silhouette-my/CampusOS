/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import type { AiAssistantExtractionResult, HubProjection } from "@campusos/shared";
import type { CaptureInput, CapturePreview, HubInboxState } from "../../../../shared/src/hubInbox";
import type { HubInboxBridge } from "../../shared/hubInboxBridge";
import type { TodoHubBridge } from "../../shared/hubTodoHubBridge";
import type { AiAssistantBridge } from "../../shared/assistantBridge";
import { InboxPanel } from "./InboxPanel";
import { proposeInboxCandidates } from "../../../../shared/src/hubInboxCandidates";

afterEach(cleanup);

const openCapture = (): void => { fireEvent.click(screen.getByText("主动捕获与 AI 审核")); };
const openWorkspaceSettings = (): void => { fireEvent.click(screen.getByText("工作空间与原文清理")); };
const openRecordDetails = (title: string): void => {
  const row = screen.getByText(title, { exact: true }).closest("li");
  if (!row) throw new Error(`Record row not found: ${title}`);
  fireEvent.click(within(row).getByText("查看原文与处理详情"));
};

const emptyInbox = (): HubInboxState => ({ version: 1, accountId: "account-a", revision: 0, records: [], workspaces: [] });
const preview = (input: CaptureInput): CapturePreview => ({
  ...input, proposedDueAt: null, evidence: null, warnings: ["时间含义未知；不会猜测截止时间。"]
});
const inboxBridge = (overrides: Partial<HubInboxBridge> = {}): HubInboxBridge => ({
  pending: vi.fn(async () => null),
  reviewPending: vi.fn(async () => { throw new Error("No pending fixture"); }),
  discardPending: vi.fn(async () => undefined),
  onPendingChanged: vi.fn(() => () => undefined),
  load: vi.fn(async () => emptyInbox()),
  preview: vi.fn(async input => preview(input)),
  mutate: vi.fn(async () => emptyInbox()),
  schedule: vi.fn(async () => emptyInbox()),
  adoptCandidate: vi.fn(async () => emptyInbox()),
  importFile: vi.fn(async () => null),
  cachedNews: vi.fn(async () => [{
    id: "cached-news-1", title: "缓存资讯标题", summary: "缓存正文不应进入 AI 请求", url: "https://student:source-secret@portal.example.edu/news?token=private"
  }]),
  ...overrides
});

const extractedField = <T,>(value: T, evidenceText: string | null = null) => ({
  value, confidence: "high" as const, source: "explicit" as const,
  evidence: evidenceText ? { start: 0, end: evidenceText.length, text: evidenceText } : null,
  needsConfirmation: true
});
const extraction = (sourceText: string): AiAssistantExtractionResult => ({
  intent: "general", sourceText, source: { app: "manual", sentAt: null }, schemaVersion: 3,
  promptVersion: "synthetic-test", intents: [{
    id: "candidate-1", intent: "create", kind: "deadline",
    title: extractedField("候选事项", "候选事项"),
    description: extractedField("只展示，不自动保存"),
    deadlineAt: extractedField<string | null>(null),
    startAt: extractedField<string | null>(null), endAt: extractedField<string | null>(null),
    durationMinutes: extractedField<number | null>(null), location: extractedField<string | null>(null),
    courseName: extractedField<string | null>(null), confidence: "medium", missingFields: ["deadlineAt"],
    warnings: ["请人工确认"], fingerprint: "synthetic-candidate"
  }], unresolvedQuestions: []
});
const assistantBridge = (parseMessage = vi.fn(async (input: { text: string }) => extraction(input.text))): AiAssistantBridge => ({
  parseMessage
} as unknown as AiAssistantBridge);

const courseProjection: HubProjection = {
  accountId: "account-a", coverage: "unknown", sources: [], warnings: [], pendingChanges: [],
  items: [{
    id: "hub-course-item", source: { connector: "fixture", scope: "course:secret-course", sourceId: "source-id" },
    assignment: { title: "CACHE_ONLY_COURSE_ASSIGNMENT", courseName: "CACHE_ONLY_COURSE_NAME", dueAt: null },
    workState: "not_started", submissionEvidence: null,
    sourceObservation: { observedAt: null, rawStatus: null, submissionStatus: "unknown" },
    label: "CACHE_ONLY_COURSE_NAME: CACHE_ONLY_COURSE_ASSIGNMENT", shouldRemind: true,
    linkedItemIds: ["hub-course-item"], linkedItems: [], submissionConflict: false
  }]
};

describe("InboxPanel capture and AI consent", () => {
  it("saves only explicitly accepted AI create proposals into protected Inbox before any task creation", async () => {
    const bridge = inboxBridge();
    const raw = "候选事项：实验报告，周五交";
    const result = extraction(raw);
    result.intents.push({ ...result.intents[0]!, id: "cancel-existing", intent: "cancel", title: extractedField("取消已有事项") });
    const assistant = assistantBridge(vi.fn(async () => result));
    render(<InboxPanel bridge={bridge} hub={courseProjection} assistant={assistant} />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledOnce());
    openCapture();
    fireEvent.change(screen.getByLabelText("捕获标题"), { target: { value: "课程通知" } });
    fireEvent.change(screen.getByLabelText("捕获原文"), { target: { value: raw } });
    fireEvent.click(screen.getByLabelText(/允许把当前这段原文/));
    fireEvent.click(screen.getByRole("button", { name: "仅审核当前原文" }));
    const save = await screen.findByRole("button", { name: "保存新建候选到入箱" });
    expect(bridge.mutate).not.toHaveBeenCalled();
    expect(bridge.adoptCandidate).not.toHaveBeenCalled();
    fireEvent.click(save);
    await waitFor(() => expect(bridge.mutate).toHaveBeenCalledOnce());
    expect(bridge.mutate).toHaveBeenCalledWith({
      kind: "confirm", expectedAccountId: "account-a", input: { title: "课程通知", text: raw, source: "manual" },
      candidates: [expect.objectContaining({ title: "候选事项", startAt: null, endAt: null, evidence: { start: 0, end: 4, text: "候选事项" } })]
    });
    expect(bridge.schedule).not.toHaveBeenCalled();
    expect(bridge.adoptCandidate).not.toHaveBeenCalled();
  });

  it("does not offer to turn AI update/cancel suggestions into new tasks", async () => {
    const bridge = inboxBridge();
    const result = extraction("取消报告提醒");
    result.intents[0]!.intent = "cancel";
    render(<InboxPanel bridge={bridge} hub={courseProjection} assistant={assistantBridge(vi.fn(async () => result))} />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledOnce());
    openCapture();
    fireEvent.change(screen.getByLabelText("捕获标题"), { target: { value: "调整通知" } });
    fireEvent.change(screen.getByLabelText("捕获原文"), { target: { value: result.sourceText } });
    fireEvent.click(screen.getByLabelText(/允许把当前这段原文/));
    fireEvent.click(screen.getByRole("button", { name: "仅审核当前原文" }));
    expect(await screen.findByRole("button", { name: "保存新建候选到入箱" })).toHaveProperty("disabled", true);
    expect(bridge.mutate).not.toHaveBeenCalled();
    expect(bridge.adoptCandidate).not.toHaveBeenCalled();
  });

  it("does not publish an AI reply after the selected account changes", async () => {
    let finish!: (value: AiAssistantExtractionResult) => void;
    const assistant = assistantBridge(vi.fn(() => new Promise<AiAssistantExtractionResult>(resolve => { finish = resolve; })));
    const api = inboxBridge();
    const { rerender } = render(<InboxPanel bridge={api} hub={courseProjection} assistant={assistant} />);
    await waitFor(() => expect(api.load).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("捕获原文"), { target: { value: "账号 A 的内容" } });
    fireEvent.click(screen.getByLabelText(/允许把当前这段原文/));
    fireEvent.click(screen.getByRole("button", { name: "仅审核当前原文" }));
    rerender(<InboxPanel bridge={api} hub={{ ...courseProjection, accountId: "account-b" }} assistant={assistant} />);
    await act(async () => { finish(extraction("账号 A 的内容")); });
    expect(screen.queryByText("候选事项")).toBeNull();
  });

  it("loads browser handoff only on request, preserves the source, and saves only after confirmation", async () => {
    const pending = { id: "draft-1", accountId: "account-a", title: "pta 页面选文", expiresAt: "2026-10-15T10:05:00Z" };
    const input = { title: pending.title, text: "合成浏览器选文", source: "manual" as const, sourceRef: "https://synthetic.example/course/1" };
    const api = inboxBridge({ pending: vi.fn().mockResolvedValueOnce(pending).mockResolvedValue(null), reviewPending: vi.fn(async () => preview(input)) });
    const assistant = assistantBridge();
    render(<InboxPanel bridge={api} assistant={assistant} />);
    const card = await screen.findByLabelText("外部待审核内容");
    expect((screen.getByLabelText("捕获原文") as HTMLTextAreaElement).value).toBe("");
    expect(api.reviewPending).not.toHaveBeenCalled();
    expect(api.mutate).not.toHaveBeenCalled();
    fireEvent.click(within(card).getByRole("button", { name: "载入并预览待审核内容" }));
    await screen.findByRole("button", { name: "确认保存到入箱" });
    expect(api.reviewPending).toHaveBeenCalledWith({ id: pending.id, expectedAccountId: pending.accountId });
    expect((screen.getByLabelText("捕获原文") as HTMLTextAreaElement).value).toBe(input.text);
    expect(api.mutate).not.toHaveBeenCalled();
    expect(assistant.parseMessage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认保存到入箱" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({ kind: "confirm", expectedAccountId: "account-a", input }));
  });

  it("protects an existing draft and preserves it when an account-bound handoff is rejected", async () => {
    const pending = { id: "draft-1", accountId: "account-a", title: "pta 页面选文", expiresAt: "2026-10-15T10:05:00Z" };
    const api = inboxBridge({ pending: vi.fn().mockResolvedValueOnce(pending).mockResolvedValue(null), reviewPending: vi.fn(async () => { throw new Error("ACCOUNT_CHANGED"); }) });
    render(<InboxPanel bridge={api} />);
    const card = await screen.findByLabelText("外部待审核内容");
    fireEvent.change(screen.getByLabelText("捕获原文"), { target: { value: "保留我的草稿" } });
    const load = within(card).getByRole("button", { name: "载入并预览待审核内容" }) as HTMLButtonElement;
    expect(load.disabled).toBe(true);
    fireEvent.click(within(card).getByLabelText("载入时替换当前未保存的草稿"));
    fireEvent.click(load);
    expect((await screen.findByRole("alert")).textContent).toContain("ACCOUNT_CHANGED");
    expect((screen.getByLabelText("捕获原文") as HTMLTextAreaElement).value).toBe("保留我的草稿");
    expect(api.mutate).not.toHaveBeenCalled();
  });

  it("clears a reviewed browser draft when the selected account changes", async () => {
    const pending = { id: "draft-1", accountId: "account-a", title: "pta 页面选文", expiresAt: "2026-10-15T10:05:00Z" };
    const api = inboxBridge({ pending: vi.fn().mockResolvedValueOnce(pending).mockResolvedValue(null), reviewPending: vi.fn(async () => preview({ title: pending.title, text: "账号 A 的合成选文", source: "manual" })) });
    const { rerender } = render(<InboxPanel bridge={api} hub={courseProjection} />);
    const card = await screen.findByLabelText("外部待审核内容");
    await waitFor(() => expect((within(card).getByRole("button", { name: "载入并预览待审核内容" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(card).getByRole("button", { name: "载入并预览待审核内容" }));
    await screen.findByRole("button", { name: "确认保存到入箱" });
    rerender(<InboxPanel bridge={api} hub={{ ...courseProjection, accountId: "account-b" }} />);
    await waitFor(() => expect((screen.getByLabelText("捕获原文") as HTMLTextAreaElement).value).toBe(""));
    expect(screen.queryByRole("button", { name: "确认保存到入箱" })).toBeNull();
    expect(api.mutate).not.toHaveBeenCalled();
  });

  it("previews processed cleanup without mutation and rejects a preview invalidated by refresh", async () => {
    const state: HubInboxState = { ...emptyInbox(), revision: 3, records: [{ ...preview({ text: "合成原文", title: "已完成记录", source: "manual" }), id: "record-1", capturedAt: "2026-10-15T00:00:00Z", processed: true, workspaceId: null, linkedItemId: null, scheduledTaskId: "task-1" }] };
    const bridge = inboxBridge({ load: vi.fn(async () => state) });
    render(<InboxPanel bridge={bridge} />);
    openWorkspaceSettings();
    fireEvent.change(screen.getByLabelText("入箱记录状态"), { target: { value: "processed" } });
    await screen.findByText("已完成记录");
    fireEvent.click(screen.getByRole("button", { name: "预览清理已处理记录" }));
    const confirm = screen.getByRole("region", { name: "入箱管理确认" });
    expect(within(confirm).getByText(/其中 1 条已有日程/)).toBeTruthy();
    expect(bridge.mutate).not.toHaveBeenCalled();
    vi.mocked(bridge.load).mockResolvedValueOnce({ ...state, revision: 4 });
    fireEvent.click(screen.getByRole("button", { name: "刷新入箱" }));
    await screen.findByText("记录已变化，请取消后重新预览。");
    expect((within(confirm).getByRole("button", { name: "确认删除这些已处理记录" }) as HTMLButtonElement).disabled).toBe(true);
    expect(bridge.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消管理操作" }));
    fireEvent.click(screen.getByRole("button", { name: "预览清理已处理记录" }));
    fireEvent.click(screen.getByRole("button", { name: "确认删除这些已处理记录" }));
    await waitFor(() => expect(bridge.mutate).toHaveBeenCalledWith({ kind: "cleanup-processed", workspaceId: null, expectedRevision: 4, expectedAccountId: "account-a" }));
    expect(bridge.schedule).not.toHaveBeenCalled();
  });

  it("shows unprocessed records first, restores processed records on demand, and keeps source text in per-record details", async () => {
    const open = { ...preview({ text: "新原文", title: "待处理记录", source: "manual" as const }), id: "open-record", capturedAt: "2026-10-27T00:00:00Z", processed: false, workspaceId: null, linkedItemId: null, scheduledTaskId: null };
    const done = { ...preview({ text: "已核对原文", title: "已处理记录", source: "manual" as const }), id: "done-record", capturedAt: "2026-10-26T00:00:00Z", processed: true, workspaceId: null, linkedItemId: null, scheduledTaskId: null };
    let latest: HubInboxState = { ...emptyInbox(), records: [done, open] };
    const bridge = inboxBridge({
      load: vi.fn(async () => latest),
      mutate: vi.fn(async action => {
        if (action.kind === "process" && action.id === open.id) latest = { ...latest, revision: latest.revision + 1, records: [done, { ...open, processed: action.processed }] };
        return latest;
      })
    });
    render(<InboxPanel bridge={bridge} />);
    await screen.findByText(open.title);
    expect(screen.queryByText(done.title)).toBeNull();
    expect(screen.getByRole("button", { name: "标记已处理" })).toBeTruthy();
    const openRow = screen.getByText(open.title, { exact: true }).closest("li");
    expect(within(openRow!).getByText("查看原文与处理详情").closest("details")?.open).toBe(false);
    fireEvent.change(screen.getByLabelText("入箱记录状态"), { target: { value: "processed" } });
    expect(await screen.findByText(done.title)).toBeTruthy();
    expect(screen.queryByText(open.title)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "恢复未处理" }));
    await waitFor(() => expect(screen.queryByText(open.title)).toBeNull());
    fireEvent.change(screen.getByLabelText("入箱记录状态"), { target: { value: "open" } });
    const restored = await screen.findByText(open.title, { exact: true });
    expect(within(restored.closest("li")!).getByRole("button", { name: "标记已处理" })).toBeTruthy();
  });

  it("requires confirmation before deleting an Inbox record and keeps the original when cancelled", async () => {
    const record = { ...preview({ text: "需要保留的原文", title: "可删除记录", source: "manual" as const }), id: "record-delete", capturedAt: "2026-10-27T00:00:00Z", processed: false, workspaceId: null, linkedItemId: null, scheduledTaskId: null };
    const bridge = inboxBridge({ load: vi.fn(async () => ({ ...emptyInbox(), records: [record] })) });
    render(<InboxPanel bridge={bridge} />);
    const row = (await screen.findByText(record.title, { exact: true })).closest("li");
    if (!row) throw new Error("Inbox row not found");
    fireEvent.click(within(row).getByRole("button", { name: "删除入箱原文…" }));
    expect(bridge.mutate).not.toHaveBeenCalled();
    expect(within(row).getByText(/已生成的日程和关联事项会保留/)).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "取消" }));
    expect(bridge.mutate).not.toHaveBeenCalled();
    expect(within(row).getByText(record.title)).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "删除入箱原文…" }));
    fireEvent.click(within(row).getByRole("button", { name: "确认删除原文" }));
    await waitFor(() => expect(bridge.mutate).toHaveBeenCalledWith({ kind: "delete", id: record.id }));
  });

  it("preserves an open candidate editor across explicit processing and filter changes", async () => {
    const input = { title: "课程通知", text: "交报告\n提交实验记录", source: "manual" as const };
    const candidates = proposeInboxCandidates(input).map((candidate, index) => ({ ...candidate, id: `candidate-${index + 1}`, scheduledTaskId: null }));
    const record = { ...preview(input), id: "candidate-record", capturedAt: "2026-10-27T00:00:00Z", processed: false, workspaceId: null, linkedItemId: null, scheduledTaskId: null, candidates };
    let latest: HubInboxState = { ...emptyInbox(), revision: 1, records: [record] };
    const bridge = inboxBridge({
      load: vi.fn(async () => latest),
      adoptCandidate: vi.fn(async ({ candidateId }: { candidateId: string }) => {
        latest = {
          ...latest,
          revision: latest.revision + 1,
          records: latest.records.map(item => item.id !== record.id ? item : {
            ...item,
            processed: item.processed,
            candidates: item.candidates?.map(candidate => candidate.id === candidateId ? { ...candidate, scheduledTaskId: "task-adopted" } : candidate)
          })
        };
        return latest;
      }),
      mutate: vi.fn(async action => {
        if (action.kind === "process" && action.id === record.id) {
          latest = { ...latest, revision: latest.revision + 1, records: latest.records.map(item => item.id === record.id ? { ...item, processed: action.processed } : item) };
        }
        return latest;
      })
    });
    render(<InboxPanel bridge={bridge} />);
    const row = (await screen.findByText(input.title, { exact: true })).closest("li");
    if (!row) throw new Error("Inbox record row not found");
    fireEvent.click(within(row).getByText("查看原文与处理详情"));
    fireEvent.click(within(row).getByRole("button", { name: "整理为待办（2）" }));

    fireEvent.change(screen.getByLabelText("交报告 的计划开始"), { target: { value: "2026-10-28T09:00" } });
    fireEvent.change(screen.getByLabelText("交报告 的计划结束"), { target: { value: "2026-10-28T11:00" } });
    fireEvent.change(screen.getByLabelText("交报告 的事项标题"), { target: { value: "第一条已确认" } });
    fireEvent.change(screen.getByLabelText("提交实验记录 的事项标题"), { target: { value: "第二条未保存草稿" } });
    fireEvent.change(screen.getByLabelText("提交实验记录 的课程"), { target: { value: "秋季课程草稿" } });
    fireEvent.click(within(screen.getByRole("region", { name: "交报告 候选" })).getByRole("button", { name: "确认加入待办" }));

    await waitFor(() => expect(bridge.adoptCandidate).toHaveBeenCalledOnce());
    expect(latest.records[0]?.processed).toBe(false);
    expect(latest.records[0]?.candidates?.every(candidate => candidate.scheduledTaskId !== null)).toBe(false);
    fireEvent.click(within(row).getByRole("button", { name: "标记已处理" }));
    await waitFor(() => expect(bridge.mutate).toHaveBeenCalledWith({ kind: "process", id: record.id, processed: true }));
    expect(row).not.toBeVisible();
    expect(latest.records[0]?.processed).toBe(true);
    fireEvent.change(screen.getByLabelText("入箱记录状态"), { target: { value: "processed" } });

    expect(await screen.findByLabelText("提交实验记录 的事项标题")).toHaveProperty("value", "第二条未保存草稿");
    expect(screen.getByLabelText("提交实验记录 的课程")).toHaveProperty("value", "秋季课程草稿");
  });

  it("counts candidate-created tasks when previewing evidence cleanup and prevents rescheduling the whole record", async () => {
    const input = { text: "已确认的实验报告", title: "合成通知记录", source: "manual" as const };
    const state: HubInboxState = { ...emptyInbox(), revision: 2, records: [{ ...preview(input), id: "record-candidates", capturedAt: "2026-10-25T00:00:00Z", processed: true, workspaceId: null, linkedItemId: null, scheduledTaskId: null,
      candidates: [{ ...proposeInboxCandidates(input)[0]!, id: "candidate-1", scheduledTaskId: "task-1" }]
    }] };
    const bridge = inboxBridge({ load: vi.fn(async () => state) });
    render(<InboxPanel bridge={bridge} />);
    openWorkspaceSettings();
    fireEvent.change(screen.getByLabelText("入箱记录状态"), { target: { value: "processed" } });
    await screen.findByText(input.title);
    openRecordDetails(input.title);
    expect(screen.getByRole("button", { name: "确认日程时间…" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "预览清理已处理记录" }));
    expect(within(screen.getByRole("region", { name: "入箱管理确认" })).getByText(/其中 1 条已有日程/)).toBeTruthy();
    expect(bridge.mutate).not.toHaveBeenCalled();
  });

  it("requires confirmation to remove a workspace and returns to all records after removal", async () => {
    const record = { ...preview({ text: "保留原文", title: "保留记录", source: "manual" }), id: "record-1", capturedAt: "2026-10-15T00:00:00Z", processed: false, workspaceId: "workspace-1", linkedItemId: null, scheduledTaskId: null };
    const state: HubInboxState = { ...emptyInbox(), revision: 2, records: [record], workspaces: [{ id: "workspace-1", name: "项目", kind: "project", itemIds: [] }] };
    const bridge = inboxBridge({ load: vi.fn(async () => state), mutate: vi.fn(async () => ({ ...state, revision: 3, workspaces: [], records: [{ ...record, workspaceId: null }] })) });
    render(<InboxPanel bridge={bridge} />);
    openWorkspaceSettings();
    await screen.findByText("保留记录");
    fireEvent.change(screen.getByLabelText("入箱工作空间"), { target: { value: "workspace-1" } });
    fireEvent.click(screen.getByRole("button", { name: "预览移除工作空间" }));
    expect(bridge.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认移除工作空间" }));
    await waitFor(() => expect(bridge.mutate).toHaveBeenCalledWith({ kind: "workspace-delete", workspaceId: "workspace-1", expectedRevision: 2, expectedAccountId: "account-a" }));
    await waitFor(() => expect((screen.getByLabelText("入箱工作空间") as HTMLSelectElement).value).toBe(""));
    expect(screen.getByText("保留原文")).toBeTruthy();
  });
  it("previews without mutating Inbox state until the user explicitly confirms", async () => {
    const bridge = inboxBridge();
    render(<InboxPanel bridge={bridge} />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledTimes(1));
    openCapture();
    fireEvent.change(screen.getByLabelText("捕获标题"), { target: { value: "物理报告" } });
    fireEvent.change(screen.getByLabelText("原文"), { target: { value: "请在周五前完成报告" } });

    fireEvent.click(screen.getByRole("button", { name: "预览候选" }));
    expect((await screen.findByRole("status")).textContent).toContain("时间含义未知");
    expect(bridge.preview).toHaveBeenCalledWith({ title: "物理报告", text: "请在周五前完成报告", source: "manual" });
    expect(bridge.mutate).not.toHaveBeenCalled();
    expect(bridge.schedule).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "确认保存到入箱" }));
    await waitFor(() => expect(bridge.mutate).toHaveBeenCalledWith({ kind: "confirm", expectedAccountId: "account-a", input: {
      title: "物理报告", text: "请在周五前完成报告", source: "manual"
    } }));
    expect(bridge.schedule).not.toHaveBeenCalled();
  });

  it("requires per-input consent, sends only current text, and displays candidates without scheduling", async () => {
    const bridge = inboxBridge();
    const assistant = assistantBridge();
    render(<InboxPanel bridge={bridge} hub={courseProjection} assistant={assistant} />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledTimes(1));
    openCapture();
    fireEvent.click(screen.getByRole("button", { name: "查看已缓存资讯" }));
    expect(await screen.findByText("缓存资讯标题")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("捕获标题"), { target: { value: "本次手动内容" } });
    const currentText = "请安排本周的实验报告，不包含课程缓存或来源凭据。";
    fireEvent.change(screen.getByLabelText("原文"), { target: { value: currentText } });

    const analyze = screen.getByRole("button", { name: "仅审核当前原文" }) as HTMLButtonElement;
    expect(analyze.disabled).toBe(true);
    fireEvent.click(analyze);
    expect(assistant.parseMessage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("允许把当前这段原文发送给已配置的 AI 服务进行候选审核"));
    expect(analyze.disabled).toBe(false);
    fireEvent.click(analyze);
    await waitFor(() => expect(assistant.parseMessage).toHaveBeenCalledTimes(1));
    expect(assistant.parseMessage).toHaveBeenCalledWith(expect.objectContaining({
      text: currentText, courseNames: [], mode: "extract", source: { app: "manual" }
    }));
    const sent = JSON.stringify(vi.mocked(assistant.parseMessage).mock.calls[0]?.[0]);
    expect(sent).not.toContain("缓存资讯标题");
    expect(sent).not.toContain("缓存正文不应进入 AI 请求");
    expect(sent).not.toContain("source-secret");
    expect(sent).not.toContain("token=private");
    expect(sent).not.toContain("CACHE_ONLY_COURSE");
    expect(await screen.findByText("候选事项")).toBeTruthy();
    expect(bridge.mutate).not.toHaveBeenCalled();
    expect(bridge.schedule).not.toHaveBeenCalled();
  });

  it("clears preview, AI consent, and displayed candidates when the input changes", async () => {
    const bridge = inboxBridge();
    const assistant = assistantBridge();
    render(<InboxPanel bridge={bridge} assistant={assistant} />);
    await waitFor(() => expect(bridge.load).toHaveBeenCalledTimes(1));
    openCapture();
    fireEvent.change(screen.getByLabelText("捕获标题"), { target: { value: "报告" } });
    fireEvent.change(screen.getByLabelText("原文"), { target: { value: "原始内容" } });
    fireEvent.click(screen.getByRole("button", { name: "预览候选" }));
    expect(await screen.findByRole("status")).toBeTruthy();

    fireEvent.click(screen.getByLabelText("允许把当前这段原文发送给已配置的 AI 服务进行候选审核"));
    fireEvent.click(screen.getByRole("button", { name: "仅审核当前原文" }));
    expect(await screen.findByText("候选事项")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("原文"), { target: { value: "编辑后的另一段内容" } });
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect((screen.getByLabelText("允许把当前这段原文发送给已配置的 AI 服务进行候选审核") as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText("候选事项")).toBeNull();
    expect((screen.getByRole("button", { name: "仅审核当前原文" }) as HTMLButtonElement).disabled).toBe(true);
    expect(bridge.mutate).not.toHaveBeenCalled();
    expect(bridge.schedule).not.toHaveBeenCalled();
  });

  it("keeps a manual draft intact while a TodoHub snapshot is previewed", async () => {
    const expected = emptyInbox();
    const todoHub: TodoHubBridge = {
      load: vi.fn(async () => ({ accountId: "account-a", connection: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" }, suggestedPaths: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" } })),
      configure: vi.fn(async () => ({ accountId: "account-a", connection: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" }, suggestedPaths: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" } })),
      preview: vi.fn(async () => ({ id: "synthetic-preview", accountId: "account-a", databasePath: "/synthetic/todohub.db", generatedAt: "2026-10-27T09:00:00+08:00", expiresAt: "2026-10-27T09:05:00+08:00", rows: [] })),
      importSelected: vi.fn(async () => ({ state: expected, imported: 0, skipped: 0 })),
      disconnect: vi.fn(async () => ({ accountId: "account-a", connection: null, suggestedPaths: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" } }))
    };
    const bridge = inboxBridge({ todoHub });
    render(<InboxPanel bridge={bridge} hub={courseProjection} />);
    openCapture();
    fireEvent.change(screen.getByLabelText("捕获标题"), { target: { value: "我的草稿" } });
    fireEvent.change(screen.getByLabelText("原文"), { target: { value: "保留在此的人工原文" } });
    fireEvent.click(await screen.findByRole("button", { name: "读取候选预览" }));
    await screen.findByText(/0 项/);
    expect((screen.getByLabelText("捕获标题") as HTMLInputElement).value).toBe("我的草稿");
    expect((screen.getByLabelText("原文") as HTMLTextAreaElement).value).toBe("保留在此的人工原文");
    expect(bridge.mutate).not.toHaveBeenCalled();
    expect(bridge.schedule).not.toHaveBeenCalled();
  });

  it("shows TodoHub source, unverified time and attachment metadata after import", async () => {
    const inboxRecord = {
      ...preview({ title: "作业候选", text: "对照原文核对", source: "manual" as const }),
      id: "record-todohub", capturedAt: "2026-10-27T09:00:00+08:00", processed: false,
      workspaceId: null, linkedItemId: null, scheduledTaskId: null,
      origin: {
        provider: "todohub" as const, databasePath: "/local/todohub.db", key: "dingtalk:chat:message",
        source: "dingtalk", chatId: "chat", chatName: "课程群", chatType: "group", messageId: "message",
        sender: "老师", messageAt: "2026-10-27T08:00:00+08:00", rawDeadline: "10月31日前",
        score: 2, reasons: ["招募"], needsConfirm: true, llmUsed: false, upstreamStatus: "open" as const,
        upstreamUpdatedAt: "2026-10-27T08:01:00+08:00",
        media: { kind: "file", fileName: "报名表.xlsx", localPath: "/local/summary.xlsx" }
      }
    };
    const saved = { ...emptyInbox(), records: [inboxRecord] };
    render(<InboxPanel bridge={inboxBridge({ load: vi.fn(async () => saved) })} />);
    await screen.findByText("作业候选");
    openRecordDetails("作业候选");
    const provenance = screen.getByText((_, element) => element?.tagName === "P" && (element.textContent ?? "").includes("来源：钉钉 · 课程群"));
    expect(provenance.textContent).toContain("10月31日前");
    expect(provenance.textContent).toContain("报名表.xlsx");
    expect(provenance.textContent).toContain("/local/summary.xlsx");
  });

  it("does not replace a newer Inbox revision with a late TodoHub import receipt", async () => {
    let finishImport!: (result: { state: HubInboxState; imported: number; skipped: number }) => void;
    const freshRecord = {
      ...preview({ title: "外窗新建的记录", text: "来自另一处更新的入箱内容", source: "manual" as const }),
      id: "fresh-record", capturedAt: "2026-10-27T09:00:00+08:00", processed: false,
      workspaceId: null, linkedItemId: null, scheduledTaskId: null
    };
    const refreshed = { ...emptyInbox(), revision: 8, records: [freshRecord] };
    const lateReceipt = { ...emptyInbox(), revision: 7, records: [{
      ...preview({ title: "迟到的旧回执", text: "不可覆盖新版本", source: "manual" as const }),
      id: "old-receipt", capturedAt: "2026-10-27T08:59:00+08:00", processed: false,
      workspaceId: null, linkedItemId: null, scheduledTaskId: null
    }] };
    const todoHub: TodoHubBridge = {
      load: vi.fn(async () => ({ accountId: "account-a", connection: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" }, suggestedPaths: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" } })),
      configure: vi.fn(async () => ({ accountId: "account-a", connection: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" }, suggestedPaths: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" } })),
      preview: vi.fn(async () => ({ id: "preview-1", accountId: "account-a", databasePath: "/synthetic/todohub.db", generatedAt: "2026-10-27T09:00:00+08:00", expiresAt: "2026-10-27T09:05:00+08:00", rows: [{
        key: "dingtalk:chat:message", source: "dingtalk", chatId: "chat", chatName: "来源群", chatType: "group", messageId: "message",
        sender: "sender", messageAt: "2026-10-27T08:00:00+08:00", rawDeadline: null, score: 4, reasons: [], needsConfirm: true, llmUsed: false,
        summary: "待确认候选", excerpt: "来源原文", status: "open" as const, createdAt: "2026-10-27T08:00:01+08:00", updatedAt: "2026-10-27T08:00:01+08:00",
        media: null, imported: false, recordId: null, changedSinceImport: false, canImport: true, blockedReason: null
      }] })),
      importSelected: vi.fn(() => new Promise<{ state: HubInboxState; imported: number; skipped: number }>(resolve => { finishImport = resolve; })),
      disconnect: vi.fn(async () => ({ accountId: "account-a", connection: null, suggestedPaths: { executablePath: "/synthetic/todohub", databasePath: "/synthetic/todohub.db" } }))
    };
    const bridge = inboxBridge({ todoHub, load: vi.fn().mockResolvedValueOnce(emptyInbox()).mockResolvedValueOnce(refreshed) });
    const { rerender } = render(<InboxPanel bridge={bridge} hub={courseProjection} />);
    openCapture();
    await screen.findByText("本地聊天候选（TodoHub）");
    fireEvent.click(screen.getByRole("button", { name: "读取候选预览" }));
    await screen.findByLabelText("选择候选：待确认候选");
    fireEvent.click(screen.getByLabelText("选择候选：待确认候选"));
    fireEvent.click(screen.getByRole("button", { name: "确认导入入箱（1）" }));
    await waitFor(() => expect(todoHub.importSelected).toHaveBeenCalledOnce());

    // A separate CampusOS refresh lands while the native import acknowledgement is pending.
    rerender(<InboxPanel bridge={bridge} hub={{ ...courseProjection, warnings: ["new Inbox refresh"] }} />);
    expect(await screen.findByText("外窗新建的记录")).toBeTruthy();
    await act(async () => { finishImport({ state: lateReceipt, imported: 1, skipped: 0 }); });
    expect(screen.getByText("外窗新建的记录")).toBeTruthy();
    expect(screen.queryByText("迟到的旧回执")).toBeNull();
  });
});
