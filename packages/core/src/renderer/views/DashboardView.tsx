import {
  classifyAcademicTerm,
  formatCountdown,
  type CalendarEventPersonalization,
  type CampusCourseSession,
  type CampusDeadline,
  type CampusPriority,
  type CampusWorkspaceSnapshot
} from "@campusos/shared";
import type { ScheduleBridge } from "../../shared/scheduleBridge";
import { useEffect, useRef, useState } from "react";
import {
  formatDateTime,
  formatRelativeToNow,
  formatTimeRange
} from "../lib/formatters";
import { Skeleton } from "../components/ui/skeleton";
import { Button } from "../components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { classifyHubItemTerm, HubPanel } from "../components/HubPanel";
import type { HubBridge } from "../../shared/hubBridge";
import { InboxPanel } from "../components/InboxPanel";
import { HubToolsPanel } from "../components/HubToolsPanel";
import { SiteCapturePanel } from "../components/SiteCapturePanel";
import type { HubSiteBridge } from "../../shared/hubSiteBridge";
import { AXCapturePanel } from "../components/AXCapturePanel";
import type { HubAxBridge } from "../../shared/hubAxBridge";
import type { HubInboxBridge } from "../../shared/hubInboxBridge";
import type { HubToolsBridge } from "../../shared/hubToolsBridge";
import type { AiAssistantBridge } from "../../shared/assistantBridge";
import {
  exportElementAsPng,
  exportViewAsMarkdown
} from "../lib/exportView";

interface DashboardViewProps {
  loading: boolean;
  snapshot: CampusWorkspaceSnapshot | null;
  academicCalendar?: import("@campusos/shared").AcademicCalendarBridge;
  schedule?: ScheduleBridge;
  hub?: HubBridge;
  inbox?: HubInboxBridge;
  hubTools?: HubToolsBridge;
  siteCapture?: HubSiteBridge;
  hubAx?: HubAxBridge;
  assistant?: AiAssistantBridge;
  currentDate?: Date;
}

interface MakeupDayInfo {
  date: string;
  weekday: number;
  source: "builtin" | "manual";
}

interface HolidayInfo {
  date: string;
  label: string;
}

type CourseState = "complete" | "current" | "next" | "later";

const pageDateFormatter = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai",
  month: "long",
  day: "numeric",
  weekday: "long"
});

const shanghaiDateFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

const priorityLabelMap: Record<CampusPriority, string> = {
  routine: "常规",
  important: "重要",
  urgent: "紧急"
};

const deadlineKindLabelMap: Record<CampusDeadline["kind"], string> = {
  assignment: "作业",
  exam: "考试"
};

const getCourseStates = (
  courses: CampusCourseSession[],
  now: number
): Map<string, CourseState> => {
  const states = new Map<string, CourseState>();
  let nextCourseFound = false;

  for (const course of courses) {
    const startsAt = Date.parse(course.startAt);
    const endsAt = Date.parse(course.endAt);

    if (now >= startsAt && now <= endsAt) {
      states.set(course.id, "current");
    } else if (endsAt < now) {
      states.set(course.id, "complete");
    } else if (!nextCourseFound) {
      states.set(course.id, "next");
      nextCourseFound = true;
    } else {
      states.set(course.id, "later");
    }
  }

  return states;
};

const sortCourses = (courses: CampusCourseSession[]): CampusCourseSession[] =>
  [...courses].sort(
    (left, right) => Date.parse(left.startAt) - Date.parse(right.startAt)
  );

const sortDeadlines = (deadlines: CampusDeadline[]): CampusDeadline[] =>
  [...deadlines].sort(
    (left, right) => Date.parse(left.dueAt) - Date.parse(right.dueAt)
  );

const DAY_MS = 86_400_000;

const PREVIEW_LIMIT = 6;
const openSchedule = (): void => {
  window.dispatchEvent(new CustomEvent("campusos:navigate", { detail: "schedule" }));
};

const DashboardSkeleton = (): JSX.Element => (
  <section className="page-shell" aria-busy="true" aria-label="正在加载总览">
    <header className="page-heading">
      <div>
        <Skeleton className="h-9 w-28" />
        <Skeleton className="mt-3 h-4 w-40" />
      </div>
    </header>
    <div className="dashboard-layout">
      <div className="content-section">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="mt-4 h-80 w-full" />
      </div>
      <div className="content-section">
        <Skeleton className="h-5 w-24" />
        <Skeleton className="mt-4 h-80 w-full" />
      </div>
    </div>
  </section>
);

export const DashboardView = ({
  loading,
  snapshot,
  academicCalendar,
  schedule,
  hub,
  inbox,
  hubTools,
  siteCapture,
  hubAx,
  assistant,
  currentDate: propCurrentDate
}: DashboardViewProps): JSX.Element => {
  const [currentDate, setCurrentDate] = useState(() => propCurrentDate ?? new Date());
  const [makeupDays, setMakeupDays] = useState<MakeupDayInfo[]>([]);
  const [holidays, setHolidays] = useState<HolidayInfo[]>([]);
  const [personalizations, setPersonalizations] = useState<Record<string, CalendarEventPersonalization>>({});
  const pageRef = useRef<HTMLElement | null>(null);
  const [exportBusy, setExportBusy] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [activeSection, setActiveSection] = useState("today");
  const [visitedSections, setVisitedSections] = useState(["today"]);
  const [showCompletedCourses, setShowCompletedCourses] = useState(false);
  const [termScopeRequest, setTermScopeRequest] = useState<{ scope: "current" | "other" | "unknown" | "all"; requestId: number }>();

  useEffect(() => {
    if (propCurrentDate) {
      setCurrentDate(propCurrentDate);
      return undefined;
    }
    const timer = setInterval(() => {
      setCurrentDate(new Date());
    }, 60000);
    return () => clearInterval(timer);
  }, [propCurrentDate]);

  useEffect(() => {
    const bridge = schedule ?? (window as unknown as { campusos?: { schedule?: ScheduleBridge } }).campusos?.schedule;
    if (!bridge?.loadPersonalizations) return undefined;
    let active = true;
    void bridge.loadPersonalizations().then((data: Record<string, CalendarEventPersonalization>) => {
      if (active) setPersonalizations(data);
    }).catch(() => undefined);
    const unsub = bridge.subscribe?.(() => {
      void bridge.loadPersonalizations?.().then((data: Record<string, CalendarEventPersonalization>) => {
        if (active) setPersonalizations(data);
      }).catch(() => undefined);
    });
    return () => { active = false; unsub?.(); };
  }, [schedule]);

  useEffect(() => {
    if (!academicCalendar) return undefined;
    const load = (): void => {
      void academicCalendar.loadSettings().then((record) => {
        setMakeupDays(record.makeupDays ?? []);
        setHolidays(record.statutoryHolidays ?? []);
      }).catch(() => undefined);
    };
    load();
    return undefined;
  }, [academicCalendar]);

  if (!snapshot) {
    return loading ? (
      <DashboardSkeleton />
    ) : (
      <section className="page-shell">
        <header className="page-heading">
          <div>
            <h1>总览</h1>
          </div>
        </header>
        <div className="quiet-empty-state">暂无数据</div>
      </section>
    );
  }

  const todayShanghaiKey = shanghaiDateFormatter.format(currentDate);
  const snapshotShanghaiKey = shanghaiDateFormatter.format(new Date(snapshot.generatedAt));
  const isSnapshotStale = snapshotShanghaiKey !== todayShanghaiKey;

  // 跨天后重新投影课程，避免仍显示上次同步当天的安排。
  const shouldProjectDynamically = Boolean(propCurrentDate) || isSnapshotStale;

  let rawCourses = snapshot.todayCourses ?? [];
  if (shouldProjectDynamically) {
    const dynamicCourses = (snapshot.courses ?? []).filter(
      (course) => shanghaiDateFormatter.format(new Date(course.startAt)) === todayShanghaiKey
    );
    rawCourses = dynamicCourses;
  }

  const courses = sortCourses(rawCourses.filter((course) =>
    shanghaiDateFormatter.format(new Date(course.startAt)) === todayShanghaiKey
  ));
  const now = currentDate.getTime();
  const courseStates = getCourseStates(courses, now);
  const deadlines = sortDeadlines(snapshot.deadlines);
  const isDeadlineCompleted = (deadline: CampusDeadline): boolean => Boolean(
    personalizations[`calendar:${deadline.id}`]?.completed ||
    personalizations[`deadline:${deadline.id}`]?.completed
  );
  const isLearningAssignment = (deadline: CampusDeadline): boolean => deadline.kind === "assignment" && deadline.sourceId === "learning-platform";
  const focusedDeadlines = deadlines.filter((deadline) => {
    if (!isLearningAssignment(deadline)) return true;
    const scope = classifyAcademicTerm(snapshot.term.label, deadline);
    return scope === "current" || (scope === "unknown" && !snapshot.hub);
  });
  const unknownAssignments = snapshot.hub?.items.filter((item) => item.workState !== "archived" && classifyHubItemTerm(item, snapshot.term.label) === "unknown").length ?? 0;
  const openTermScope = (scope: "other" | "unknown"): void => {
    setTermScopeRequest((previous) => ({ scope, requestId: (previous?.requestId ?? 0) + 1 }));
    setVisitedSections((sections) => sections.includes("assignments") ? sections : [...sections, "assignments"]);
    setActiveSection("assignments");
  };
  const recentDeadlines = focusedDeadlines.filter((deadline) => {
    const due = Date.parse(deadline.dueAt);
    return !isDeadlineCompleted(deadline) && due >= now - 7 * DAY_MS && due <= now + 7 * DAY_MS;
  });
  const completedCourses = courses.filter((course) => courseStates.get(course.id) === "complete");
  const visibleCourses = (showCompletedCourses ? courses : courses.filter((course) => courseStates.get(course.id) !== "complete")).slice(0, PREVIEW_LIMIT);
  const upcomingDateKey = shanghaiDateFormatter.format(new Date(now + 7 * DAY_MS));
  const upcomingHolidays = holidays.filter((day) => day.date >= todayShanghaiKey && day.date <= upcomingDateKey);
  const upcomingMakeupDays = makeupDays.filter((day) => day.date >= todayShanghaiKey && day.date <= upcomingDateKey);
  // 投影层因缺少可信时间丢弃的条目数；为 0 时不提示。
  const omittedCalendarItems = snapshot.sourceStates.reduce(
    (total, state) => total + (state.omittedItemCount ?? 0),
    0
  );
  // 本轮数据源降级且未返回事件时，界面显示的是上次成功抓取的数据。
  const retainedDegradedAt = snapshot.sourceStates
    .map((state) => state.retainedDegradedAt ?? null)
    .filter((value): value is string => value !== null)
    .sort()
    .at(-1) ?? null;

  const isTodayInShanghai = (iso: string): boolean => {
    return shanghaiDateFormatter.format(new Date(iso)) === todayShanghaiKey;
  };
  const todayDeadlines = focusedDeadlines.filter((deadline) => isTodayInShanghai(deadline.dueAt) && !isDeadlineCompleted(deadline));

  const exportMarkdown = async (): Promise<void> => {
    setExportBusy(true);
    setExportError(null);
    try {
      const courseRows = courses.map((course) => [
        formatTimeRange(course.startAt, course.endAt),
        course.title,
        course.location ?? "-",
        [course.instructor, course.courseCode].filter(Boolean).join(" · ") || "-"
      ]);
      const deadlineRows = deadlines.map((deadline) => [
        formatDateTime(deadline.dueAt),
        deadline.title,
        deadline.courseName ?? deadlineKindLabelMap[deadline.kind],
        priorityLabelMap[deadline.priority]
      ]);
      await exportViewAsMarkdown(
        {
          title: "总览导出",
          generatedAt: snapshot.generatedAt,
          sections: [
            {
              heading: "今日课程",
              rows: [
                ["时间", "课程", "地点", "教师 / 课号"],
                ...courseRows
              ]
            },
            {
              heading: "待办",
              rows: [
                ["截止", "事项", "课程", "优先级"],
                ...deadlineRows
              ]
            }
          ]
        },
        `总览导出-${new Date().toISOString().slice(0, 10)}`
      );
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : "Markdown 导出失败。");
    } finally {
      setExportBusy(false);
    }
  };

  const exportPng = async (): Promise<void> => {
    setExportBusy(true);
    setExportError(null);
    try {
      const element = pageRef.current;
      if (!element) throw new Error("总览视图暂不可导出。");
      await exportElementAsPng(
        element,
        `总览导出-${new Date().toISOString().slice(0, 10)}`
      );
    } catch (cause) {
      setExportError(cause instanceof Error ? cause.message : "图片导出失败。");
    } finally {
      setExportBusy(false);
    }
  };

  return (
    <section className="page-shell" ref={pageRef}>
      <header className="page-heading">
        <div>
          <h1>总览</h1>
          <p>{pageDateFormatter.format(currentDate)}</p>
        </div>
        <div className="term-context">
          <strong>{snapshot.term.label}</strong>
          <span>
            {snapshot.term.phase === "active" && snapshot.term.currentWeek
              ? `第 ${snapshot.term.currentWeek} 周`
              : snapshot.term.phase === "active"
                ? "学期进行中"
              : snapshot.term.phase === "upcoming"
                ? "未开始"
                : snapshot.term.phase === "unavailable"
                  ? "校历不可用"
                  : snapshot.term.currentWeek
                    ? `第 ${snapshot.term.currentWeek} 周 · 开发数据`
                    : "开发数据"}
          </span>
        </div>
        {activeSection === "today" ? <div className="schedule-actions">
          <Button
            variant="ghost"
            type="button"
            disabled={exportBusy}
            onClick={() => void exportMarkdown()}
          >
            导出 MD
          </Button>
          <Button
            variant="ghost"
            type="button"
            disabled={exportBusy}
            onClick={() => void exportPng()}
          >
            导出图片
          </Button>
        </div> : null}
      </header>
      {exportError ? (
        <p className="error-copy" role="alert">{exportError}</p>
      ) : null}

      <Tabs value={activeSection} onValueChange={(value) => {
        setActiveSection(value);
        setVisitedSections((sections) => sections.includes(value) ? sections : [...sections, value]);
      }} className="dashboard-tabs">
        <TabsList aria-label="总览分区" variant="line">
          <TabsTrigger value="today">今天</TabsTrigger>
          {snapshot.hub !== undefined ? <TabsTrigger value="assignments">作业核验</TabsTrigger> : null}
          {inbox ? <TabsTrigger value="inbox">收件箱</TabsTrigger> : null}
          {siteCapture || hubAx || hubTools ? <TabsTrigger value="tools">工具与连接</TabsTrigger> : null}
        </TabsList>
        <TabsContent value="today" forceMount hidden={activeSection !== "today"}>
      <div className="dashboard-focus-strip">
        <span>今日课程 <strong>{courses.length}</strong></span>
        <span>今日截止 <strong>{todayDeadlines.length}</strong></span>
        <Button variant="ghost" size="sm" onClick={openSchedule}>查看完整日程 →</Button>
      </div>
      {inbox?.todoHub ? <div className="dashboard-local-source">
        <div><strong>本地 TodoHub</strong><span>钉钉 · 微信 · QQ 候选与待处理消息</span></div>
        <Button variant="outline" size="sm" onClick={() => window.dispatchEvent(new CustomEvent("campusos:navigate", { detail: "local-inbox" }))}>打开本地收件箱 →</Button>
      </div> : null}
      <div className="dashboard-layout">
        <section className="content-section schedule-section" aria-labelledby="today-heading">
          <header className="section-heading">
            <h2 id="today-heading">今日课程</h2>
            <span>{courses.length - completedCourses.length} 节待上</span>
          </header>

          {visibleCourses.length === 0 ? (
            <div className="quiet-empty-state quiet-empty-compact">{courses.length ? "今天的课程已结束" : "今日暂无课程安排"}</div>
          ) : (
            <ol className="course-timeline">
              {visibleCourses.map((course) => {
                const state = courseStates.get(course.id) ?? "later";
                const stateLabel =
                  state === "current" ? "进行中" : state === "next" ? "下一节" : null;

                return (
                  <li key={course.id} className={`course-item is-${state}`}>
                    <div className="course-time">
                      <strong>{formatTimeRange(course.startAt, course.endAt)}</strong>
                      {stateLabel ? <span>{stateLabel}</span> : null}
                    </div>
                    <div className="timeline-marker" aria-hidden="true">
                      <span />
                    </div>
                    <div className="course-content">
                      <strong>{course.title}</strong>
                      <span>{course.location}</span>
                      {course.instructor || course.courseCode ? (
                        <small>
                          {[course.instructor, course.courseCode].filter(Boolean).join(" · ")}
                        </small>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
          {completedCourses.length > 0 ? <Button variant="ghost" size="sm" aria-expanded={showCompletedCourses} onClick={() => setShowCompletedCourses((value) => !value)}>{showCompletedCourses ? "收起已结束课程" : `已结束 ${completedCourses.length} 节 · 展开`}</Button> : null}
          {(showCompletedCourses ? courses.length : courses.length - completedCourses.length) > PREVIEW_LIMIT ? <Button variant="ghost" size="sm" onClick={openSchedule}>查看全部课程 →</Button> : null}
        </section>

        <section className="content-section todo-section" aria-labelledby="todo-heading">
          <header className="section-heading">
            <h2 id="todo-heading">近期截止</h2>
            <span>未来 7 天 · 含近 7 天逾期</span>
          </header>

          {retainedDegradedAt ? (
            <p className="todo-omitted-note" role="status">
              本轮数据源降级未返回事件，当前显示 {formatDateTime(retainedDegradedAt)} 抓取的数据。
            </p>
          ) : null}
          {omittedCalendarItems > 0 ? (
            <p className="todo-omitted-note" role="status">
              另有 {omittedCalendarItems} 项缺少可信时间，未写入日历。
            </p>
          ) : null}

          {recentDeadlines.length === 0 ? (
            <div className="quiet-empty-state quiet-empty-compact">近期没有待完成的截止事项</div>
          ) : (
            <ol className="todo-list">
              {recentDeadlines.slice(0, PREVIEW_LIMIT).map((deadline) => (
                <li key={deadline.id} className="todo-item">
                  <span
                    className={`priority-mark priority-${deadline.priority}`}
                    aria-label={priorityLabelMap[deadline.priority]}
                  />
                  <div className="todo-content">
                    <strong>{deadline.title}</strong>
                    <span>{deadline.courseName ?? deadlineKindLabelMap[deadline.kind]}</span>
                  </div>
                  <div className="todo-deadline">
                    <strong>{formatCountdown(deadline.dueAt, false, now) || formatRelativeToNow(deadline.dueAt)}</strong>
                    <span>{formatDateTime(deadline.dueAt)}</span>
                  </div>
                </li>
              ))}
            </ol>
          )}
          {deadlines.length > 0 ? <Button variant="ghost" size="sm" onClick={openSchedule}>{recentDeadlines.length > PREVIEW_LIMIT ? `查看其余 ${recentDeadlines.length - PREVIEW_LIMIT} 项及完整日程 →` : "全部截止事项与历史 →"}</Button> : null}
          {unknownAssignments > 0 ? <Button variant="outline" size="sm" onClick={() => openTermScope("unknown")}>学期待确认 {unknownAssignments} 项 →</Button> : null}
          {snapshot.hub && deadlines.some((deadline) => isLearningAssignment(deadline) && classifyAcademicTerm(snapshot.term.label, deadline) === "other") ? <Button variant="ghost" size="sm" onClick={() => openTermScope("other")}>查看其他学期作业 →</Button> : null}
        </section>
        {upcomingMakeupDays.length > 0 || upcomingHolidays.length > 0 ? (
          <section className="content-section makeup-card" aria-labelledby="makeup-heading">
            <header className="section-heading">
              <h2 id="makeup-heading">近期调休</h2>
              <span>未来 7 天</span>
            </header>
            <div className="makeup-card-body">
              {upcomingHolidays.map((holiday) => (
                <p key={`h-${holiday.date}`}><strong>{holiday.date.slice(5, 7)}月{holiday.date.slice(8, 10)}日</strong> {holiday.label}</p>
              ))}
              {upcomingMakeupDays.map((makeup) => (
                <p key={`m-${makeup.date}`}><strong>{makeup.date.slice(5, 7)}月{makeup.date.slice(8, 10)}日</strong> 补{["周一", "周二", "周三", "周四", "周五", "周六", "周日"][makeup.weekday - 1]}的课</p>
              ))}
            </div>
          </section>
        ) : null}
      </div>
        </TabsContent>
        {visitedSections.includes("assignments") ? <TabsContent value="assignments" forceMount hidden={activeSection !== "assignments"}><HubPanel hub={snapshot.hub} bridge={hub} now={currentDate} currentTermLabel={snapshot.term.label} termScopeRequest={termScopeRequest} /></TabsContent> : null}
        {visitedSections.includes("inbox") && inbox ? <TabsContent value="inbox" forceMount hidden={activeSection !== "inbox"}><InboxPanel key={snapshot.hub?.accountId ?? "local"} bridge={inbox} hub={snapshot.hub} assistant={assistant} /></TabsContent> : null}
        {visitedSections.includes("tools") ? <TabsContent value="tools" forceMount hidden={activeSection !== "tools"} className="dashboard-tools">
          {siteCapture ? <details><summary>网站采集</summary><SiteCapturePanel key={`sites:${snapshot.hub?.accountId ?? "local-manual"}`} bridge={siteCapture} accountId={snapshot.hub?.accountId ?? "local-manual"} /></details> : null}
          {hubAx ? <details><summary>桌面文字采集</summary><AXCapturePanel key={`ax:${snapshot.hub?.accountId ?? "local-manual"}`} bridge={hubAx} hub={snapshot.hub} /></details> : null}
          {hubTools ? <HubToolsPanel bridge={hubTools} hub={snapshot.hub} /> : null}
        </TabsContent> : null}
      </Tabs>
    </section>
  );
};
