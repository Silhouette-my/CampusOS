/* @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HubBridge } from "../../shared/hubBridge";
import type { HubProjection, HubUnifiedItem } from "@campusos/shared";
import { HubPanel } from "./HubPanel";

afterEach(cleanup);

const now = new Date("2026-10-14T01:00:00.000Z");
const makeItem = (id: string, overrides: Partial<HubUnifiedItem> = {}): HubUnifiedItem => ({
  id,
  source: { connector: "zju-learning", scope: "course:physics", sourceId: id },
  assignment: { title: `Lab ${id}`, courseName: "Physics", dueAt: null },
  workState: "not_started",
  submissionEvidence: null,
  sourceObservation: { observedAt: null, rawStatus: null, submissionStatus: "unknown" },
  label: `Physics: Lab ${id}`,
  shouldRemind: true,
  linkedItemIds: [id],
  linkedItems: [],
  submissionConflict: false,
  ...overrides
});
const projection = (items: HubUnifiedItem[] = [makeItem("one")], patch: Partial<HubProjection> = {}): HubProjection => ({
  accountId: "account-a", items, sources: [], coverage: "unknown", warnings: [], pendingChanges: [], ...patch
});
const bridge = (overrides: Partial<HubBridge> = {}): HubBridge => ({
  load: vi.fn(async () => projection()),
  mutate: vi.fn(async () => projection()),
  openSource: vi.fn(async () => ({ destination: "item" as const })),
  verify: vi.fn(async () => undefined),
  ...overrides
});

describe("HubPanel", () => {
  it("isolates current, other, and unconfirmed terms without applying a recent-date filter to history", () => {
    const termItem = (id: string, semesterName?: string) => makeItem(id, { assignment: { title: id, courseName: "Physics", dueAt: "2026-08-01T00:00:00Z", semesterName } });
    const current = termItem("current", "2026-2027 秋冬学期");
    current.assignment.dueAt = "2026-10-16T00:00:00Z";
    const other = termItem("old", "2025-2026 秋冬学期");
    const unknown = termItem("unknown");
    render(<HubPanel hub={projection([current, other, unknown])} now={now} currentTermLabel="2026-2027 秋学期" />);
    expect(screen.getByText("Physics: Lab current", { selector: "strong" })).toBeTruthy();
    expect(screen.queryByText("Physics: Lab old", { selector: "strong" })).toBeNull();
    expect(screen.queryByText("Physics: Lab unknown", { selector: "strong" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "其他学期 1" }));
    expect(screen.getByText("Physics: Lab old", { selector: "strong" })).toBeTruthy();
    expect(screen.getByLabelText("显示事项")).toHaveProperty("value", "unarchived");
    fireEvent.click(screen.getByRole("button", { name: "学期待确认 1" }));
    expect(screen.getByText("Physics: Lab unknown", { selector: "strong" })).toBeTruthy();
    expect(screen.queryByText("Physics: Lab old", { selector: "strong" })).toBeNull();
  });

  it("honors a requested unknown term scope and keeps linked mixed-term evidence out of the current view", () => {
    const current = makeItem("current", { assignment: { title: "Lab", courseName: "Physics", dueAt: null, semesterName: "2026-2027 秋冬学期" } });
    const old = makeItem("old", { assignment: { ...current.assignment, semesterName: "2025-2026 秋冬学期" } });
    const mixed = makeItem("mixed", { linkedItemIds: ["current", "old"], linkedItems: [current, old], assignment: current.assignment });
    const hub = projection([mixed]);
    const { rerender } = render(<HubPanel hub={hub} now={now} currentTermLabel="2026-2027 秋学期" />);
    expect(screen.queryByText("Physics: Lab mixed")).toBeNull();
    rerender(<HubPanel hub={hub} now={now} currentTermLabel="2026-2027 秋学期" termScopeRequest={{ scope: "unknown", requestId: 1 }} />);
    expect(screen.getByText("Physics: Lab mixed")).toBeTruthy();
  });

  it("previews selected groups before account-bound archive and restores every linked source", async () => {
    const one = makeItem("one"); const two = makeItem("two");
    const group = makeItem("one", { linkedItemIds: ["one", "two"], linkedItems: [one, two] });
    const api = bridge({ mutate: vi.fn(async action => {
      if (action.kind !== "work-batch") throw new Error("Unexpected action");
      return projection([{ ...group, workState: action.state, linkedItems: group.linkedItems.map(item => ({ ...item, workState: action.state })) }]);
    }) });
    render(<HubPanel hub={projection([group])} bridge={api} now={now} />);
    fireEvent.click(screen.getByRole("button", { name: "整理与归档" }));
    fireEvent.click(screen.getByRole("button", { name: "选择已显示事项" }));
    fireEvent.click(screen.getByRole("button", { name: "归档所选 1" }));
    expect(api.mutate).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: "归档确认" }).textContent).toContain("Physics: Lab one");
    fireEvent.click(screen.getByRole("button", { name: "确认归档" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({ kind: "work-batch", expectedAccountId: "account-a", itemIds: ["one", "two"], state: "archived" }));
    await waitFor(() => expect(screen.queryByText("Physics: Lab one")).toBeNull());
    fireEvent.change(screen.getByLabelText("显示事项"), { target: { value: "archived" } });
    fireEvent.click(screen.getByRole("button", { name: "恢复待办" }));
    await waitFor(() => expect(api.mutate).toHaveBeenLastCalledWith({ kind: "work-batch", expectedAccountId: "account-a", itemIds: ["one", "two"], state: "not_started" }));
  });

  it("invalidates an archive preview when its linked group changes, but not for an unrelated source refresh", async () => {
    const one = makeItem("one"); const two = makeItem("two");
    const linked = { ...one, linkedItemIds: ["one", "two"], linkedItems: [one, two] };
    const api = bridge({ mutate: vi.fn(async () => projection([{ ...linked, workState: "archived" }])) });
    const { rerender } = render(<HubPanel hub={projection([one, two])} bridge={api} now={now} />);
    fireEvent.click(within(screen.getByText("Physics: Lab one", { selector: "strong" }).closest("li")!).getByRole("button", { name: "归档" }));
    const confirm = () => screen.getByRole("button", { name: "确认归档" }) as HTMLButtonElement;
    expect(confirm().disabled).toBe(false);
    rerender(<HubPanel hub={projection([one, { ...two, label: "Refreshed unrelated item" }])} bridge={api} now={now} />);
    expect(confirm().disabled).toBe(false);

    rerender(<HubPanel hub={projection([linked])} bridge={api} now={now} />);
    expect(confirm().disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("关联事项已变化");
    fireEvent.click(confirm());
    expect(api.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "归档" }));
    fireEvent.click(confirm());
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({ kind: "work-batch", expectedAccountId: "account-a", itemIds: ["one", "two"], state: "archived" }));
  });

  it("keeps work completion separate from an unverified submission claim and leaves unknown due dates explicit", () => {
    const hub = projection([makeItem("one", {
      workState: "done",
      userSubmissionClaim: { kind: "user_claimed", status: "submitted", rawStatus: null, observedAt: "2026-10-13T10:00:00Z" }
    })]);
    render(<HubPanel hub={hub} now={now} />);

    expect(screen.queryByText(/Physics: Lab one/)).toBeNull();
    fireEvent.change(screen.getByLabelText("显示事项"), { target: { value: "completed" } });
    expect(screen.getByText("本地进度：已完成")).toBeTruthy();
    expect(screen.getByText("平台状态：尚无已核验记录")).toBeTruthy();
    expect(screen.getByText("用户自述：已提交（未核验）")).toBeTruthy();
    fireEvent.click(screen.getByText("来源证据与更多操作"));
    expect(screen.getByText(/用户自述：已提交，尚未核验/)).toBeTruthy();
    expect(screen.getByText(/Physics · 截止时间未知/)).toBeTruthy();
    expect(screen.getByText(/需要提醒/)).toBeTruthy();
  });

  it("shows cached source health and warnings even when the item list is empty", () => {
    render(<HubPanel hub={projection([], {
      coverage: "partial",
      sources: [{ connector: "org.campusos.zju-learning", scope: "visible-courses-and-todos", attemptedAt: "2026-10-14T00:00:00Z", lastSuccessAt: "2026-10-12T00:00:00Z", coverage: "partial", gapDetected: true, status: "cached", warnings: ["Raw English warning"] }],
      warnings: ["raw engine warning"]
    })} now={now} />);

    expect(screen.getByText("显示缓存 · 部分覆盖")).toBeTruthy();
    expect(screen.getByText("学在浙大").parentElement?.textContent).toContain("当前账号可见课程与待办");
    expect(screen.getByText(/检测到数据缺口，缺失事项不会被标记为已移除/)).toBeTruthy();
    expect(screen.getByText(/最近成功：/)).toBeTruthy();
    expect(screen.getByText("来源还有补充提示；请在来源页面核对详情。")).toBeTruthy();
    expect(screen.queryByText(/Raw English warning|raw engine warning/)).toBeNull();
    expect(screen.getByText(/当前没有可显示的事项/)).toBeTruthy();
  });

  it("sends work and claim actions only after the matching button is clicked", async () => {
    const api = bridge();
    render(<HubPanel hub={projection()} bridge={api} now={now} />);

    expect(api.mutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "标记完成" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({ kind: "work", itemId: "one", state: "done" }));
    fireEvent.click(screen.getByRole("button", { name: "我已提交（未核验）" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({ kind: "claim", itemId: "one", status: "submitted" }));
  });

  it("defaults to open items due within the recent window and exposes history through the filter", () => {
    const old = makeItem("old", { assignment: { title: "Old", courseName: "Physics", dueAt: "2026-08-01T00:00:00Z" } });
    const future = makeItem("future", { assignment: { title: "Future", courseName: "Physics", dueAt: "2026-12-01T00:00:00Z" } });
    const done = makeItem("done", { workState: "done", assignment: { title: "Done", courseName: "Physics", dueAt: "2026-10-16T00:00:00Z" } });
    render(<HubPanel hub={projection([old, future, done, makeItem("soon", { assignment: { title: "Soon", courseName: "Physics", dueAt: "2026-10-16T00:00:00Z" } })])} now={now} />);
    const itemTitles = (): string[] => Array.from(screen.getByRole("list").querySelectorAll("li > div > strong"), (node) => node.textContent ?? "");

    expect(itemTitles()).toContain("Physics: Lab soon");
    expect(itemTitles()).not.toContain("Physics: Lab old");
    expect(itemTitles()).not.toContain("Physics: Lab future");
    expect(itemTitles()).not.toContain("Physics: Lab done");
    fireEvent.change(screen.getByLabelText("显示事项"), { target: { value: "all" } });
    expect(itemTitles()).toContain("Physics: Lab old");
    expect(itemTitles()).toContain("Physics: Lab future");
    expect(itemTitles()).toContain("Physics: Lab done");
  });

  it("keeps user claims separate from platform status and excludes confirmed submissions from the default list", () => {
    const accepted = makeItem("accepted", {
      assignment: { title: "Accepted", courseName: "Physics", dueAt: "2026-10-16T00:00:00Z" },
      sourceObservation: { observedAt: "2026-10-14T00:00:00Z", rawStatus: "accepted", submissionStatus: "accepted" },
      submissionEvidence: { kind: "source_observed", status: "accepted", rawStatus: "accepted", observedAt: "2026-10-14T00:00:00Z" }
    });
    const returnedClaim = makeItem("claim", {
      assignment: { title: "Claim", courseName: "Physics", dueAt: "2026-10-16T00:00:00Z" },
      userSubmissionClaim: { kind: "user_claimed", status: "returned", rawStatus: null, observedAt: "2026-10-14T00:00:00Z" }
    });
    render(<HubPanel hub={projection([accepted, returnedClaim])} now={now} />);
    const titles = (): string[] => Array.from(screen.getByRole("list").querySelectorAll("li > div > strong"), (node) => node.textContent ?? "");

    expect(titles()).toEqual(["Physics: Lab claim"]);
    expect(screen.getByText("本地进度：未开始")).toBeTruthy();
    expect(screen.getByText("平台状态：尚无已核验记录")).toBeTruthy();
    expect(screen.getByText("用户自述：已退回（未核验）")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("显示事项"), { target: { value: "all" } });
    expect(titles()).toContain("Physics: Lab accepted");
  });

  it("searches and limits long lists to twenty rows before loading more", () => {
    const many = Array.from({ length: 25 }, (_, index) => makeItem(String(index)));
    render(<HubPanel hub={projection(many)} now={now} />);
    const itemTitles = (): string[] => Array.from(screen.getByRole("list").querySelectorAll("li > div > strong"), (node) => node.textContent ?? "");
    expect(screen.getAllByRole("listitem")).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: /加载更多/ }));
    expect(screen.getAllByRole("listitem")).toHaveLength(25);
    fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value: "Lab 3" } });
    expect(itemTitles()).toContain("Physics: Lab 3");
    expect(itemTitles()).not.toContain("Physics: Lab 22");
  });

  it("requires an explicit source click and reports the homepage fallback", async () => {
    const api = bridge({ openSource: vi.fn(async () => ({ destination: "homepage" as const })) });
    render(<HubPanel hub={projection()} bridge={api} now={now} />);

    expect(api.openSource).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "打开来源主页" }));
    await waitFor(() => expect(api.openSource).toHaveBeenCalledWith("one"));
    expect(await screen.findByText("该事项没有单独链接，已打开来源主页。")).toBeTruthy();
  });

  it("runs verification then reloads; failures are visible to the user", async () => {
    const updated = projection([makeItem("one", { workState: "in_progress" })], { sources: [{ connector: "org.campusos.zju-learning", scope: "visible-courses-and-todos", attemptedAt: "2026-10-14T00:00:00Z", lastSuccessAt: "2026-10-14T00:00:00Z", coverage: "complete", gapDetected: false, status: "ok", warnings: [] }] });
    const api = bridge({ verify: vi.fn(async () => undefined), load: vi.fn(async () => updated) });
    const { rerender } = render(<HubPanel hub={projection()} bridge={api} now={now} />);
    fireEvent.click(screen.getByRole("button", { name: "核验来源" }));
    await waitFor(() => expect(api.verify).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(api.load).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("本地进度：进行中")).toBeTruthy();
    expect(screen.getByText("平台状态：尚无已核验记录")).toBeTruthy();
    expect(screen.getByText("已刷新；所有已接入来源均报告同步成功。")).toBeTruthy();

    const failed = bridge({ verify: vi.fn(async () => { throw new Error("账号需要重新登录"); }) });
    rerender(<HubPanel hub={projection()} bridge={failed} now={now} />);
    fireEvent.click(screen.getByRole("button", { name: "核验来源" }));
    expect((await screen.findByRole("alert")).textContent).toContain("账号需要重新登录");
  });

  it("does not claim source verification when refresh only returns cached data", async () => {
    const cached = projection([], { sources: [{ connector: "org.campusos.zju-learning", scope: "visible-courses-and-todos", attemptedAt: "2026-10-14T00:00:00Z", lastSuccessAt: "2026-10-12T00:00:00Z", coverage: "partial", gapDetected: true, status: "cached", warnings: [] }] });
    const api = bridge({ verify: vi.fn(async () => undefined), load: vi.fn(async () => cached) });
    render(<HubPanel hub={projection()} bridge={api} now={now} />);
    fireEvent.click(screen.getByRole("button", { name: "核验来源" }));
    expect(await screen.findByText("刷新完成，部分来源未能核验，请查看来源状态。")).toBeTruthy();
  });

  it("links an explicitly selected counterpart and can unlink a projected pair", async () => {
    const pair = [makeItem("one"), makeItem("two")];
    const api = bridge();
    const { rerender } = render(<HubPanel hub={projection(pair)} bridge={api} now={now} />);
    fireEvent.click(screen.getAllByText("来源证据与更多操作")[0]);
    fireEvent.change(screen.getByLabelText("为Physics: Lab one选择关联事项"), { target: { value: "two" } });
    fireEvent.click(within(screen.getByLabelText("为Physics: Lab one选择关联事项").closest("li")!).getByRole("button", { name: "关联所选事项" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({ kind: "link", leftId: "one", rightId: "two" }));

    const linked = [makeItem("one", { linkedItemIds: ["one", "two"], linkedItems: [makeItem("one"), makeItem("two")] })];
    rerender(<HubPanel hub={projection(linked)} bridge={api} now={now} />);
    fireEvent.click(screen.getByText("来源证据与更多操作"));
    fireEvent.change(screen.getByLabelText("为Physics: Lab one选择关联事项"), { target: { value: "two" } });
    fireEvent.click(screen.getByRole("button", { name: "解除关联" }));
    await waitFor(() => expect(api.mutate).toHaveBeenLastCalledWith({ kind: "unlink", leftId: "one", rightId: "two" }));
  });

  it("acknowledges only the visible pending changes", async () => {
    const change = { id: "change-1", itemId: "one", kind: "title_changed" as const, before: "旧标题", after: "新标题", revision: 1, observedAt: "2026-10-14T00:00:00Z", acknowledgedAt: null };
    const api = bridge();
    render(<HubPanel hub={projection([], { pendingChanges: [change] })} bridge={api} now={now} />);
    expect(screen.getByText("标题已更新 · 旧标题 → 新标题")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "确认已显示的 1 项" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({ kind: "acknowledge", changeIds: ["change-1"] }));
  });

  it("does not acknowledge changes hidden behind load more", async () => {
    const changes = Array.from({ length: 21 }, (_, index) => ({
      id: `change-${index}`, itemId: "one", kind: "title_changed" as const,
      before: "旧标题", after: "新标题", revision: 1,
      observedAt: "2026-10-14T00:00:00Z", acknowledgedAt: null
    }));
    const api = bridge({ mutate: vi.fn(async () => projection([], { pendingChanges: changes.slice(20) })) });
    render(<HubPanel hub={projection([], { pendingChanges: changes })} bridge={api} now={now} />);
    fireEvent.click(screen.getByRole("button", { name: "确认已显示的 20 项" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledWith({
      kind: "acknowledge", changeIds: changes.slice(0, 20).map((change) => change.id)
    }));
    expect(screen.getByText("待确认变更（1）")).toBeTruthy();
  });

  it("shows independent linked evidence, conflict, and keeps a reminder unless all sources confirm submission", () => {
    const submitted = makeItem("zju", {
      source: { connector: "org.campusos.zju-learning", scope: "visible-courses-and-todos", sourceId: "zju" },
      assignment: { title: "作业", courseName: "物理", dueAt: "2026-10-20T00:00:00Z" },
      sourceObservation: { observedAt: "2026-10-14T00:00:00Z", rawStatus: "submitted", submissionStatus: "submitted" },
      submissionEvidence: { kind: "source_observed", status: "submitted", rawStatus: "submitted", observedAt: "2026-10-14T00:00:00Z" },
      label: "物理：作业"
    });
    const pending = makeItem("pta", {
      source: { connector: "pta", scope: "course:physics", sourceId: "pta" },
      assignment: { title: "Assignment 1", courseName: "物理", dueAt: "2026-10-18T00:00:00Z" },
      sourceObservation: { observedAt: "2026-10-14T00:00:00Z", rawStatus: "pending", submissionStatus: "not_submitted" },
      submissionEvidence: { kind: "source_observed", status: "not_submitted", rawStatus: "pending", observedAt: "2026-10-14T00:00:00Z" },
      label: "物理：Assignment 1"
    });
    const linked = makeItem("zju", {
      linkedItemIds: ["zju", "pta"], linkedItems: [submitted, pending], submissionConflict: true,
      assignment: { ...submitted.assignment, dueAt: "2026-10-18T00:00:00Z" }, shouldRemind: true
    });
    render(<HubPanel hub={projection([linked])} now={now} />);

    fireEvent.click(screen.getByText("来源证据与更多操作"));
    expect(screen.getByText("关联来源的提交状态存在冲突，请逐个核对。")).toBeTruthy();
    expect(screen.getByText(/学在浙大 · 作业（截止：.*）：来源观察：已提交/)).toBeTruthy();
    expect(screen.getByText(/校园数据源 · Assignment 1（截止：.*）：来源观察：未提交/)).toBeTruthy();
    expect(screen.getByText(/^物理 · 2026年10月18日/)).toBeTruthy();
    expect(screen.getByText(/需要提醒/)).toBeTruthy();
  });

  it("shows assignment requirements and attachment names as plain text", () => {
    render(<HubPanel hub={projection([makeItem("one", { assignment: { title: "Lab", courseName: "Physics", dueAt: null, description: "提交纸质报告", attachments: ["说明.pdf", "数据.csv"] } })])} now={now} />);
    expect(screen.getByText("要求：提交纸质报告")).toBeTruthy();
    expect(screen.getByText("附件：说明.pdf、数据.csv")).toBeTruthy();
  });

  it("acknowledges pending changes in request batches of at most 100", async () => {
    const changes = Array.from({ length: 101 }, (_, index) => ({
      id: `change-${index}`, itemId: "one", kind: "title_changed" as const,
      before: "旧标题", after: "新标题", revision: 1,
      observedAt: "2026-10-14T00:00:00Z", acknowledgedAt: null
    }));
    let remaining = changes;
    const api = bridge({ mutate: vi.fn(async (action) => {
      if (action.kind === "acknowledge") {
        const acknowledged = new Set(action.changeIds);
        remaining = remaining.filter((change) => !acknowledged.has(change.id));
      }
      return projection([], { pendingChanges: remaining });
    }) });
    render(<HubPanel hub={projection([], { pendingChanges: changes })} bridge={api} now={now} />);
    for (let page = 0; page < 5; page += 1) fireEvent.click(screen.getByRole("button", { name: /加载更多变更/ }));
    fireEvent.click(screen.getByRole("button", { name: "确认已显示的 101 项" }));
    await waitFor(() => expect(api.mutate).toHaveBeenCalledTimes(2));
    const sentBatches = vi.mocked(api.mutate).mock.calls.map(([action]) => action);
    expect(sentBatches.map((action) => action.kind === "acknowledge" ? action.changeIds.length : 0)).toEqual([100, 1]);
  });
});
