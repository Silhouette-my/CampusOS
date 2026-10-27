import { useEffect, useMemo, useRef, useState } from "react";
import type {
  AcademicCalendarConfigData,
  AcademicCourseCatalogData,
  AcademicPracticeData,
  AcademicTimetableData,
  AcademicTimetableSessionContext,
  CapabilityRecord,
  PluginCapabilityClient,
  PluginComponentProps
} from "@campusos/shared";
import {
  academicSemesterKey,
  academicSemesterKeyFromLabel,
  academicSemesterNumberForSeason,
  formatAcademicSemesterLabel,
  mergeAcademicTimetableSessions,
  selectAcademicSemesterWindow
} from "@campusos/shared";
import { Component as AcademicGradesView } from "./GradesView";
import { Component as ExamCountdownView } from "./ExamCountdownView";
import { TimetableGrid } from "./TimetableGrid";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { PageHeader, PageTabs } from "@/components/ui/page-header";

type AcademicSection = "timetable" | "courses" | "exams" | "grades" | "practice";

const academicSections: ReadonlyArray<{ id: AcademicSection; label: string }> = [
  { id: "timetable", label: "课表" },
  { id: "courses", label: "课程" },
  { id: "exams", label: "考试" },
  { id: "grades", label: "成绩" },
  { id: "practice", label: "素拓" }
];

const numberFormatter = new Intl.NumberFormat("zh-CN", {
  maximumFractionDigits: 2
});

const readRecords = async <T,>(
  capabilities: PluginCapabilityClient,
  capability: Parameters<PluginCapabilityClient["read"]>[0]
): Promise<CapabilityRecord<T>[]> => capabilities.read<T>(capability);

interface TimetableSemester {
  key: string;
  academicYearStart: number;
  semesterNumber: 1 | 2;
  label: string;
  sessions: AcademicTimetableSessionContext[];
}

const buildTimetableSemesters = (
  records: readonly CapabilityRecord<AcademicTimetableData>[]
): TimetableSemester[] => {
  const grouped = new Map<
    string,
    Omit<TimetableSemester, "label" | "sessions"> & {
      sessions: AcademicTimetableSessionContext[];
    }
  >();

  for (const record of records) {
    for (const term of record.data?.terms ?? []) {
      const semesterNumber = academicSemesterNumberForSeason(term.season);
      if (semesterNumber === null) continue;
      const key = academicSemesterKey(term.academicYearStart, semesterNumber);
      const semester = grouped.get(key) ?? {
        key,
        academicYearStart: term.academicYearStart,
        semesterNumber,
        sessions: []
      };
      for (const session of term.sessions) {
        semester.sessions.push({
          session,
          providerId: record.providerId,
          academicYearStart: term.academicYearStart,
          semesterNumber
        });
      }
      grouped.set(key, semester);
    }
  }

  return [...grouped.values()]
    .map((semester) => ({
      ...semester,
      label: formatAcademicSemesterLabel(
        semester.academicYearStart,
        semester.semesterNumber
      ),
      sessions: mergeAcademicTimetableSessions(semester.sessions)
    }))
    .sort(
      (left, right) =>
        right.academicYearStart - left.academicYearStart ||
        right.semesterNumber - left.semesterNumber
    );
};

interface AcademicViewCache {
  timetableRecords: CapabilityRecord<AcademicTimetableData>[] | null;
  calendar: AcademicCalendarConfigData | null;
  catalogRecords: CapabilityRecord<AcademicCourseCatalogData>[] | null;
  practiceRecords: CapabilityRecord<AcademicPracticeData>[] | null;
}

const academicViewCache: AcademicViewCache = {
  timetableRecords: null,
  calendar: null,
  catalogRecords: null,
  practiceRecords: null
};

const catalogSemesterKey = (
  course: AcademicCourseCatalogData["courses"][number]
): string | null => {
  const labeledKey = course.semesterLabel
    ? academicSemesterKeyFromLabel(course.semesterLabel)
    : null;
  if (labeledKey?.endsWith(":short")) return labeledKey;
  if (course.academicYearStart !== null && course.season) {
    const semesterNumber = academicSemesterNumberForSeason(course.season);
    return semesterNumber === null
      ? labeledKey
      : academicSemesterKey(course.academicYearStart, semesterNumber);
  }
  return labeledKey;
};

export const resetAcademicViewCache = (): void => {
  academicViewCache.timetableRecords = null;
  academicViewCache.calendar = null;
  academicViewCache.catalogRecords = null;
  academicViewCache.practiceRecords = null;
};

const TimetablePanel = ({
  capabilities,
  snapshot,
  navigationTarget
}: PluginComponentProps): JSX.Element => {
  const [records, setRecords] = useState<
    CapabilityRecord<AcademicTimetableData>[]
  >(() => snapshot?.academicTimetable?.records?.length
    ? snapshot.academicTimetable.records
    : academicViewCache.timetableRecords ?? []);
  const [calendar, setCalendar] = useState<AcademicCalendarConfigData | null>(
    () => snapshot?.academicTimetable?.calendar ?? academicViewCache.calendar
  );
  const [termKey, setTermKey] = useState("");
  const [summerOnly, setSummerOnly] = useState(false);
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !snapshot?.academicTimetable?.records.length && !academicViewCache.timetableRecords?.length);

  useEffect(() => {
    let active = true;
    const persisted = snapshot?.academicTimetable;
    if (persisted?.records.length) {
      academicViewCache.timetableRecords = persisted.records;
      academicViewCache.calendar = persisted.calendar;
      setRecords(persisted.records);
      setCalendar(persisted.calendar);
      setLoading(false);
    } else if (!academicViewCache.timetableRecords?.length) {
      setLoading(true);
    }
    void Promise.allSettled([
      readRecords<AcademicTimetableData>(capabilities, "academic.timetable@1"),
      readRecords<AcademicCalendarConfigData>(
        capabilities,
        "academic.calendar-config@1"
      )
    ]).then(([timetableResult, calendarResult]) => {
      if (!active) return;
      setLoading(false);
      if (timetableResult.status === "rejected") {
        if (!academicViewCache.timetableRecords) setRecords([]);
        setError(
          timetableResult.reason instanceof Error
            ? timetableResult.reason.message
            : "课表读取失败。"
        );
      } else {
        const hasData = timetableResult.value.some(record =>
          record.data?.terms.some((term) => term.sessions.length > 0)
        );
        if (hasData || !academicViewCache.timetableRecords?.length) {
          academicViewCache.timetableRecords = timetableResult.value;
          setRecords(timetableResult.value);
        }
        setError(hasData ? null : academicViewCache.timetableRecords?.length ? "本次未获取到新课表，继续显示本地快照。" : null);
      }
      if (calendarResult.status === "fulfilled") {
        const cal = calendarResult.value.find((record) => record.data?.quarters.length)?.data ?? null;
        if (cal) {
          academicViewCache.calendar = cal;
          setCalendar(cal);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [capabilities, snapshot?.generatedAt]);

  const semesters = useMemo(() => buildTimetableSemesters(records), [records]);
  const calendarSelection = useMemo(
    () =>
      calendar
        ? selectAcademicSemesterWindow(
            calendar.quarters,
            snapshot?.generatedAt ?? new Date().toISOString()
          )
        : null,
    [calendar, snapshot?.generatedAt]
  );
  const defaultKey = calendarSelection
    ? academicSemesterKey(
        calendarSelection.academicYearStart,
        calendarSelection.semesterNumber
      )
    : "";
  const fallbackKey =
    semesters.find((semester) => semester.sessions.length > 0)?.key ??
    semesters[0]?.key ??
    "";
  const selectedKey = semesters.some((semester) => semester.key === termKey)
    ? termKey
    : semesters.some((semester) => semester.key === defaultKey)
      ? defaultKey
      : fallbackKey;
  const selected =
    semesters.find((semester) => semester.key === selectedKey) ?? null;
  const visibleSessions = selected?.sessions.filter(
    ({ session }) => !summerOnly || session.secondHalf
  ) ?? [];

  // Merge the same course (same provider + course + teacher) that meets at
  // different times into one row; slots are ordered by weekday then period,
  // and rows by their earliest slot.
  const mergedRows = useMemo(() => {
    interface MergedSlot {
      dayOfWeek: number;
      periods: number[];
      weekPattern: string;
    }
    interface MergedRow {
      key: string;
      courseName: string;
      teacher: string;
      locations: Set<string>;
      weekPatterns: Set<string>;
      slots: MergedSlot[];
    }
    const groups = new Map<string, MergedRow>();
    for (const { providerId, session } of visibleSessions) {
      const key = `${providerId}::${session.courseName}::${session.teacher}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          key,
          courseName: session.courseName,
          teacher: session.teacher,
          locations: new Set(),
          weekPatterns: new Set(),
          slots: []
        };
        groups.set(key, group);
      }
      group.locations.add(session.location ?? "地点待定");
      group.weekPatterns.add(session.weekPattern);
      group.slots.push({
        dayOfWeek: session.dayOfWeek,
        periods: session.periods,
        weekPattern: session.weekPattern
      });
    }
    const rows = [...groups.values()];
    for (const row of rows) {
      row.slots.sort(
        (left, right) =>
          left.dayOfWeek - right.dayOfWeek ||
          Math.min(...left.periods) - Math.min(...right.periods)
      );
    }
    rows.sort((left, right) => {
      const leftFirst = left.slots[0];
      const rightFirst = right.slots[0];
      if (!leftFirst || !rightFirst) return 0;
      return (
        leftFirst.dayOfWeek - rightFirst.dayOfWeek ||
        Math.min(...leftFirst.periods) - Math.min(...rightFirst.periods)
      );
    });
    return rows;
  }, [visibleSessions]);

  const weekPatternLabel = (value: string): string =>
    value === "all" ? "全周" : value === "odd" ? "单周" : "双周";

  // Jump-to-locate from the global search: select the course's semester, then
  // scroll to + flash-highlight the merged row for that course.
  const pendingCourseRef = useRef<string | null>(null);

  useEffect(() => {
    if (navigationTarget?.viewId !== "academic" || !navigationTarget.entityId) return;
    pendingCourseRef.current = navigationTarget.entityId;
    const targetSemester = navigationTarget.semester;
    if (targetSemester && semesters.some((semester) => semester.key === targetSemester)) {
      setTermKey(targetSemester);
    }
  }, [navigationTarget, semesters]);

  useEffect(() => {
    const courseName = pendingCourseRef.current;
    if (!courseName) return;
    const raf = requestAnimationFrame(() => {
      const el = document.querySelector(
        `[data-course-name="${CSS.escape(courseName)}"]`
      );
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.add("is-search-highlight");
        window.setTimeout(() => el.classList.remove("is-search-highlight"), 1600);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [selectedKey, semesters]);

  return (
    <section className="academic-panel" aria-label="课表">
      <div className="academic-panel-heading">
        <div>
          <h2>课表</h2>
        </div>
        {semesters.length > 0 ? (
          <label className="academic-select-label">
            <span>学期</span>
            <select
              aria-label="学期"
              value={selectedKey}
              onChange={(event) => {
                setTermKey(event.target.value);
                setSummerOnly(false);
              }}
            >
              {semesters.map((semester) => (
                <option key={semester.key} value={semester.key}>
                  {semester.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {selected?.semesterNumber === 2 ? (
          <label className="academic-select-label academic-checkbox-label">
            <input
              type="checkbox"
              checked={summerOnly}
              onChange={(event) => setSummerOnly(event.target.checked)}
            />
            <span>只看短学期</span>
          </label>
        ) : null}
        <div className="segmented timetable-layout-switch" role="group" aria-label="课表显示方式">
          <button type="button" aria-pressed={layout === "grid"} onClick={() => setLayout("grid")}>周网格</button>
          <button type="button" aria-pressed={layout === "list"} onClick={() => setLayout("list")}>列表</button>
        </div>
      </div>
      {error ? (
        <p className="panel-error" role="alert">
          {error}
        </p>
      ) : null}
      {loading ? (
        <article className="panel-card" aria-live="polite">
          <h2>正在读取</h2>
          <p className="muted">正在读取课表…</p>
        </article>
      ) : null}
      {!loading && !selected ? (
        <p className="muted">当前没有可用课表。</p>
      ) : !loading && visibleSessions.length === 0 ? (
        <p className="muted">
          {summerOnly ? "这个学期暂时没有短学期课程安排。" : "这个学期暂时没有课程安排。"}
        </p>
      ) : layout === "grid" ? (
        <TimetableGrid
          sessions={visibleSessions}
          periodTimes={calendar?.periodTimes}
          today={((new Date().getDay() + 6) % 7) + 1}
        />
      ) : (
        <ul className="academic-record-list">
          {mergedRows.map((row) => (
            <li key={row.key} data-course-name={row.courseName} className="academic-record-row">
              <div>
                <strong>{row.courseName}</strong>
                <span className="meta-line">
                  {row.slots.map((slot) => `周${slot.dayOfWeek} · 第 ${slot.periods.join(", ")} 节`).join("、")}
                  {row.weekPatterns.size === 1
                    ? ` · ${weekPatternLabel([...row.weekPatterns][0]!)}`
                    : ""}
                </span>
              </div>
              <div className="row-side">
                <strong>{row.teacher}</strong>
                <span className="meta-line">{[...row.locations].join("、")}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
};

const CourseCatalogPanel = ({
  capabilities,
  snapshot,
  navigationTarget
}: PluginComponentProps): JSX.Element => {
  const [records, setRecords] = useState<
    CapabilityRecord<AcademicCourseCatalogData>[]
  >(() => academicViewCache.catalogRecords ?? []);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [semesterKey, setSemesterKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !academicViewCache.catalogRecords);

  useEffect(() => {
    let active = true;
    if (!academicViewCache.catalogRecords) {
      setLoading(true);
    }
    void capabilities
      .read<AcademicCourseCatalogData>("academic.course-catalog@1")
      .then((next) => {
        if (!active) return;
        setLoading(false);
        academicViewCache.catalogRecords = next;
        setRecords(next);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (active) {
          setLoading(false);
          setError(
            reason instanceof Error ? reason.message : "课程目录读取失败。"
          );
        }
      });
    return () => {
      active = false;
    };
  }, [capabilities, snapshot?.generatedAt]);

  const courses = useMemo(
    () =>
      records.flatMap((record) =>
        (record.data?.courses ?? []).map((course) => ({
          ...course,
          key: `${record.providerId}:${course.sourceId}`,
          semesterKey: catalogSemesterKey(course)
        }))
      ),
    [records]
  );
  const currentSemesterKey = snapshot?.term?.label
    ? academicSemesterKeyFromLabel(snapshot.term.label)
    : null;
  const semesterOptions = [...new Map(courses
    .filter((course): course is typeof course & { semesterKey: string } => course.semesterKey !== null)
    .map((course) => [course.semesterKey, course.semesterLabel ?? course.semesterKey])).entries()]
    .sort(([left], [right]) => right.localeCompare(left));
  if (currentSemesterKey && !semesterOptions.some(([key]) => key === currentSemesterKey)) {
    semesterOptions.unshift([currentSemesterKey, `${snapshot?.term.label} · 暂无课程`]);
  }
  useEffect(() => {
    if (navigationTarget?.viewId !== "academic") return;
    const explicitSemesterKey = navigationTarget.semester
      ? navigationTarget.semester.includes(":")
        ? navigationTarget.semester
        : academicSemesterKeyFromLabel(navigationTarget.semester)
      : null;
    if (explicitSemesterKey) setSemesterKey(explicitSemesterKey);
    if (!navigationTarget.entityId) return;
    const matchesTarget = (course: (typeof courses)[number]): boolean =>
      course.key === navigationTarget.entityId ||
      course.sourceId === navigationTarget.entityId ||
      course.courseName === navigationTarget.entityId;
    const target = courses.find((course) =>
      matchesTarget(course) && course.semesterKey === explicitSemesterKey
    ) ?? courses.find((course) =>
      matchesTarget(course) && course.semesterKey === currentSemesterKey
    ) ?? courses.find(matchesTarget);
    if (target?.semesterKey && !explicitSemesterKey) setSemesterKey(target.semesterKey);
  }, [courses, currentSemesterKey, navigationTarget]);
  const selectedSemesterKey =
    semesterKey === "all" || semesterOptions.some(([key]) => key === semesterKey)
      ? semesterKey
      : currentSemesterKey ?? "all";
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = courses.filter((course) =>
    (selectedSemesterKey === "all" || course.semesterKey === selectedSemesterKey) &&
    `${course.courseName} ${course.courseCode ?? ""} ${
      course.semesterLabel ?? ""
    }`
      .toLowerCase()
      .includes(normalizedQuery)
  );
  const selected =
    filtered.find((course) => course.key === selectedId) ?? filtered[0] ?? null;

  return (
    <section className="academic-panel" aria-label="课程目录">
      <div className="academic-panel-heading">
        <div>
          <h2>课程目录</h2>
        </div>
        <select
          aria-label="课程学期"
          value={selectedSemesterKey}
          onChange={(event) => {
            setSemesterKey(event.target.value);
            setSelectedId(null);
          }}
        >
          {currentSemesterKey ? <option value={currentSemesterKey}>本学期</option> : null}
          <option value="all">全部学期</option>
          {semesterOptions
            .filter(([key]) => key !== currentSemesterKey)
            .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <Input
          className="w-[min(280px,42vw)]"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="搜索课程、代码或学期"
          aria-label="搜索课程"
        />
      </div>
      {error ? (
        <p className="panel-error" role="alert">
          {error}
        </p>
      ) : null}
      {loading ? (
        <article className="panel-card" aria-live="polite">
          <h2>正在读取</h2>
          <p className="muted">正在读取课程目录…</p>
        </article>
      ) : null}
      <div className="academic-course-layout">
        <ul className="academic-record-list academic-course-list">
          {filtered.map((course) => (
            <li key={course.key}>
              <button
                type="button"
                className={
                  course.key === selected?.key
                    ? "academic-course-option is-active"
                    : "academic-course-option"
                }
                onClick={() => setSelectedId(course.key)}
              >
                <strong>{course.courseName}</strong>
                <span className="meta-line">
                  {course.courseCode ?? course.realId ?? "课程代码未返回"} · {" "}
                  {course.semesterLabel ?? "学期待确认"} · {" "}
                  {course.derivedOnly ? "学分待出" : `${numberFormatter.format(course.credit)} 学分`}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {selected ? (
          <article className="academic-course-detail">
            <h3>{selected.courseName}</h3>
            <dl className="academic-detail-list">
              <div>
                <dt>课程代码</dt>
                <dd>{selected.courseCode ?? "未返回"}</dd>
              </div>
              <div>
                <dt>教师</dt>
                <dd>{selected.teachers.join("、") || "未返回"}</dd>
              </div>
              <div>
                <dt>学分</dt>
                <dd>{selected.derivedOnly ? "待出（暂无成绩记录）" : numberFormatter.format(selected.credit)}</dd>
              </div>
              <div>
                <dt>学期</dt>
                <dd>{selected.semesterLabel ?? "待确认"}</dd>
              </div>
              <div>
                <dt>考试</dt>
                <dd>
                  {selected.examSourceIds.length > 0
                    ? `${selected.examSourceIds.length} 条`
                    : "无记录"}
                </dd>
              </div>
            </dl>
          </article>
        ) : (
          <p className="muted">没有匹配的课程。</p>
        )}
      </div>
    </section>
  );
};

const PracticePanel = ({
  capabilities,
  snapshot,
  onRefresh,
  loading: workspaceLoading
}: PluginComponentProps): JSX.Element => {
  const [records, setRecords] = useState<CapabilityRecord<AcademicPracticeData>[]>(
    () => academicViewCache.practiceRecords ?? []
  );
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(() => !academicViewCache.practiceRecords);
  const [refreshRequest, setRefreshRequest] = useState(0);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    let active = true;
    if (!academicViewCache.practiceRecords) {
      setLoading(true);
    }
    void capabilities
      .read<AcademicPracticeData>("practice.records@1")
      .then((next) => {
        if (!active) return;
        setLoading(false);
        academicViewCache.practiceRecords = next;
        setRecords(next);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (active) {
          setLoading(false);
          setError(reason instanceof Error && /插件|能力|绑定|认证|账号/.test(reason.message)
            ? "请在设置中连接统一身份认证，并确认学业模块已启用。"
            : "素拓记录读取失败，请重新同步。已有记录仍保留在下方。");
        }
      });
    return () => {
      active = false;
    };
  }, [capabilities, snapshot?.generatedAt, refreshRequest]);

  const selectedRecord = records.find((record) => record.data) ?? records[0];
  const data = selectedRecord?.data ?? null;
  const stateLabel = selectedRecord ? { live: "已同步", cache: "上次同步记录", fallback: "部分数据可用", unavailable: "暂不可用" }[selectedRecord.state] : null;
  const message = selectedRecord?.message && /插件|能力|绑定/.test(selectedRecord.message)
    ? "请在设置中连接统一身份认证，并确认学业模块已启用。"
    : selectedRecord?.message;
  const refresh = async (): Promise<void> => {
    setRefreshing(true);
    try {
      await onRefresh();
      setRefreshRequest((value) => value + 1);
    } catch {
      setError("素拓同步失败，请检查连接后重试。已有记录仍保留在下方。");
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <section className="academic-panel" aria-label="素质拓展实践">
      <div className="academic-panel-heading">
        <div>
          <h2>素拓实践</h2>
        </div>
        <Button type="button" disabled={loading || refreshing || workspaceLoading} onClick={() => void refresh()}>{refreshing ? "正在同步" : "重新同步"}</Button>
      </div>
      {stateLabel ? <p className="meta-line">{stateLabel} · {new Date(selectedRecord!.updatedAt).toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })}</p> : null}
      {message ? <p className="muted" role={selectedRecord?.state === "unavailable" ? "alert" : "status"}>{message}</p> : null}
      {error ? (
        <p className="panel-error" role="alert">
          {error}
        </p>
      ) : null}
      {loading ? (
        <article className="panel-card" aria-live="polite">
          <h2>正在读取</h2>
          <p className="muted">正在读取素拓实践…</p>
        </article>
      ) : !data ? (
        <p className="muted">{error || message ? "可重新同步，或前往设置检查账号连接。" : "请在设置中连接统一身份认证，再同步素拓记录。"}</p>
      ) : (
        <>
          {data.summary ? (
            <div className="academic-stat-strip">
              <span>
                第二课堂
                <strong>{numberFormatter.format(data.summary.secondClassPoints)}</strong>
              </span>
              <span>
                第三课堂
                <strong>{numberFormatter.format(data.summary.thirdClassPoints)}</strong>
              </span>
              <span>
                第四课堂
                <strong>{numberFormatter.format(data.summary.fourthClassPoints)}</strong>
              </span>
              <span>
                合计
                <strong>{numberFormatter.format(data.summary.totalPoints)}</strong>
              </span>
            </div>
          ) : null}
          {data.records.length === 0 ? <p className="muted">{data.detailsAvailable ? "本次同步成功，暂无素拓项目记录。" : "项目明细暂不可用，当前仅显示可用汇总。"}</p> : null}
          <ul className="academic-record-list">
            {data.records.map((record) => (
              <li key={record.sourceId} className="academic-record-row">
                <div>
                  <strong>{record.projectName}</strong>
                  <span className="meta-line">
                    {record.categoryName} · {record.projectType} · {record.statusLabel}
                  </span>
                </div>
                <div className="row-side">
                  <strong>
                    {record.score >= 0
                      ? numberFormatter.format(record.score)
                      : "待评分"}
                  </strong>
                  <span className="meta-line">
                    {record.approved ? "审核通过" : "未通过"}
                  </span>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
};

export const AcademicView = (props: PluginComponentProps): JSX.Element => {
  const [section, setSection] = useState<AcademicSection>("timetable");
  const term = props.snapshot?.term;

  return (
    <section className="module-workspace academic-module-workspace">
      <PageHeader
        title="学业"
        meta={term ? (
          <>
            <strong>{term.label}</strong>
            {term.phase === "active" && term.currentWeek ? <span>第 {term.currentWeek} 周</span> : null}
          </>
        ) : undefined}
        tabs={<PageTabs label="学业视图" value={section} onChange={setSection} items={academicSections} />}
      />

      {section === "timetable" ? <TimetablePanel {...props} /> : null}
      {section === "courses" ? <CourseCatalogPanel {...props} /> : null}
      {section === "exams" ? <ExamCountdownView {...props} /> : null}
      {section === "grades" ? <AcademicGradesView {...props} /> : null}
      {section === "practice" ? <PracticePanel {...props} /> : null}
    </section>
  );
};
