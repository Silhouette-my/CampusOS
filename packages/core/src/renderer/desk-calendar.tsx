import { useEffect, useMemo, useState, useCallback, Fragment, useRef } from "react";
import { createRoot } from "react-dom/client";
import { extractMeetingNumber, isCalendarEventComplete } from "@campusos/shared";
import { useCalendarClock } from "./hooks/useCalendarClock";
import {
  addDays,
  buildMonthDays,
  dayKey,
  formatDateTime,
  formatTimeRange,
  fromShanghaiParts,
  getShanghaiDateParts,
  getShanghaiDayNumber,
  getShanghaiWeekday,
  groupEventsByDay,
  lunarOf,
  monthKey,
  naturalWeekNumber,
  startOfDay,
  startOfWeek,
  toDateInput,
  weekdayLabels,
  type Range
} from "./lib/deskCalendarDates";
import "./globals.css";
import "./theme.css";
import "./styles.css";
/* Desk-calendar overlay styles, loaded unlayered right after styles.css: this
 * window already loads styles.css twice (layered through globals.css, unlayered
 * here), so the overlay rules must stay unlayered and last to keep the cascade
 * position they had at the end of styles.css. */
import "./styles/desk-calendar.css";

// 独立桌历的视图与编辑合同；日期运算集中在 lib/deskCalendarDates。
type CalKind = "course" | "exam" | "deadline" | "task";
type RepeatType = "norepeat" | "days" | "weeks" | "weekdays" | "month" | "year";
type RepeatEndMode = "never" | "date" | "count";
type TaskType = "deadline" | "fixed";
type ReminderMode = "global" | "none" | "at-time" | "lead" | "custom";
interface ScheduleEvent {
  id: string;
  title: string;
  kind: CalKind;
  startAt: string;
  endAt: string;
  location?: string;
  seat?: string | null;
  note?: string;
  /** 由主进程提供的源教师信息（含旧快照适配），不随简介编辑改变。 */
  instructor?: string | null;
  taskId?: string;
  status?: string;
  zhiyunUrl?: string | null;
  origin: "local" | "upstream";
  occurrenceKey?: string;
  repeatType?: RepeatType;
  repeatPeriod?: number;
  repeatEndsOn?: string;
  repeatEndMode?: RepeatEndMode;
  repeatCount?: number | null;
  repeatWeekdays?: number[];
  reminderLeadMinutes?: number | null;
  reminderMode?: ReminderMode;
  reminderAt?: string | null;
  taskType?: TaskType;
  timeSpentMinutes?: number;
  timeNeededMinutes?: number;
  breakable?: boolean;
  blocksPlanning?: boolean;
}
type ViewMode = "month" | "week" | "day";

interface RawItem {
  id: string;
  title: string;
  date: string;
  kind: "course" | "exam" | "assignment" | "task";
  time?: string;
  note?: string;
  location?: string;
  seat?: string | null;
  instructor?: string | null;
  status?: string;
  zhiyunUrl?: string | null;
  origin: "local" | "upstream";
  startAt: string;
  endAt: string;
  taskId?: string;
  occurrenceKey?: string;
  repeatType?: RepeatType;
  repeatPeriod?: number;
  repeatEndsOn?: string;
  repeatEndMode?: RepeatEndMode;
  repeatCount?: number | null;
  repeatWeekdays?: number[];
  reminderLeadMinutes?: number | null;
  reminderMode?: ReminderMode;
  reminderAt?: string | null;
  taskType?: TaskType;
  timeSpentMinutes?: number;
  timeNeededMinutes?: number;
  breakable?: boolean;
  blocksPlanning?: boolean;
}
interface DeskCalendarSettings {
  showWeeks: boolean;
  showHolidays: boolean;
  showLunar: boolean;
  showFestival: boolean;
  showJieqi: boolean;
  showJiyi: boolean;
  glass: boolean;
  bgColor: string;
  opacity: number;
  colors: { calendar: string; cell: string; todayBorder: string; lunar: string; holiday: string };
  autoStart: boolean;
  campusAutoStartEnabled: boolean;
  locked: boolean;
}

interface CalData {
  today: string;
  items: RawItem[];
  holidays?: { date: string; label: string; holiday: boolean }[];
  weeks?: Record<string, number>;
  theme?: "light" | "dark" | "high-contrast";
  currentWeek?: number | null;
  courseReminderLeadMinutes?: number;
}

declare global {
  interface Window {
    deskCalendar?: {
      desktopLayer?: boolean;
      onDoubleClickTime?: (listener: (duration: number) => void) => () => void;
      openPanel?: (input: { kind: "edit"; form: TaskForm } | { kind: "settings" } | { kind: "info"; event: ScheduleEvent }) => Promise<void>;
      getPanel?: () => Promise<{ kind: "edit"; form: TaskForm } | { kind: "settings" } | { kind: "info"; event: ScheduleEvent }>;
      closePanel?: () => Promise<void>;
      dragStart?: () => void;
      resizeStart?: () => void;
      resizeMove?: () => void;
      resizeEnd?: () => void;
      onWheel?: (listener: (values: number[]) => void) => () => void;
      getCalendarData: (range?: { startAt: string; endAt: string }) => Promise<CalData>;
      subscribe: (cb: (d: CalData) => void) => () => void;
      setTransparency: (v: number) => void;
      moveWindow: (dx: number, dy: number) => void;
      dragEnd: () => void;
      closeWindow: () => void;
      getSettings: () => Promise<DeskCalendarSettings>;
      saveSettings: (patch: Partial<DeskCalendarSettings>) => Promise<DeskCalendarSettings>;
      subscribeSettings: (cb: (s: DeskCalendarSettings) => void) => () => void;
      onOpenSettings: (cb: () => void) => () => void;
      completeTask: (id: string, completed: boolean, occurrenceKey?: string) => Promise<{ ok: boolean; error?: string }>;
      openZhiyunClassroom: (input: { courseName: string; teacher?: string | null; startAt?: string | null; customUrl?: string | null }) => Promise<{ ok: boolean; matched: boolean; url: string | null; message?: string }>;
      saveEvent: (input: {
        id?: string;
        origin?: "local" | "upstream";
        taskId?: string;
        occurrenceKey?: string;
        editScope?: "single" | "future" | "series";
        date?: string;
        title?: string;
        completed?: boolean;
        completedAt?: string | null;
        zhiyunUrl?: string | null;
        repeatType?: RepeatType;
        repeatPeriod?: number;
        repeatEndsOn?: string;
        repeatEndMode?: RepeatEndMode;
        repeatCount?: number | null;
        repeatWeekdays?: number[];
        startAt?: string;
        endAt?: string;
        location?: string;
        note?: string;
        reminderLeadMinutes?: number;
        reminderMode?: ReminderMode;
        reminderAt?: string | null;
        type?: TaskType;
        timeSpentMinutes?: number;
        timeNeededMinutes?: number;
        breakable?: boolean;
        blocksPlanning?: boolean;
      }) => Promise<{ ok: boolean; error?: string }>;
    };
  }
}


const formatEventMeta = (event: ScheduleEvent): string =>
  event.kind === "deadline" ? `截止 ${formatDateTime(event.endAt)}` : formatTimeRange(event.startAt, event.endAt);
const eventClassName = (event: ScheduleEvent, isImminent = false): string =>
  `schedule-event schedule-event-${event.kind}${isCalendarEventComplete(event) ? " is-complete" : ""}${isImminent ? " is-imminent" : ""}`;

const REPEAT_OPTIONS: { value: RepeatType; label: string }[] = [
  { value: "norepeat", label: "不重复" },
  { value: "days", label: "每 N 天" },
  { value: "weeks", label: "每 N 周" },
  { value: "month", label: "每月" },
  { value: "year", label: "每年" }
];
const REMIND_UNITS = ["分钟", "小时", "天"] as const;

interface TaskForm {
  id?: string;
  origin: "local" | "upstream";
  taskId?: string;
  occurrenceKey?: string;
  editScope: "single" | "future" | "series";
  title: string;
  repeatType: RepeatType;
  repeatPeriod: number;
  repeatEndMode: RepeatEndMode;
  repeatEndsOn: string;
  repeatCount: number;
  repeatWeekdays: number[];
  startAt: string;
  endAt: string;
  location: string;
  instructor?: string | null;
  note: string;
  type: TaskType;
  timeSpentMinutes: number;
  timeNeededMinutes: number;
  breakable: boolean;
  blocksPlanning: boolean;
  reminderMode: ReminderMode;
  reminderAt: string;
  remindEnabled: boolean;
  remindValue: number;
  remindUnit: string;
}

const emptyForm = (date: string): TaskForm => ({
  origin: "local",
  editScope: "series",
  title: "",
  repeatType: "norepeat",
  repeatPeriod: 1,
  repeatEndMode: "never",
  repeatEndsOn: date,
  repeatCount: 10,
  repeatWeekdays: [1],
  startAt: `${date}T09:00`,
  endAt: `${date}T10:00`,
  location: "",
  note: "",
  type: "deadline",
  timeSpentMinutes: 0,
  timeNeededMinutes: 60,
  breakable: true,
  blocksPlanning: true,
  reminderMode: "global",
  reminderAt: `${date}T09:00`,
  remindEnabled: false,
  remindValue: 30,
  remindUnit: "分钟"
});

const DEFAULT_DESK_SETTINGS: DeskCalendarSettings = {
  showWeeks: true,
  showHolidays: true,
  showLunar: false,
  showFestival: false,
  showJieqi: false,
  showJiyi: false,
  glass: false,
  bgColor: "",
  opacity: 0.98,
  colors: { calendar: "", cell: "", todayBorder: "", lunar: "", holiday: "" },
  autoStart: false,
  campusAutoStartEnabled: false,
  locked: false
};

export default function DeskCalendar(): JSX.Element {
  useCalendarClock();
  const isPanel = new URLSearchParams(window.location.search).get("panel") === "1";
  const desktopLayer = window.deskCalendar?.desktopLayer && !isPanel;
  const windowDrag = useRef<{ x: number; y: number } | null>(null);
  const [data, setData] = useState<CalData>({ today: "", items: [] });
  const [settings, setSettings] = useState<DeskCalendarSettings>(DEFAULT_DESK_SETTINGS);
  const [showSettings, setShowSettings] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("month");
  const [cursor, setCursor] = useState<{ y: number; m: number; d: number } | null>(null);
  const [infoEvent, setInfoEvent] = useState<ScheduleEvent | null>(null);
  // 「打开智云课堂」的如实回执：未命中班级或唤起失败时告诉用户实际发生了什么。
  const [zhiyunNotice, setZhiyunNotice] = useState<string | null>(null);
  const [form, setForm] = useState<TaskForm | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const saveErrorRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (!form) setSaveError(null); }, [form]);
  useEffect(() => { if (saveError) saveErrorRef.current?.focus(); }, [saveError]);
  useEffect(() => { setZhiyunNotice(null); }, [infoEvent]);
  const [glass, setGlass] = useState(false);
  const [panelError, setPanelError] = useState<string | null>(null);
  const dataRequest = useRef(0);
  const [doubleClickTime, setDoubleClickTime] = useState(desktopLayer ? 500 : 250);
  useEffect(() => window.deskCalendar?.onDoubleClickTime?.(setDoubleClickTime), []);
  const openPanel = (input: Parameters<NonNullable<NonNullable<Window["deskCalendar"]>["openPanel"]>>[0]): void => {
    setPanelError(null);
    void window.deskCalendar?.openPanel?.(input).catch(() => setPanelError("窗口未能打开，请重试。"));
  };
  const editForm = (next: TaskForm): void => {
    if (desktopLayer) openPanel({ kind: "edit", form: next }); else setForm(next);
  };
  const closeForm = (): void => { if (isPanel) void window.deskCalendar?.closePanel?.(); else setForm(null); };
  const closeInfo = (): void => { if (isPanel) void window.deskCalendar?.closePanel?.(); else setInfoEvent(null); };
  const closeSettings = (): void => { if (isPanel) void window.deskCalendar?.closePanel?.(); else setShowSettings(false); };
  useEffect(() => {
    if (!isPanel) return;
    void window.deskCalendar?.getPanel?.().then((input) => {
      if (input.kind === "edit") setForm(input.form);
      else if (input.kind === "info") setInfoEvent(input.event);
      else setShowSettings(true);
    });
  }, [isPanel]);
  useEffect(() => window.deskCalendar?.onWheel?.(([x, y, delta, width, height]) => {
    let element = document.elementFromPoint(x / width * window.innerWidth, y / height * window.innerHeight);
    while (element instanceof HTMLElement) {
      const style = getComputedStyle(element);
      if (/(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight) {
        const amount = -delta / 120 * 100;
        if ((amount > 0 && element.scrollTop < element.scrollHeight - element.clientHeight) || (amount < 0 && element.scrollTop > 0)) {
          element.scrollBy({ top: amount }); return;
        }
      }
      element = element.parentElement;
    }
  }), []);

  const applySettings = useCallback((s: DeskCalendarSettings): void => {
    const next: DeskCalendarSettings = {
      ...DEFAULT_DESK_SETTINGS,
      ...s,
      colors: { ...DEFAULT_DESK_SETTINGS.colors, ...(s.colors ?? /* istanbul ignore next */ DEFAULT_DESK_SETTINGS.colors) }
    };
    setSettings(next);
    setGlass(next.glass);
    if (!isPanel) window.deskCalendar?.setTransparency(next.opacity);
    const root = document.documentElement;
    const setVar = (name: string, value: string): void => {
      if (value) root.style.setProperty(name, value);
      else root.style.removeProperty(name);
    };
    setVar("--dk-calendar-fg", next.colors.calendar);
    setVar("--dk-cell-bg", next.colors.cell);
    setVar("--dk-today-border", next.colors.todayBorder);
    setVar("--dk-lunar-fg", next.colors.lunar);
    setVar("--dk-holiday-fg", next.colors.holiday);
    setVar("--dk-bg", next.bgColor);
  }, [isPanel]);
  const patchSetting = (patch: Partial<DeskCalendarSettings>): void => {
    void window.deskCalendar?.saveSettings(patch).then(applySettings)
      .catch(() => setPanelError("日历设置未能保存，请重试。"));
  };

  const loadData = useCallback(async (range: Range): Promise<void> => {
    const bridge = window.deskCalendar;
    if (!bridge) return;
    const request = ++dataRequest.current;
    try {
      const d = await bridge.getCalendarData({
        startAt: dayKey(range.start),
        endAt: dayKey(range.end)
      });
      if (request !== dataRequest.current) return;
      setData(d);
      document.documentElement.setAttribute("data-theme", d.theme ?? "light");
      if (d.today) {
        const t = d.today;
        setCursor((current) => current ?? { y: Number(t.slice(0, 4)), m: Number(t.slice(5, 7)), d: Number(t.slice(8, 10)) });
      }
    } catch (error) {
      if (request === dataRequest.current) setPanelError(error instanceof Error ? error.message : "日历数据读取失败。");
    }
  }, []);
  useEffect(() => {
    void window.deskCalendar?.getSettings().then(applySettings);
    const unsubSettings = window.deskCalendar?.subscribeSettings(applySettings);
    const unsubOpen = window.deskCalendar?.onOpenSettings(() => setShowSettings(true));
    return () => { unsubSettings?.(); unsubOpen?.(); };
  }, [applySettings]);

  const events: ScheduleEvent[] = useMemo(
    () =>
      data.items.map((item) => {
        const kind: CalKind = item.kind === "assignment" ? "deadline" : item.kind;
        return {
          id: item.id, title: item.title, kind, startAt: item.startAt, endAt: item.endAt,
          taskId: item.taskId, location: item.location, seat: item.seat, note: item.note, status: item.status,
          instructor: item.instructor,
          zhiyunUrl: item.zhiyunUrl,
          origin: item.origin, occurrenceKey: item.occurrenceKey, repeatType: item.repeatType,
          repeatPeriod: item.repeatPeriod, repeatEndsOn: item.repeatEndsOn,
          repeatEndMode: item.repeatEndMode, repeatCount: item.repeatCount,
          repeatWeekdays: item.repeatWeekdays, reminderLeadMinutes: item.reminderLeadMinutes,
          reminderMode: item.reminderMode, reminderAt: item.reminderAt, taskType: item.taskType,
          timeSpentMinutes: item.timeSpentMinutes, timeNeededMinutes: item.timeNeededMinutes,
          breakable: item.breakable, blocksPlanning: item.blocksPlanning
        };
      }),
    [data.items]
  );

  const selDate = useMemo(() => cursor ? fromShanghaiParts(cursor.y, cursor.m, cursor.d) : new Date(), [cursor]);
  const monthDays = useMemo(() => buildMonthDays(selDate), [selDate]);
  const eventRange: Range = useMemo(() => {
    if (viewMode === "month") {
      const p = getShanghaiDateParts(selDate);
      const first = startOfWeek(fromShanghaiParts(Number(p.year), Number(p.month), 1));
      return { start: first, end: addDays(first, 42) };
    }
    if (viewMode === "week") {
      const first = startOfWeek(selDate);
      return { start: first, end: addDays(first, 7) };
    }
    const s = startOfDay(selDate);
    return { start: s, end: addDays(s, 1) };
  }, [selDate, viewMode]);
  useEffect(() => {
    void loadData(eventRange);
    const unsub = window.deskCalendar?.subscribe(() => { void loadData(eventRange); });
    return () => { dataRequest.current += 1; unsub?.(); };
  }, [eventRange, loadData]);
  const eventsByDay = useMemo(() => groupEventsByDay(events, eventRange), [events, eventRange]);
  const leadMinutes = data.courseReminderLeadMinutes ?? 20;
  const isEventImminent = useCallback((event: ScheduleEvent): boolean => {
    if (event.kind !== "course") return false;
    const now = Date.now();
    const start = Date.parse(event.startAt);
    const end = Date.parse(event.endAt);
    if (!Number.isFinite(start)) return false;
    return now >= start - leadMinutes * 60 * 1000 && now <= (Number.isFinite(end) ? end : start + 60 * 60 * 1000);
  }, [leadMinutes]);
  const weekDays = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(selDate), i)), [selDate]);
  const holidayMap = useMemo(() => {
    const m = new Map<string, { label: string; holiday: boolean }>();
    for (const h of data.holidays ?? []) m.set(h.date, { label: h.label, holiday: h.holiday });
    return m;
  }, [data.holidays]);
  // 周次：有校历周用校历周，否则回退周一开始的自然周。
  const weekNumberFor = (day: Date): number => data.weeks?.[dayKey(day)] ?? naturalWeekNumber(day);
  // 月视图 42 天的农历/节气/节日/宜忌（供显示项开关），一次算好。
  const lunarMap = useMemo(() => {
    const m = new Map<string, { day: string; jieqi: string; festivals: string[]; yi: string[]; ji: string[] }>();
    for (const day of monthDays) {
      const p = getShanghaiDateParts(day);
      m.set(dayKey(day), lunarOf(Number(p.year), Number(p.month), Number(p.day)));
    }
    return m;
  }, [monthDays]);

  const selectDate = (date: Date): void => {
    const parts = getShanghaiDateParts(date);
    setCursor({ y: Number(parts.year), m: Number(parts.month), d: Number(parts.day) });
  };
  const shiftMonth = (delta: number): void => {
    if (!cursor) return;
    selectDate(fromShanghaiParts(cursor.y, cursor.m + delta, 1));
  };
  const shiftDay = (delta: number): void => {
    const base = cursor ? fromShanghaiParts(cursor.y, cursor.m, cursor.d) : new Date();
    selectDate(addDays(base, delta));
  };
  const shiftWeek = (delta: number): void => {
    const base = cursor ? fromShanghaiParts(cursor.y, cursor.m, cursor.d) : new Date();
    selectDate(addDays(base, delta * 7));
  };
  const shiftView = (delta: number): void => {
    if (viewMode === "month") shiftMonth(delta);
    else if (viewMode === "week") shiftWeek(delta);
    else shiftDay(delta);
  };
  const goToday = (): void => {
    if (!data.today) return;
    const t = data.today;
    setCursor({ y: Number(t.slice(0, 4)), m: Number(t.slice(5, 7)), d: Number(t.slice(8, 10)) });
  };

  // 双击空白格子 → 新增（日期默认那天）
  const onDoubleDay = (day: Date): void => {
    editForm(emptyForm(dayKey(day)));
  };
  // 双击事件条 → 编辑
  const onDoubleEvent = (event: ScheduleEvent): void => {
    const dk = dayKey(new Date(event.startAt));
    const weekday = getShanghaiWeekday(new Date(event.startAt));
    editForm({
      ...emptyForm(dk),
      id: event.id,
      origin: event.origin,
      taskId: event.taskId,
      occurrenceKey: event.occurrenceKey,
      editScope: event.repeatType && event.repeatType !== "norepeat" ? "single" : "series",
      title: event.title,
      location: event.location ?? "",
      instructor: event.instructor,
      note: event.note ?? "",
      startAt: toDateInput(new Date(event.startAt)) + "T" + getShanghaiDateParts(new Date(event.startAt)).hour + ":" + getShanghaiDateParts(new Date(event.startAt)).minute,
      endAt: toDateInput(new Date(event.endAt)) + "T" + getShanghaiDateParts(new Date(event.endAt)).hour + ":" + getShanghaiDateParts(new Date(event.endAt)).minute,
      repeatType: event.repeatType ?? "norepeat",
      repeatPeriod: event.repeatPeriod ?? 1,
      repeatEndMode: event.repeatEndMode ?? "date",
      repeatEndsOn: event.repeatEndsOn ?? dk,
      repeatCount: event.repeatCount ?? 10,
      repeatWeekdays: event.repeatWeekdays?.length ? event.repeatWeekdays : [weekday],
      type: event.taskType ?? "deadline",
      timeSpentMinutes: event.timeSpentMinutes ?? 0,
      timeNeededMinutes: event.timeNeededMinutes ?? 60,
      breakable: event.breakable ?? true,
      blocksPlanning: event.blocksPlanning ?? true,
      reminderMode: event.reminderMode ?? (event.reminderLeadMinutes != null ? "lead" : "none"),
      reminderAt: event.reminderAt ? `${toDateInput(new Date(event.reminderAt))}T${getShanghaiDateParts(new Date(event.reminderAt)).hour}:${getShanghaiDateParts(new Date(event.reminderAt)).minute}` : "",
      remindEnabled: event.reminderLeadMinutes !== null && event.reminderLeadMinutes !== undefined,
      remindValue: event.reminderLeadMinutes ?? 30
    });
  };
  // 单击事件条 → 信息卡片，显示节次/时间/教师/地点
  const onInfoClick = (event: ScheduleEvent): void => { if (desktopLayer) openPanel({ kind: "info", event }); else setInfoEvent(event); };
  // 单击/双击区分：单击延迟 ~250ms 等待第二次左键；若期间来了第二次则为双击(编辑)，取消信息卡片。
  // 否则到点弹信息卡片。避免"单击已弹卡片、双击编辑"冲突。
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onEventClick = (event: ScheduleEvent): void => {
    if (clickTimer.current) clearTimeout(clickTimer.current);
    clickTimer.current = setTimeout(() => {
      clickTimer.current = null;
      onInfoClick(event);
    }, doubleClickTime + (desktopLayer ? 50 : 0));
  };
  const onEventDoubleClick = (event: ScheduleEvent): void => {
    if (clickTimer.current) clearTimeout(clickTimer.current);
    clickTimer.current = null;
    onDoubleEvent(event);
  };
  useEffect(() => () => {
    if (clickTimer.current) clearTimeout(clickTimer.current);
  }, []);

  const saveEvent = async (): Promise<void> => {
    if (!form || saving) return;
    if (!form.title.trim()) { setSaveError("名称不能为空。"); return; }
    setSaveError(null);
    setSaving(true);
    try {
    const result = await window.deskCalendar?.saveEvent({
      id: form.id,
      origin: form.origin,
      taskId: form.taskId,
      occurrenceKey: form.occurrenceKey,
      editScope: form.editScope,
      date: form.startAt.slice(0, 10),
      title: form.title.trim(),
      repeatType: form.repeatType,
      repeatPeriod: form.repeatPeriod,
      repeatEndMode: form.repeatEndMode,
      repeatEndsOn: form.repeatEndsOn,
      repeatCount: form.repeatEndMode === "count" ? form.repeatCount : null,
      repeatWeekdays: form.repeatType === "weeks" ? form.repeatWeekdays : [],
      startAt: form.startAt,
      endAt: form.endAt,
      location: form.location,
      note: form.note,
      type: form.type,
      timeSpentMinutes: form.timeSpentMinutes,
      timeNeededMinutes: form.timeNeededMinutes,
      breakable: form.breakable,
      blocksPlanning: form.blocksPlanning,
      reminderMode: form.origin === "upstream" ? (form.remindEnabled ? "lead" : "none") : form.reminderMode,
      reminderLeadMinutes: form.origin === "upstream"
        ? (form.remindEnabled ? (form.remindUnit === "小时" ? form.remindValue * 60 : form.remindUnit === "天" ? form.remindValue * 1440 : form.remindValue) : undefined)
        : form.reminderMode === "lead" ? (form.remindUnit === "小时" ? form.remindValue * 60 : form.remindUnit === "天" ? form.remindValue * 1440 : form.remindValue) : undefined,
      reminderAt: form.origin === "local" && form.reminderMode === "custom" ? form.reminderAt || null : null
    });
    if (!result?.ok) throw new Error(result?.error ?? "日程服务不可用，请重新打开桌历。");
    closeForm();
    void loadData(eventRange);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "日程保存失败。");
    } finally {
      setSaving(false);
    }
  };

  // 标记完成 / 恢复未完成：任务类事件通过后端 mutate（status=completed | restore）。
  const completeTask = async (event: ScheduleEvent): Promise<void> => {
    const completed = event.status !== "completed";
    setPanelError(null);
    try {
      const bridge = window.deskCalendar;
      const result = event.taskId
        ? await bridge?.completeTask(event.taskId, completed, event.occurrenceKey)
        : await bridge?.saveEvent({ id: event.id, origin: "upstream", completed });
      if (!result?.ok) throw new Error(result?.error ?? "日程状态未能保存，请重试。");
      closeInfo();
      void loadData(eventRange);
    } catch (error) {
      setPanelError(error instanceof Error ? error.message : "日程状态未能保存，请重试。");
    }
  };

  const monthLabel = cursor ? `${cursor.y}年${cursor.m}月` : "";
  const weekLabel = cursor ? `${cursor.y}年${cursor.m}月 第${weekNumberFor(fromShanghaiParts(cursor.y, cursor.m, cursor.d))}周` : "";
  const dayLabel = cursor ? `${cursor.y}年${cursor.m}月${cursor.d}日` : "";
  const headerLabel = viewMode === "week" ? weekLabel : viewMode === "day" ? dayLabel : monthLabel;

  return (
    <div className={`desk-cal-root${isPanel ? " desk-cal-panel" : ""}`} data-glass={glass ? "on" : "off"} data-show-weeks={settings.showWeeks ? "on" : "off"} data-show-holidays={settings.showHolidays ? "on" : "off"}>
      {!isPanel ? <>
      <header className="desk-cal-header">
        <div className="desk-cal-title">
          <button type="button" className="desk-cal-mini" aria-label="移动日历" disabled={settings.locked}
            onPointerDown={(event) => { if (settings.locked || event.button !== 0) return; window.deskCalendar?.dragStart?.(); windowDrag.current = { x: event.screenX, y: event.screenY }; event.currentTarget.setPointerCapture(event.pointerId); }}
            onPointerMove={(event) => { if (windowDrag.current) window.deskCalendar?.moveWindow(event.screenX - windowDrag.current.x, event.screenY - windowDrag.current.y); }}
            onPointerUp={() => { windowDrag.current = null; window.deskCalendar?.dragEnd(); }}
            onPointerCancel={() => { windowDrag.current = null; window.deskCalendar?.dragEnd(); }}>⠿</button>
          <button className="desk-cal-nav" type="button" onClick={() => shiftView(-1)} aria-label="上一段">‹</button>
          <strong>{headerLabel}</strong>
          <button className="desk-cal-nav" type="button" onClick={() => shiftView(1)} aria-label="下一段">›</button>
        </div>
        <div className="desk-cal-head-actions">
          <nav className="desk-cal-tabs" aria-label="视图切换">
            {(["month", "week", "day"] as const).map((m) => (
              <button key={m} type="button" className={viewMode === m ? "is-active" : undefined} aria-pressed={viewMode === m} onClick={() => setViewMode(m)}>{m === "month" ? "月" : m === "week" ? "周" : "日"}</button>
            ))}
          </nav>
          <button className="desk-cal-mini" type="button" onClick={goToday}>今天</button>
          <button className="desk-cal-mini" type="button" onClick={() => setGlass((g) => !g)} aria-pressed={glass}>玻璃</button>
          <button className="desk-cal-mini" type="button" onClick={() => desktopLayer ? openPanel({ kind: "settings" }) : setShowSettings(true)}>⚙ 设置</button>
          <button className="desk-cal-mini" type="button" aria-label="关闭日历" onClick={() => window.deskCalendar?.closeWindow()}>×</button>
        </div>
      </header>

      <div className="desk-cal-body">
        {/* 月视图：DeskToDo 拆解式 —— 顶部横条标题(header) → 细周名行 → 视图区(左侧第N周列 + 7天) */}
        {viewMode === "month" ? (
          <div className="dk-month-view">
            <div className="dk-month-weekrow">
              <span className="dk-weeknum-head">周</span>
              {weekdayLabels.map((l) => <span className="dk-month-weekday" key={l}>{l}</span>)}
            </div>
            <div className="dk-month-grid">
              {Array.from({ length: 6 }, (_, row) => {
                const rowDays = monthDays.slice(row * 7, (row + 1) * 7);
                return (
                  <Fragment key={row}>
                    <div className="dk-weeknum-cell">{weekNumberFor(rowDays[0])}</div>
                    {rowDays.map((day) => {
                      const k = dayKey(day);
                      const outside = monthKey(day) !== monthKey(selDate);
                      const today = k === dayKey(new Date());
                      const items = eventsByDay.get(k) ?? [];
                      const holiday = holidayMap.get(k);
                      return (
                        <div key={k} className={`dk-month-cell${outside ? " is-outside" : ""}${today ? " is-today" : ""}`} onDoubleClick={() => onDoubleDay(day)}>
                          <div className="dk-month-cell-head">
                            <time>{getShanghaiDayNumber(day)}</time>
                            {today ? <span className="dk-today-badge">今天</span> : null}
                            {holiday ? <span className={holiday.holiday ? "dk-holiday" : "dk-makeup"}>{holiday.label}</span> : null}
                          </div>
                          {(() => {
                            const lunar = lunarMap.get(k);
                            if (!lunar || !(settings.showLunar || settings.showJieqi || settings.showFestival || settings.showJiyi)) return null;
                            return (
                              <div className="dk-lunar-line">
                                {settings.showLunar ? <span className="dk-lunar">{lunar.day}</span> : null}
                                {settings.showJieqi && lunar.jieqi ? <span className="dk-jieqi">{lunar.jieqi}</span> : null}
                                {settings.showFestival ? lunar.festivals.slice(0, 1).map((f) => <span key={f} className="dk-festival">{f}</span>) : null}
                                {settings.showJiyi ? <span className="dk-jiyi" title={`宜：${lunar.yi.join("，")} 忌：${lunar.ji.join("，")}`}>{[lunar.yi[0] && `宜 ${lunar.yi[0]}`, lunar.ji[0] && `忌 ${lunar.ji[0]}`].filter(Boolean).join(" ")}</span> : null}
                              </div>
                            );
                          })()}
                          <div className="dk-month-cell-list">
                            {items.map((event) => (
                              <button key={event.id} className={eventClassName(event, isEventImminent(event))} type="button"
                                onClick={(e) => { e.stopPropagation(); onEventClick(event); }}
                                onDoubleClick={(e) => { e.stopPropagation(); onEventDoubleClick(event); }}>
                                {event.title}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </Fragment>
                );
              })}
            </div>
          </div>
        ) : null}

        {/* 周视图：7 列 */}
        {viewMode === "week" ? (
          <div className="dk-week-grid">
            {weekDays.map((day) => (
              <div key={dayKey(day)} className={`dk-week-col${dayKey(day) === dayKey(new Date()) ? " is-today" : ""}`}>
                <header><span>{weekdayLabels[(getShanghaiWeekday(day) + 6) % 7]}</span><strong>{getShanghaiDayNumber(day)}</strong></header>
                <div className="dk-week-col-list">
                  {(eventsByDay.get(dayKey(day)) ?? []).map((event) => (
                    <button key={event.id} className={eventClassName(event, isEventImminent(event))} type="button"
                      onClick={() => onEventClick(event)} onDoubleClick={() => onEventDoubleClick(event)}>
                      <strong>{event.title}</strong><small>{formatEventMeta(event)}</small>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        ) : null}

        {/* 日视图：时间线 */}
        {viewMode === "day" ? (
          <div className="dk-day-timeline">
            {(eventsByDay.get(dayKey(selDate)) ?? []).map((event) => (
              <button key={event.id} className={eventClassName(event, isEventImminent(event))} type="button" onClick={() => onEventClick(event)} onDoubleClick={() => onEventDoubleClick(event)}>
                <strong>{event.title}</strong><small>{formatEventMeta(event)}</small>
              </button>
            ))}
            {(eventsByDay.get(dayKey(selDate)) ?? []).length === 0 ? <div className="dk-empty">这一天没有安排</div> : null}
          </div>
        ) : null}
      </div>

      {/* 单击事件 → 信息小卡片 */}
      {desktopLayer && !settings.locked ? <footer className="desk-cal-resize-row"><button type="button" aria-label="调整日历大小"
        onPointerDown={(event) => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); window.deskCalendar?.resizeStart?.(); }}
        onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) window.deskCalendar?.resizeMove?.(); }}
        onPointerUp={() => window.deskCalendar?.resizeEnd?.()} onPointerCancel={() => window.deskCalendar?.resizeEnd?.()}>↘</button></footer> : null}
      </> : null}
      {panelError ? <p role="alert">{panelError}</p> : null}
      {infoEvent ? (
        <div className="dk-info-backdrop" onClick={closeInfo}>
          <div className="dk-info-card" onClick={(e) => e.stopPropagation()}>
            <strong>{infoEvent.title}</strong>
            <dl className="schedule-event-metadata">
              {infoEvent.kind === "exam" ? <div><dt>教室</dt><dd>{infoEvent.location ?? "未公布"}</dd></div> : infoEvent.location ? <div><dt>地点</dt><dd>{infoEvent.location}</dd></div> : null}
              {infoEvent.kind === "exam" ? <div><dt>座位</dt><dd>{infoEvent.seat ?? "未公布"}</dd></div> : null}
              {infoEvent.instructor ? <div><dt>教师</dt><dd>{infoEvent.instructor}</dd></div> : null}
            </dl>
            {infoEvent.note ? <p className="dk-info-note">{infoEvent.note}</p> : null}
            <p>{formatEventMeta(infoEvent)}</p>
            {(() => {
              const meetingNumber = extractMeetingNumber(`${infoEvent.location ?? ""} ${infoEvent.note ?? ""}`);
              return meetingNumber ? (
                <div className="dk-meeting-copy">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(meetingNumber);
                    }}
                  >
                    复制会议号 ({meetingNumber})
                  </button>
                </div>
              ) : null;
            })()}
            <div className="dk-info-actions">
              {infoEvent.kind === "course" ? (
                <button
                  type="button"
                  className="dk-info-primary"
                  onClick={() => {
                    setZhiyunNotice(null);
                    void window.deskCalendar?.openZhiyunClassroom({
                      courseName: infoEvent.title,
                      teacher: infoEvent.instructor ?? null,
                      startAt: infoEvent.startAt,
                      customUrl: infoEvent.zhiyunUrl ?? null
                    }).then((result) => {
                      /* istanbul ignore next -- 桥缺失只在非 Electron 环境发生 */
                      if (!result) return;
                      if (result.message) setZhiyunNotice(result.message);
                    }).catch((cause: unknown) => {
                      setZhiyunNotice(cause instanceof Error ? cause.message : "无法打开智云课堂。");
                    });
                  }}
                >
                  打开智云课堂
                </button>
              ) : null}
              {infoEvent.taskId ? (
                <button type="button" className="dk-info-primary" onClick={() => void completeTask(infoEvent)}>
                  {infoEvent.status === "completed" ? "恢复未完成" : "标记完成"}
                </button>
              ) : infoEvent.origin === "upstream" && (infoEvent.kind === "deadline" || infoEvent.kind === "exam") ? (
                <button
                  type="button"
                  className="dk-info-primary"
                  onClick={() => void completeTask(infoEvent)}
                >
                  {infoEvent.status === "completed" ? "恢复未完成" : "标记完成"}
                </button>
              ) : null}
              <button type="button" onClick={closeInfo}>关闭</button>
            </div>
            {zhiyunNotice ? <p className="dk-info-notice" role="status">{zhiyunNotice}</p> : null}
          </div>
        </div>
      ) : null}

      {/* 新增/编辑事件窗口 */}
      {form ? (
        <div className="dk-form-backdrop" onClick={closeForm}>
          <div className="dk-form-card" onClick={(e) => e.stopPropagation()}>
            <h3>{form.id ? "编辑事件" : "新增事件"}</h3>
            {form.origin === "upstream" ? <p className="dk-form-hint">课程、考试和抓取内容的名称、时间、地点由数据源维护；简介与详情共用，修改后保存在本地；也可设置提醒。</p> : null}
            <label>名称<input type="text" disabled={form.origin === "upstream"} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></label>
            {form.origin === "local" ? <>
              <label>事件类型<select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as TaskType })}><option value="deadline">截止事项</option><option value="fixed">固定日程</option></select></label>
              <div className="dk-form-row">
                <label>预计用时（分钟）<input type="number" min={1} value={form.timeNeededMinutes} onChange={(e) => setForm({ ...form, timeNeededMinutes: Math.max(1, Number(e.target.value)) })} /></label>
                <label>已投入（分钟）<input type="number" min={0} value={form.timeSpentMinutes} onChange={(e) => setForm({ ...form, timeSpentMinutes: Math.max(0, Number(e.target.value)) })} /></label>
              </div>
              <div className="dk-form-options">
                <label><input type="checkbox" checked={form.breakable} onChange={(e) => setForm({ ...form, breakable: e.target.checked })} /> 可拆分安排</label>
                <label><input type="checkbox" checked={form.blocksPlanning} onChange={(e) => setForm({ ...form, blocksPlanning: e.target.checked })} /> 占用规划时间</label>
              </div>
            </> : null}
            {form.origin === "local" ? <label>重复
              <select value={form.repeatType} onChange={(e) => setForm({ ...form, repeatType: e.target.value as RepeatType })}>
                {REPEAT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </label> : null}
            {form.origin === "local" && form.repeatType !== "norepeat" ? <>
              <label>间隔<input type="number" min={1} value={form.repeatPeriod} onChange={(e) => setForm({ ...form, repeatPeriod: Math.max(1, Number(e.target.value)) })} /></label>
              {form.repeatType === "weeks" ? <fieldset className="dk-weekday-picker"><legend>重复星期</legend>{[1, 2, 3, 4, 5, 6, 0].map((day, index) => <label key={day}><input type="checkbox" checked={form.repeatWeekdays.includes(day)} onChange={(e) => setForm({ ...form, repeatWeekdays: e.target.checked ? [...new Set([...form.repeatWeekdays, day])] : form.repeatWeekdays.filter((item) => item !== day) })} />{weekdayLabels[index]}</label>)}</fieldset> : null}
              <label>结束<select value={form.repeatEndMode} onChange={(e) => setForm({ ...form, repeatEndMode: e.target.value as RepeatEndMode })}><option value="never">永不</option><option value="date">指定日期</option><option value="count">指定次数</option></select></label>
              {form.repeatEndMode === "date" ? <label>结束日期<input type="date" value={form.repeatEndsOn} onChange={(e) => setForm({ ...form, repeatEndsOn: e.target.value })} /></label> : null}
              {form.repeatEndMode === "count" ? <label>次数<input type="number" min={1} value={form.repeatCount} onChange={(e) => setForm({ ...form, repeatCount: Math.max(1, Number(e.target.value)) })} /></label> : null}
              {form.id ? <label>编辑范围<select value={form.editScope} onChange={(e) => setForm({ ...form, editScope: e.target.value as TaskForm["editScope"] })}><option value="single">仅本次</option><option value="future">本次及未来</option><option value="series">整个系列</option></select></label> : null}
            </> : null}
            <div className="dk-form-row">
              <label>开始<input type="datetime-local" disabled={form.origin === "upstream"} value={form.startAt} onChange={(e) => setForm({ ...form, startAt: e.target.value })} /></label>
              <label>结束<input type="datetime-local" disabled={form.origin === "upstream"} value={form.endAt} onChange={(e) => setForm({ ...form, endAt: e.target.value })} /></label>
            </div>
            <div className="dk-form-row">
              <label>地点<input type="text" disabled={form.origin === "upstream"} value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></label>
              {form.instructor ? <label>教师<input type="text" disabled value={form.instructor} /></label> : null}
            </div>
            <label>简介<textarea aria-label="简介" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></label>
            {form.origin === "upstream" ? <div className="dk-form-remind">
              <label className="dk-remind-toggle"><input type="checkbox" checked={form.remindEnabled} onChange={(e) => setForm({ ...form, remindEnabled: e.target.checked })} /> 提醒</label>
              <div className="dk-form-row">
                <label>提前<input type="number" value={form.remindValue} onChange={(e) => setForm({ ...form, remindValue: Number(e.target.value), remindEnabled: true })} /></label>
                <select value={form.remindUnit} onChange={(e) => setForm({ ...form, remindUnit: e.target.value, remindEnabled: true })}>
                  {REMIND_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
            </div> : <div className="dk-form-remind">
              <label>提醒方式<select value={form.reminderMode} onChange={(e) => setForm({ ...form, reminderMode: e.target.value as ReminderMode })}><option value="global">跟随全局</option><option value="none">不提醒</option><option value="at-time">事件开始时</option><option value="lead">提前一段时间</option><option value="custom">自定义时间</option></select></label>
              {form.reminderMode === "lead" ? <div className="dk-form-row">
                <label>提前<input type="number" min={0} value={form.remindValue} onChange={(e) => setForm({ ...form, remindValue: Math.max(0, Number(e.target.value)) })} /></label>
                <select aria-label="提醒单位" value={form.remindUnit} onChange={(e) => setForm({ ...form, remindUnit: e.target.value })}>{REMIND_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</select>
              </div> : null}
              {form.reminderMode === "custom" ? <label>提醒时间<input type="datetime-local" value={form.reminderAt} onChange={(e) => setForm({ ...form, reminderAt: e.target.value })} /></label> : null}
            </div>}
            <div className="dk-form-actions">
              <button type="button" disabled={saving} onClick={closeForm}>取消</button>
              <button type="button" className="dk-primary" disabled={saving} onClick={() => void saveEvent()}>{saving ? "保存中…" : "保存"}</button>
            </div>
            {saveError ? <p role="alert" tabIndex={-1} ref={saveErrorRef}>{saveError}</p> : null}
          </div>
        </div>
      ) : null}

      {/* 设置面板：显示项/外观/颜色/通用 */}
      {showSettings ? (
        <div className="dk-settings-backdrop" onClick={closeSettings}>
          <div className="dk-settings-card" onClick={(e) => e.stopPropagation()}>
            <h3>日历设置</h3>
            <section className="dk-settings-section">
              <h4>显示</h4>
              <label className="dk-settings-row"><input type="checkbox" checked={settings.showWeeks} onChange={(e) => patchSetting({ showWeeks: e.target.checked })} /> 周数列</label>
              <label className="dk-settings-row"><input type="checkbox" checked={settings.showHolidays} onChange={(e) => patchSetting({ showHolidays: e.target.checked })} /> 节假日 / 补班</label>
              <label className="dk-settings-row"><input type="checkbox" checked={settings.showLunar} onChange={(e) => patchSetting({ showLunar: e.target.checked })} /> 农历</label>
              <label className="dk-settings-row"><input type="checkbox" checked={settings.showFestival} onChange={(e) => patchSetting({ showFestival: e.target.checked })} /> 节日</label>
              <label className="dk-settings-row"><input type="checkbox" checked={settings.showJieqi} onChange={(e) => patchSetting({ showJieqi: e.target.checked })} /> 24 节气</label>
              <label className="dk-settings-row"><input type="checkbox" checked={settings.showJiyi} onChange={(e) => patchSetting({ showJiyi: e.target.checked })} /> 宜忌黄历</label>
            </section>
            <section className="dk-settings-section">
              <h4>外观</h4>
              <label className="dk-settings-row">背景玻璃<input type="checkbox" checked={settings.glass} onChange={(e) => patchSetting({ glass: e.target.checked })} /></label>
              <label className="dk-settings-row">透明度 <input type="range" min={0.3} max={1} step={0.01} value={settings.opacity} onChange={(e) => patchSetting({ opacity: Number(e.target.value) })} /> {Math.round(settings.opacity * 100)}%</label>
              <label className="dk-settings-row">背景色 <input type="color" value={settings.bgColor || "#f3efe6"} onChange={(e) => patchSetting({ bgColor: e.target.value })} /></label>
            </section>
            <section className="dk-settings-section">
              <h4>颜色</h4>
              <label className="dk-settings-row">日历文字 <input type="color" value={settings.colors.calendar || "#111111"} onChange={(e) => patchSetting({ colors: { ...settings.colors, calendar: e.target.value } })} /></label>
              <label className="dk-settings-row">单元格背景 <input type="color" value={settings.colors.cell || "#f8f9f7"} onChange={(e) => patchSetting({ colors: { ...settings.colors, cell: e.target.value } })} /></label>
              <label className="dk-settings-row">今天边框 <input type="color" value={settings.colors.todayBorder || "#b8860b"} onChange={(e) => patchSetting({ colors: { ...settings.colors, todayBorder: e.target.value } })} /></label>
              <label className="dk-settings-row">农历文字 <input type="color" value={settings.colors.lunar || "#888888"} onChange={(e) => patchSetting({ colors: { ...settings.colors, lunar: e.target.value } })} /></label>
              <label className="dk-settings-row">节假日文字 <input type="color" value={settings.colors.holiday || "#c0392b"} onChange={(e) => patchSetting({ colors: { ...settings.colors, holiday: e.target.value } })} /></label>
            </section>
            <section className="dk-settings-section">
              <h4>通用</h4>
              <label className="dk-settings-row">随 CampusOS 开机恢复<input type="checkbox" disabled={!settings.campusAutoStartEnabled} checked={settings.autoStart} onChange={(e) => patchSetting({ autoStart: e.target.checked })} /></label>
              {!settings.campusAutoStartEnabled ? <p className="dk-form-hint">请先在 CampusOS 设置中开启“开机启动”。</p> : null}
              <label className="dk-settings-row">锁定位置/大小（图钉）<input type="checkbox" checked={settings.locked} onChange={(e) => patchSetting({ locked: e.target.checked })} /></label>
            </section>
            <div className="dk-form-actions"><button type="button" onClick={closeSettings}>关闭</button></div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

const rootEl = document.getElementById("root");
if (rootEl) {
  createRoot(rootEl).render(<DeskCalendar />);
}
