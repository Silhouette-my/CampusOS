/* @vitest-environment jsdom */

import { createElement } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CampusCourseSession, CampusWorkspaceSnapshot, HubProjection } from "@campusos/shared";
import { DashboardView } from "./DashboardView";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const course = (
  id: string,
  title: string,
  startAt: string,
  endAt: string
): CampusCourseSession => ({
  id,
  title,
  startAt,
  endAt,
  location: "教学楼",
  sourceId: "academic-affairs"
});

const createUpcomingSnapshot = (): CampusWorkspaceSnapshot => ({
  generatedAt: new Date().toISOString(),
  term: {
    label: "2026-2027 秋学期",
    phase: "upcoming",
    currentWeek: null,
    progressPercent: 0
  },
  sourceStates: [],
  courses: [
    course(
      "historical:w1",
      "历史课程",
      "2026-06-30T08:00:00+08:00",
      "2026-06-30T09:35:00+08:00"
    ),
    course(
      "autumn-friday:w1",
      "秋季开学周五课程",
      "2026-09-11T08:00:00+08:00",
      "2026-09-11T09:35:00+08:00"
    ),
    course(
      "autumn-tuesday:w1",
      "秋季周二课程",
      "2026-09-15T08:00:00+08:00",
      "2026-09-15T09:35:00+08:00"
    ),
    course(
      "autumn-wednesday:w1",
      "秋季周三课程",
      "2026-09-16T08:00:00+08:00",
      "2026-09-16T09:35:00+08:00"
    ),
    course(
      "autumn-tuesday:w2",
      "秋季第二周课程",
      "2026-09-22T08:00:00+08:00",
      "2026-09-22T09:35:00+08:00"
    )
  ],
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
});

describe("DashboardView", () => {
  it("projects stale snapshots using the system clock without a test-only code path", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-15T09:00:00+08:00"));
    const snapshot = createUpcomingSnapshot();
    snapshot.generatedAt = "2026-09-14T00:00:00.000Z";
    snapshot.todayCourses = [snapshot.courses[0]];

    render(createElement(DashboardView, { loading: false, snapshot }));

    expect(screen.getByText("秋季周二课程")).toBeDefined();
    expect(screen.queryByText("历史课程")).toBeNull();
  });

  it("rejects historical courses even in a same-day todayCourses cache", () => {
    const snapshot = createUpcomingSnapshot();
    snapshot.todayCourses = [snapshot.courses[0]];

    render(createElement(DashboardView, { loading: false, snapshot }));

    expect(screen.getByRole("heading", { name: "今日课程" })).toBeDefined();
    expect(screen.queryByText("历史课程")).toBeNull();
  });

  it("shows the empty state when there are no courses today", () => {
    render(createElement(DashboardView, {
      loading: false,
      snapshot: createUpcomingSnapshot()
    }));

    expect(screen.getByRole("heading", { name: "今日课程" })).toBeDefined();
    expect(screen.getByText("今日暂无课程安排")).toBeDefined();
  });

  it("does not expose a mock marker when an active term has no week number", () => {
    const snapshot = createUpcomingSnapshot();
    snapshot.term = {
      ...snapshot.term,
      phase: "active",
      currentWeek: null
    };

    render(createElement(DashboardView, { loading: false, snapshot }));

    expect(screen.getByText("学期进行中")).toBeDefined();
    expect(screen.queryByText("mock")).toBeNull();
  });

  it("surfaces how many items the projection dropped, and stays silent when none", () => {
    const withOmissions = createUpcomingSnapshot();
    withOmissions.sourceStates = [
      {
        sourceId: "academic-affairs",
        label: "教务处网站",
        status: "partial",
        connectionState: "connected",
        lastSyncedAt: "2026-07-28T04:00:00.000Z",
        itemCount: 0,
        summary: "缓存或降级事件已接入，0 项进入日历。",
        omittedItemCount: 3
      },
      {
        sourceId: "learning-platform",
        label: "学在浙大",
        status: "ready",
        connectionState: "connected",
        lastSyncedAt: "2026-07-28T04:00:00.000Z",
        itemCount: 0,
        summary: "实时事件已接入，1 项进入日历。"
      }
    ];

    const { unmount } = render(createElement(DashboardView, {
      loading: false,
      snapshot: withOmissions
    }));
    expect(screen.getByText("另有 3 项缺少可信时间，未写入日历。")).toBeDefined();
    unmount();

    render(createElement(DashboardView, {
      loading: false,
      snapshot: createUpcomingSnapshot()
    }));
    expect(screen.queryByText(/缺少可信时间/)).toBeNull();
  });

  it("says which day the retained data came from when a source is degraded", () => {
    const degraded = createUpcomingSnapshot();
    degraded.sourceStates = [{
      sourceId: "academic-affairs",
      label: "教务处网站",
      status: "partial",
      connectionState: "connected",
      lastSyncedAt: "2026-07-20T04:00:00.000Z",
      itemCount: 0,
      summary: "缓存或降级事件已接入，0 项进入日历。本轮数据源降级且未返回事件，已保留上次事件。",
      retainedDegradedAt: "2026-07-20T04:00:00.000Z"
    }];

    render(createElement(DashboardView, { loading: false, snapshot: degraded }));

    expect(screen.getByText(/本轮数据源降级未返回事件，当前显示/)).toBeDefined();
  });

  it("keeps a stable hook order when the snapshot transitions from loading to ready", () => {
    // 回归：调休卡片 hooks 曾在条件 return 之后声明，snapshot 从 null 变为有值时
    // React 抛出 "Rendered more hooks than during the previous render" 导致纯色崩溃。
    const snapshot = createUpcomingSnapshot();
    const { rerender } = render(createElement(DashboardView, {
      loading: true,
      snapshot: null
    }));
    expect(screen.getByLabelText("正在加载总览")).toBeDefined();

    expect(() => {
      rerender(createElement(DashboardView, { loading: false, snapshot }));
    }).not.toThrow();
    expect(screen.getByRole("heading", { name: "今日课程" })).toBeDefined();

    // 反过来（有值 → 空）也不得改变 hooks 顺序。
    expect(() => {
      rerender(createElement(DashboardView, { loading: true, snapshot: null }));
    }).not.toThrow();
    expect(screen.getByLabelText("正在加载总览")).toBeDefined();
  });

  it("dynamically projects today courses from full course list when cached snapshot was from yesterday", () => {
    const snapshot = createUpcomingSnapshot();
    // 模拟快照来自昨天 2026-09-14，todayCourses 记录的是昨天的历史课
    snapshot.generatedAt = "2026-09-14T00:00:00.000Z";
    snapshot.todayCourses = [snapshot.courses[0]]; // 历史旧课 2026-06-30

    // 显式传入当前系统时间为 2026-09-15（周二）
    const todayDate = new Date("2026-09-15T09:00:00+08:00");
    render(createElement(DashboardView, {
      loading: false,
      snapshot,
      currentDate: todayDate
    }));

    // 验证左上角显示 9月15日
    expect(screen.getByText("9月15日星期二")).toBeDefined();
    // 验证今日事项动态筛选出 9月15日的秋季周二课程，而排除了昨天的旧课
    expect(screen.getByText("秋季周二课程")).toBeDefined();
    expect(screen.queryByText("历史课程")).toBeNull();
  });

  it("bounds the preview and excludes old and distant deadlines without deleting them", () => {
    const snapshot = createUpcomingSnapshot();
    snapshot.deadlines = Array.from({ length: 12 }, (_, i) => ({
      id: `due-${i}`, title: `近期作业 ${i}`, dueAt: "2026-09-16T12:00:00+08:00",
      sourceId: "learning-platform" as const, kind: "assignment" as const, priority: "routine" as const
    }));
    snapshot.deadlines.push(
      { ...snapshot.deadlines[0], id: "old", title: "上学期未交作业", dueAt: "2026-06-01T12:00:00+08:00" },
      { ...snapshot.deadlines[0], id: "future", title: "远期考试", dueAt: "2026-12-01T12:00:00+08:00" }
    );
    render(createElement(DashboardView, { loading: false, snapshot, currentDate: new Date("2026-09-15T09:00:00+08:00") }));
    expect(screen.getAllByText(/^近期作业/)).toHaveLength(6);
    expect(screen.queryByText("上学期未交作业")).toBeNull();
    expect(screen.queryByText("远期考试")).toBeNull();
    expect(snapshot.deadlines).toHaveLength(14);
    const navigate = vi.fn();
    window.addEventListener("campusos:navigate", navigate);
    fireEvent.click(screen.getByRole("button", { name: "查看其余 6 项及完整日程 →" }));
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ detail: "schedule" }));
    window.removeEventListener("campusos:navigate", navigate);
  });

  it("keeps verification out of the default overview and reveals it through tabs", () => {
    const snapshot = { ...createUpcomingSnapshot(), hub: null };
    render(createElement(DashboardView, { loading: false, snapshot }));
    expect(screen.queryByRole("heading", { name: "作业核验" })).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "作业核验" }), { button: 0, ctrlKey: false });
    expect(screen.getByRole("heading", { name: "作业核验" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "今日课程" })).toBeNull();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "今天" }), { button: 0, ctrlKey: false });
    expect(screen.getByRole("heading", { name: "今日课程" })).toBeDefined();
  });

  it("separates other-term and unclassified learning assignments without hiding upcoming exams", () => {
    const snapshot = createUpcomingSnapshot();
    const base = { dueAt: "2026-09-16T12:00:00+08:00", sourceId: "learning-platform" as const, kind: "assignment" as const, priority: "routine" as const };
    snapshot.deadlines = [
      { ...base, id: "current", title: "本学期报告", semesterName: "2026-2027 秋冬学期" },
      { ...base, id: "old", title: "旧学期报告", semesterName: "2025-2026 秋冬学期" },
      { ...base, id: "unknown", title: "学期未知报告" },
      { ...base, id: "exam", title: "近期考试", kind: "exam", sourceId: "academic-affairs" }
    ];
    snapshot.hub = {
      accountId: "account-a", coverage: "complete", sources: [], warnings: [], pendingChanges: [],
      items: snapshot.deadlines.filter((item) => item.kind === "assignment").map((item) => ({
        id: item.id, assignment: { title: item.title, courseName: "合成课程", dueAt: item.dueAt, semesterName: item.semesterName },
        source: { connector: "fixture", scope: "assignments", sourceId: item.id },
        workState: "not_started", submissionEvidence: null,
        sourceObservation: { observedAt: null, rawStatus: null, submissionStatus: "unknown" },
        label: item.title, shouldRemind: true, linkedItemIds: [item.id], linkedItems: [], submissionConflict: false
      }))
    } satisfies HubProjection;
    render(createElement(DashboardView, { loading: false, snapshot, currentDate: new Date("2026-09-15T09:00:00+08:00") }));
    expect(screen.getByText("本学期报告")).toBeDefined();
    expect(screen.getByText("近期考试")).toBeDefined();
    expect(screen.queryByText("旧学期报告")).toBeNull();
    expect(screen.queryByText("学期未知报告")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "学期待确认 1 项 →" }));
    expect(screen.getByRole("heading", { name: "作业核验" })).toBeDefined();
    expect(screen.getByText("学期未知报告")).toBeDefined();
    expect(snapshot.deadlines).toHaveLength(4);
  });

  it("hides finished courses and completed deadlines until explicitly requested", async () => {
    const snapshot = createUpcomingSnapshot();
    snapshot.courses.push(course("finished", "今日已结束课程", "2026-09-15T07:00:00+08:00", "2026-09-15T08:00:00+08:00"));
    snapshot.deadlines = [{ id: "done", title: "已完成作业", dueAt: "2026-09-15T12:00:00+08:00", sourceId: "learning-platform", kind: "assignment", priority: "routine" }];
    const schedule = { loadPersonalizations: vi.fn().mockResolvedValue({ "deadline:done": { completed: true } }) } as unknown as NonNullable<Parameters<typeof DashboardView>[0]["schedule"]>;
    render(createElement(DashboardView, { loading: false, snapshot, schedule, currentDate: new Date("2026-09-15T09:00:00+08:00") }));
    expect(screen.queryByText("今日已结束课程")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "已结束 1 节 · 展开" }));
    expect(screen.getByText("今日已结束课程")).toBeDefined();
    await screen.findByText("近期没有待完成的截止事项");
    expect(screen.queryByText("已完成作业")).toBeNull();
  });

  it("only shows holidays and makeup days in the next seven days", async () => {
    const academicCalendar = { loadSettings: vi.fn().mockResolvedValue({
      makeupDays: [{ date: "2026-09-20", weekday: 1, source: "builtin" }, { date: "2026-02-01", weekday: 2, source: "builtin" }],
      statutoryHolidays: [{ date: "2026-09-18", label: "近期假期" }, { date: "2026-10-01", label: "远期假期" }]
    }) } as unknown as NonNullable<Parameters<typeof DashboardView>[0]["academicCalendar"]>;
    render(createElement(DashboardView, { loading: false, snapshot: createUpcomingSnapshot(), academicCalendar, currentDate: new Date("2026-09-15T09:00:00+08:00") }));
    expect(await screen.findByText("近期假期", { exact: false })).toBeDefined();
    expect(screen.queryByText("远期假期", { exact: false })).toBeNull();
    expect(screen.queryByText("02月01日")).toBeNull();
  });
});
