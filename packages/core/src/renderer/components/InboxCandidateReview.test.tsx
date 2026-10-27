/* @vitest-environment jsdom */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InboxRecord, HubInboxState } from "../../../../shared/src/hubInbox";
import type { HubInboxBridge } from "../../shared/hubInboxBridge";
import { dateInputIso, InboxCandidateReview } from "./InboxCandidateReview";

afterEach(cleanup);

const sourceText = "交报告\n提交实验记录";
const record = (id = "record-a", candidates: InboxRecord["candidates"] = [
  { id: "candidate-1", title: "交报告", courseName: null, type: "deadline", startAt: null, endAt: null,
    evidence: { start: 0, end: 3, text: "交报告" }, timeEvidence: null, warnings: ["时间待确认"], scheduledTaskId: null },
  { id: "candidate-2", title: "提交实验记录", courseName: "物理实验", type: "deadline", startAt: "2026-10-27T01:00:00.000Z", endAt: "2026-10-27T02:00:00.000Z",
    evidence: { start: 4, end: sourceText.length, text: "提交实验记录" }, timeEvidence: null, warnings: [], scheduledTaskId: null }
]): InboxRecord => ({
  id, title: "实验通知", text: sourceText, source: "manual", proposedDueAt: null, evidence: null, warnings: [], capturedAt: "2026-10-25T08:00:00.000Z",
  processed: false, workspaceId: null, linkedItemId: null, scheduledTaskId: null, candidates
});
const updated = (source: InboxRecord, revision = 2): HubInboxState => ({
  version: 1, accountId: "account-a", revision, records: [source], workspaces: []
});
const bridgeFor = (overrides: Partial<HubInboxBridge> = {}): HubInboxBridge => ({
  pending: vi.fn(async () => null), reviewPending: vi.fn(async () => ({ ...record(), proposedDueAt: null, evidence: null })),
  discardPending: vi.fn(async () => undefined), onPendingChanged: vi.fn(() => () => undefined), load: vi.fn(async () => updated(record(), 1)),
  preview: vi.fn(async () => { throw new Error("unreachable"); }), mutate: vi.fn(async () => updated(record())),
  schedule: vi.fn(async () => updated(record())), adoptCandidate: vi.fn(async () => updated(record())),
  importFile: vi.fn(async () => null), cachedNews: vi.fn(async () => []), ...overrides
});

describe("InboxCandidateReview", () => {
  it("keeps the unknown-date candidate in Inbox and performs no write while opening or editing", async () => {
    const bridge = bridgeFor();
    const onChanged = vi.fn();
    render(<InboxCandidateReview record={record()} accountId="account-a" revision={1} bridge={bridge} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（2）" }));
    const candidate = within(screen.getByRole("region", { name: "交报告 候选" }));
    expect(candidate.getByText("原文依据：交报告")).toBeTruthy();
    expect(candidate.getByText("原文没有可确认的时间依据。")).toBeTruthy();
    expect(screen.getByText(/未补齐时间的候选只保存在入箱/)).toBeTruthy();
    expect((candidate.getByRole("button", { name: "确认加入待办" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(candidate.getByLabelText("交报告 的事项标题"), { target: { value: "重写后的报告事项" } });
    expect(bridge.mutate).not.toHaveBeenCalled();
    expect(bridge.adoptCandidate).not.toHaveBeenCalled();
    fireEvent.click(candidate.getByRole("button", { name: "保存候选修改" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(bridge.mutate).toHaveBeenCalledWith({ kind: "candidate-edit", id: "record-a", candidateId: "candidate-1",
      expectedAccountId: "account-a", expectedRevision: 1,
      title: "重写后的报告事项", courseName: null, type: "deadline", startAt: null, endAt: null });
    expect(bridge.adoptCandidate).not.toHaveBeenCalled();
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(onChanged.mock.calls[0]?.[0].records[0]?.text).toBe(sourceText);
  });

  it("saves an edited candidate only after valid explicit interval and adopts only that candidate", async () => {
    const edited = record();
    const bridge = bridgeFor({ adoptCandidate: vi.fn(async () => updated({ ...edited, candidates: edited.candidates!.map((item, index) =>
      index === 0 ? { ...item, title: "已确认报告", courseName: "大物实验", scheduledTaskId: "task-1" } : item) }, 8)) });
    const onChanged = vi.fn();
    render(<InboxCandidateReview record={edited} accountId="account-a" revision={7} bridge={bridge} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（2）" }));
    const candidate = within(screen.getByRole("region", { name: "交报告 候选" }));
    fireEvent.change(candidate.getByLabelText("交报告 的事项标题"), { target: { value: "已确认报告" } });
    fireEvent.change(candidate.getByLabelText("交报告 的课程"), { target: { value: "大物实验" } });
    fireEvent.change(candidate.getByLabelText("交报告 的计划开始"), { target: { value: "2026-10-28T09:00" } });
    fireEvent.change(candidate.getByLabelText("交报告 的计划结束"), { target: { value: "2026-10-28T16:00" } });
    const adopt = candidate.getByRole("button", { name: "确认加入待办" }) as HTMLButtonElement;
    expect(adopt.disabled).toBe(false);
    fireEvent.click(adopt);
    expect(bridge.adoptCandidate).toHaveBeenCalledTimes(1);
    expect(bridge.adoptCandidate).toHaveBeenCalledWith({ id: "record-a", candidateId: "candidate-1", expectedAccountId: "account-a", expectedRevision: 7,
      title: "已确认报告", courseName: "大物实验", type: "deadline", startAt: "2026-10-28T01:00:00.000Z", endAt: "2026-10-28T08:00:00.000Z" });
    expect(bridge.mutate).not.toHaveBeenCalled();
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(onChanged.mock.calls[0]?.[0].records[0]?.candidates?.[0]?.scheduledTaskId).toBe("task-1");
    expect(onChanged.mock.calls[0]?.[0].records[0]?.candidates?.[1]?.scheduledTaskId).toBeNull();
  });

  it("keeps other unsaved candidate edits when a saved candidate advances the Inbox revision", async () => {
    const source = record();
    const accepted = { ...source, candidates: source.candidates!.map(candidate => candidate.id === "candidate-1" ? { ...candidate, title: "已保存的事项标题" } : candidate) };
    const next = updated(accepted, 2);
    const bridge = bridgeFor({ mutate: vi.fn(async () => next) });
    const onChanged = vi.fn();
    const view = render(<InboxCandidateReview record={source} accountId="account-a" revision={1} bridge={bridge} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（2）" }));
    fireEvent.change(screen.getByLabelText("交报告 的事项标题"), { target: { value: "已保存的事项标题" } });
    fireEvent.change(screen.getByLabelText("提交实验记录 的课程"), { target: { value: "尚未保存的课程编辑" } });
    fireEvent.click(within(screen.getByRole("region", { name: "交报告 候选" })).getByRole("button", { name: "保存候选修改" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));

    view.rerender(<InboxCandidateReview record={next.records[0]!} accountId="account-a" revision={next.revision} bridge={bridge} onChanged={onChanged} />);
    expect(screen.getByLabelText("已保存的事项标题 的事项标题")).toHaveProperty("value", "已保存的事项标题");
    expect(screen.getByLabelText("提交实验记录 的课程")).toHaveProperty("value", "尚未保存的课程编辑");
  });

  it("retains drafts across unrelated global Inbox revisions but accepts changed persisted candidate fields", () => {
    const source = record();
    const bridge = bridgeFor();
    const view = render(<InboxCandidateReview record={source} accountId="account-a" revision={1} bridge={bridge} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（2）" }));
    fireEvent.change(screen.getByLabelText("提交实验记录 的课程"), { target: { value: "本地未保存课程编辑" } });

    const unrelatedChange = { ...source, processed: true };
    view.rerender(<InboxCandidateReview record={unrelatedChange} accountId="account-a" revision={2} bridge={bridge} onChanged={vi.fn()} />);
    expect(screen.getByLabelText("提交实验记录 的课程")).toHaveProperty("value", "本地未保存课程编辑");

    const serverEdit = { ...unrelatedChange, candidates: unrelatedChange.candidates!.map(candidate => candidate.id === "candidate-2"
      ? { ...candidate, courseName: "服务器最新课程" }
      : candidate) };
    view.rerender(<InboxCandidateReview record={serverEdit} accountId="account-a" revision={3} bridge={bridge} onChanged={vi.fn()} />);
    expect(screen.getByLabelText("提交实验记录 的课程")).toHaveProperty("value", "服务器最新课程");
  });

  it("discards an unsaved draft when another window adopts that same candidate", () => {
    const source = record();
    const view = render(<InboxCandidateReview record={source} accountId="account-a" revision={1} bridge={bridgeFor()} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（2）" }));
    fireEvent.change(screen.getByLabelText("交报告 的事项标题"), { target: { value: "另一个窗口尚未保存的标题" } });
    const adopted = { ...source, candidates: source.candidates!.map(candidate => candidate.id === "candidate-1"
      ? { ...candidate, scheduledTaskId: "task-elsewhere" }
      : candidate) };
    view.rerender(<InboxCandidateReview record={adopted} accountId="account-a" revision={2} bridge={bridgeFor()} onChanged={vi.fn()} />);
    expect(screen.getByLabelText("交报告 的事项标题")).toHaveProperty("value", "交报告");
    expect(within(screen.getByRole("region", { name: "交报告 候选" })).getByText("已加入待办")).toBeTruthy();
  });

  it("reconciles the parent refresh that arrives before an in-flight adoption receipt", async () => {
    let finish!: (value: HubInboxState) => void;
    const source = record();
    const committedRecord = { ...source, candidates: source.candidates!.map((candidate, index) => index === 0
      ? { ...candidate, title: "服务器已保存标题", startAt: "2026-10-28T01:00:00.000Z", endAt: "2026-10-28T08:00:00.000Z", scheduledTaskId: "task-1" }
      : candidate) };
    const receipt = updated(committedRecord, 2);
    const bridge = bridgeFor({ adoptCandidate: vi.fn(() => new Promise<HubInboxState>(resolve => { finish = resolve; })) });
    const onChanged = vi.fn();
    const view = render(<InboxCandidateReview record={source} accountId="account-a" revision={1} bridge={bridge} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（2）" }));
    const candidateOne = within(screen.getByRole("region", { name: "交报告 候选" }));
    fireEvent.change(candidateOne.getByLabelText("交报告 的事项标题"), { target: { value: "服务器已保存标题" } });
    fireEvent.change(candidateOne.getByLabelText("交报告 的计划开始"), { target: { value: "2026-10-28T09:00" } });
    fireEvent.change(candidateOne.getByLabelText("交报告 的计划结束"), { target: { value: "2026-10-28T16:00" } });
    fireEvent.change(screen.getByLabelText("提交实验记录 的课程"), { target: { value: "尚未保存的课程编辑" } });
    fireEvent.click(candidateOne.getByRole("button", { name: "确认加入待办" }));
    expect(bridge.adoptCandidate).toHaveBeenCalledTimes(1);

    view.rerender(<InboxCandidateReview record={receipt.records[0]!} accountId="account-a" revision={2} bridge={bridge} onChanged={onChanged} />);
    expect(screen.getByLabelText("服务器已保存标题 的事项标题")).toHaveProperty("value", "服务器已保存标题");
    expect(screen.getByLabelText("提交实验记录 的课程")).toHaveProperty("value", "尚未保存的课程编辑");
    await act(async () => { finish(receipt); });
    expect(onChanged).toHaveBeenCalledWith(receipt);

    view.rerender(<InboxCandidateReview record={receipt.records[0]!} accountId="account-a" revision={2} bridge={bridge} onChanged={onChanged} />);
    expect(screen.getByLabelText("提交实验记录 的课程")).toHaveProperty("value", "尚未保存的课程编辑");
  });

  it("does not adopt malformed dates and warns when legacy text has too many lines", () => {
    const manyLines = record("legacy", undefined);
    manyLines.candidates = undefined;
    manyLines.text = Array.from({ length: 21 }, (_, index) => `通知 ${index + 1}`).join("\n");
    const bridge = bridgeFor();
    const { rerender } = render(<InboxCandidateReview record={manyLines} accountId="account-a" revision={1} bridge={bridge} onChanged={vi.fn()} />);
    expect(screen.getByRole("status").textContent).toContain("20个非空段落");
    expect(bridge.load).not.toHaveBeenCalled();

    const target = record("invalid", [record().candidates![0]!]);
    rerender(<InboxCandidateReview record={target} accountId="account-a" revision={1} bridge={bridge} onChanged={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（1）" }));
    fireEvent.change(screen.getByLabelText("交报告 的计划开始"), { target: { value: "2026-02-31T10:00" } });
    fireEvent.change(screen.getByLabelText("交报告 的计划结束"), { target: { value: "2026-03-02T10:00" } });
    expect((screen.getByRole("button", { name: "确认加入待办" }) as HTMLButtonElement).disabled).toBe(true);
    expect(bridge.adoptCandidate).not.toHaveBeenCalled();
  });

  it("rejects invalid calendar dates instead of normalizing them into another time", () => {
    expect(dateInputIso("2026-02-31T10:00")).toBeNull();
    expect(dateInputIso("2026-10-28T09:00")).toBe("2026-10-28T01:00:00.000Z");
  });

  it("discards an in-flight result when the account and record change", async () => {
    let finish!: (value: HubInboxState) => void;
    const bridge = bridgeFor({ adoptCandidate: vi.fn(() => new Promise<HubInboxState>(resolve => { finish = resolve; })) });
    const onChanged = vi.fn();
    const { rerender } = render(<InboxCandidateReview record={record()} accountId="account-a" revision={1} bridge={bridge} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（2）" }));
    fireEvent.change(screen.getByLabelText("交报告 的计划开始"), { target: { value: "2026-10-28T09:00" } });
    fireEvent.change(screen.getByLabelText("交报告 的计划结束"), { target: { value: "2026-10-28T16:00" } });
    fireEvent.click(within(screen.getByRole("region", { name: "交报告 候选" })).getByRole("button", { name: "确认加入待办" }));
    const other = { ...record("record-b", [ { ...record().candidates![0]!, id: "candidate-b" } ]), title: "另一个账号的记录", text: "不应被旧结果替换" };
    rerender(<InboxCandidateReview record={other} accountId="account-b" revision={1} bridge={bridge} onChanged={onChanged} />);
    await act(async () => { finish(updated(record("record-a"))); });
    expect(onChanged).not.toHaveBeenCalled();
    expect(screen.queryByText("已加入待办")).toBeNull();
    expect(screen.queryByText("原文依据：交报告")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（1）" }));
    expect(screen.getByText("原文依据：交报告")).toBeTruthy();
  });

  it("does not publish a late result after the candidate card unmounts", async () => {
    let finish!: (value: HubInboxState) => void;
    const bridge = bridgeFor({ adoptCandidate: vi.fn(() => new Promise<HubInboxState>(resolve => { finish = resolve; })) });
    const onChanged = vi.fn();
    const { unmount } = render(<InboxCandidateReview record={record()} accountId="account-a" revision={1} bridge={bridge} onChanged={onChanged} />);
    fireEvent.click(screen.getByRole("button", { name: "整理为待办（2）" }));
    fireEvent.change(screen.getByLabelText("交报告 的计划开始"), { target: { value: "2026-10-28T09:00" } });
    fireEvent.change(screen.getByLabelText("交报告 的计划结束"), { target: { value: "2026-10-28T16:00" } });
    fireEvent.click(within(screen.getByRole("region", { name: "交报告 候选" })).getByRole("button", { name: "确认加入待办" }));
    expect(bridge.adoptCandidate).toHaveBeenCalledTimes(1);
    unmount();
    await act(async () => { finish(updated(record("record-a"))); });
    expect(onChanged).not.toHaveBeenCalled();
  });
});
