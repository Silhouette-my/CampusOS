/* @vitest-environment jsdom */

import { createElement } from "react";
import {
  cleanup,
  act,
  fireEvent,
  render,
  screen,
  waitFor
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type {
  AcademicCalendarConfigData,
  AcademicCourseCatalogData,
  AcademicPracticeData,
  AcademicTimetableData,
  AcademicTimetableSession,
  CapabilityRecord,
  PluginCapability,
  PluginCapabilityClient
} from "@campusos/shared";
import { AcademicView, resetAcademicViewCache } from "@campusos/plugin-academic";
import { createEmptyWorkspaceSnapshot } from "../../main/campusWorkspaceCapabilities";

afterEach(() => {
  cleanup();
  resetAcademicViewCache();
});

describe("practice availability", () => {
  it("keeps a source failure visible with a working retry instead of an empty-success state", async () => {
    let retryCount = 0;
    const capabilities: PluginCapabilityClient = {
      read: async <T,>(capability: PluginCapability) => capability === "practice.records@1"
        ? [{ capability, providerId: "provider", accountId: "fixture-account", state: "unavailable", updatedAt: "2026-09-04T00:00:00Z", data: null, message: "素拓服务暂时不可用" }] as CapabilityRecord<T>[]
        : []
    };
    render(createElement(AcademicView, { capabilities, snapshot: null, loading: false, onRefresh: async () => { retryCount += 1; } }));
    fireEvent.click(screen.getByRole("button", { name: "素拓" }));
    expect(await screen.findByText("素拓服务暂时不可用")).toBeTruthy();
    expect(screen.queryByText("当前没有可用素拓记录。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新同步" }));
    await waitFor(() => expect(retryCount).toBe(1));
  });

  it("explains internal capability errors without exposing engine wording", async () => {
    const capabilities: PluginCapabilityClient = {
      read: async (capability) => {
        if (capability === "practice.records@1") throw new Error("插件请求的能力当前没有可用绑定。");
        return [];
      }
    };
    render(createElement(AcademicView, { capabilities, snapshot: null, loading: false, onRefresh: async () => undefined }));
    fireEvent.click(screen.getByRole("button", { name: "素拓" }));
    expect(await screen.findByText(/请在设置中连接统一身份认证/)).toBeTruthy();
    expect(screen.queryByText("插件请求的能力当前没有可用绑定。")).toBeNull();
  });
});

const record = <T,>(
  capability: PluginCapability,
  data: T
): CapabilityRecord<T> => ({
  capability,
  providerId:
    capability === "academic.calendar-config@1"
      ? "org.campusos.zju-calendar-config"
      : "org.campusos.zju-undergraduate",
  accountId: capability === "academic.calendar-config@1" ? null : "fixture-account",
  state: "live",
  updatedAt: "2026-08-04T00:00:00.000Z",
  data
});

const baseSession: AcademicTimetableSession = {
  sourceId: "target-session-autumn",
  courseName: "目标学期课程",
  teacher: "任课教师",
  location: "教学楼 101",
  dayOfWeek: 1,
  periods: [1, 2],
  firstHalf: true,
  secondHalf: false,
  weekPattern: "all",
  confirmed: true
};

const timetable: AcademicTimetableData = {
  terms: [
    {
      academicYearStart: 2025,
      season: "2|春",
      state: "live",
      sessions: [
        {
          ...baseSession,
          sourceId: "spring-session",
          courseName: "春季课程"
        }
      ]
    },
    {
      academicYearStart: 2025,
      season: "2|夏",
      state: "live",
      sessions: [
        {
          ...baseSession,
          sourceId: "historical-session",
          courseName: "历史学期课程",
          firstHalf: false,
          secondHalf: true
        }
      ]
    },
    {
      academicYearStart: 2026,
      season: "1|秋",
      state: "live",
      sessions: [baseSession]
    },
    {
      academicYearStart: 2026,
      season: "1|冬",
      state: "live",
      sessions: [
        {
          ...baseSession,
          sourceId: "target-session-winter",
          firstHalf: false,
          secondHalf: true
        }
      ]
    },
    {
      academicYearStart: 2026,
      season: "2|春",
      state: "live",
      sessions: []
    },
    {
      academicYearStart: 2026,
      season: "2|夏",
      state: "live",
      sessions: []
    }
  ]
};

const calendar: AcademicCalendarConfigData = {
  timezone: "Asia/Shanghai",
  sourceUrl: "https://www.zju.edu.cn/english/19600/list.htm",
  quarters: [
    {
      academicYearStart: 2025,
      season: "2|夏",
      startDate: "2026-04-27",
      classesBeginDate: "2026-04-27",
      endDate: "2026-07-05"
    },
    {
      academicYearStart: 2026,
      season: "1|秋",
      startDate: "2026-09-11",
      classesBeginDate: "2026-09-14",
      endDate: "2026-11-15"
    },
    {
      academicYearStart: 2026,
      season: "1|冬",
      startDate: "2026-11-09",
      classesBeginDate: "2026-11-09",
      endDate: "2027-01-15"
    },
    {
      academicYearStart: 2026,
      season: "2|春",
      startDate: "2027-02-20",
      classesBeginDate: "2027-02-22",
      endDate: "2027-04-25"
    },
    {
      academicYearStart: 2026,
      season: "2|夏",
      startDate: "2027-04-19",
      classesBeginDate: "2027-04-19",
      endDate: "2027-07-04"
    }
  ],
  periodTimes: [
    { period: 1, start: "08:00", end: "08:45" },
    { period: 2, start: "08:50", end: "09:35" }
  ]
};

const courses: AcademicCourseCatalogData = {
  courses: [
    {
      sourceId: "course-1",
      realId: "REAL-1",
      courseCode: "COURSE101",
      courseName: "目标学期课程",
      teachers: ["任课教师"],
      credit: 2,
      academicYearStart: 2026,
      season: "1|秋",
      semesterLabel: "2026-2027 秋冬学期",
      courseCategory: null,
      gradeSourceId: null,
      examSourceIds: ["exam-1"],
      sessions: []
    },
    {
      sourceId: "course-2",
      realId: "REAL-2",
      courseCode: "COURSE202",
      courseName: "第二门课程",
      teachers: ["另一位教师"],
      credit: 3,
      academicYearStart: 2026,
      season: "1|冬",
      semesterLabel: "2026-2027 秋冬学期",
      courseCategory: null,
      gradeSourceId: null,
      examSourceIds: [],
      sessions: []
    }
  ]
};

const practice: AcademicPracticeData = {
  records: [
    {
      sourceId: "practice-1",
      categoryId: 2,
      categoryName: "第二课堂",
      projectName: "实践项目",
      projectType: "实践",
      qualityType: "second",
      score: 2,
      statusValue: 1,
      statusLabel: "通过",
      approved: true,
      deleted: false,
      role: null,
      remark: null,
      activityStart: null,
      activityEnd: null,
      updatedAt: null
    }
  ],
  summary: {
    secondClassPoints: 2,
    thirdClassPoints: 0,
    fourthClassPoints: 0,
    totalPoints: 2,
    myPassed: true,
    lastYearPassed: null,
    source: "networkMyInfo",
    updatedAt: "2026-08-04T00:00:00.000Z",
    stale: false
  },
  detailsAvailable: true
};

const createCapabilities = (reads: string[]): PluginCapabilityClient => ({
  read: async <T,>(capability: PluginCapability) => {
    reads.push(capability);
    if (capability === "academic.timetable@1") {
      return [record(capability, timetable)] as unknown as CapabilityRecord<T>[];
    }
    if (capability === "academic.calendar-config@1") {
      return [record(capability, calendar)] as unknown as CapabilityRecord<T>[];
    }
    if (capability === "academic.course-catalog@1") {
      return [record(capability, courses)] as unknown as CapabilityRecord<T>[];
    }
    if (capability === "practice.records@1") {
      return [record(capability, practice)] as unknown as CapabilityRecord<T>[];
    }
    return [];
  }
});

describe("AcademicView", () => {
  it("renders a persisted timetable before network completion and retains it on an empty refresh", async () => {
    let finish!: (records: CapabilityRecord<AcademicTimetableData>[]) => void;
    const pending = new Promise<CapabilityRecord<AcademicTimetableData>[]>(resolve => { finish = resolve; });
    const capabilities: PluginCapabilityClient = { read: async <T,>(capability: PluginCapability) =>
      (capability === "academic.timetable@1" ? await pending : [record("academic.calendar-config@1", calendar)]) as CapabilityRecord<T>[] };
    const snapshot = { ...createEmptyWorkspaceSnapshot({ generatedAt: "2026-09-17T00:00:00Z" }),
      academicTimetable: { records: [record("academic.timetable@1", timetable)], calendar } };
    render(createElement(AcademicView, { capabilities, snapshot, loading: true, onRefresh: async () => undefined }));
    expect(screen.getByText("目标学期课程")).toBeTruthy();
    expect(screen.queryByText("当前没有可用课表。")).toBeNull();
    expect(screen.queryByText("正在读取课表…")).toBeNull();
    await act(async () => { finish([]); });
    expect(screen.getByText("目标学期课程")).toBeTruthy();
    expect(screen.getByText("本次未获取到新课表，继续显示本地快照。")).toBeTruthy();
  });
  it("retains a persisted timetable when a refresh only returns empty terms", async () => {
    const capabilities: PluginCapabilityClient = {
      read: async <T,>(capability: PluginCapability) => capability === "academic.timetable@1"
        ? [{ ...record(capability, { terms: [{ ...timetable.terms[0], sessions: [] }] }), state: "live" }] as unknown as CapabilityRecord<T>[]
        : [record("academic.calendar-config@1", calendar)] as unknown as CapabilityRecord<T>[]
    };
    const snapshot = { ...createEmptyWorkspaceSnapshot({ generatedAt: "2026-09-17T00:00:00Z" }),
      academicTimetable: { records: [record("academic.timetable@1", timetable)], calendar } };
    render(createElement(AcademicView, { capabilities, snapshot, loading: true, onRefresh: async () => undefined }));
    expect(screen.getByText("目标学期课程")).toBeTruthy();
    expect(await screen.findByText("本次未获取到新课表，继续显示本地快照。")).toBeTruthy();
    expect(screen.getByText("目标学期课程")).toBeTruthy();
  });
  it("selects the next complete autumn-winter semester after the summer fallback window", async () => {
    render(
      createElement(AcademicView, {
        capabilities: createCapabilities([]),
        loading: false,
        onRefresh: async () => undefined,
        snapshot: { generatedAt: "2026-08-15T00:00:00.000Z" } as never
      })
    );

    const semester = await screen.findByRole("combobox", { name: "学期" });
    expect((semester as HTMLSelectElement).value).toBe("2026:1");
    expect(screen.getByText("目标学期课程")).toBeDefined();
    expect(screen.queryByText("历史学期课程")).toBeNull();
    expect(screen.getAllByText("目标学期课程")).toHaveLength(1);

    fireEvent.change(semester, { target: { value: "2026:2" } });
    expect(screen.getByText("这个学期暂时没有课程安排。")).toBeDefined();
  });

  it("prefers the spring-summer term (含短学期) inside the summer fallback window", async () => {
    render(
      createElement(AcademicView, {
        capabilities: createCapabilities([]),
        loading: false,
        onRefresh: async () => undefined,
        snapshot: { generatedAt: "2026-07-15T00:00:00.000Z" } as never
      })
    );

    // 2026-07-15 is 10 days after the 2|夏 window ended (2026-07-05), so the
    // aligned 14-day fallback keeps 小学期 courses visible.
    const semester = await screen.findByRole("combobox", { name: "学期" });
    expect((semester as HTMLSelectElement).value).toBe("2025:2");
    expect(screen.getByText("历史学期课程")).toBeDefined();
    expect(screen.getByText("春季课程")).toBeDefined();
    expect(screen.queryByText("目标学期课程")).toBeNull();
    expect(screen.getByRole("option", { name: "2025-2026 春夏学期（含短学期）" }))
      .toBeDefined();

    fireEvent.click(screen.getByRole("checkbox", { name: "只看短学期" }));
    expect(screen.getByText("历史学期课程")).toBeDefined();
    expect(screen.queryByText("春季课程")).toBeNull();
  });

  it("exposes five internal tabs and reads the selected academic capabilities", async () => {
    const reads: string[] = [];
    const capabilities = createCapabilities(reads);
    const { rerender } = render(
      createElement(AcademicView, {
        capabilities,
        loading: false,
        onRefresh: async () => undefined,
        snapshot: { generatedAt: "2026-08-30T00:00:00.000Z" } as never
      })
    );

    expect(screen.getByRole("button", { name: "课表" })).toBeDefined();
    expect(screen.getByRole("button", { name: "课程" })).toBeDefined();
    expect(screen.getByRole("button", { name: "考试" })).toBeDefined();
    expect(screen.getByRole("button", { name: "成绩" })).toBeDefined();
    expect(screen.getByRole("button", { name: "素拓" })).toBeDefined();
    expect(await screen.findByText("目标学期课程")).toBeDefined();
    expect(reads).toContain("academic.calendar-config@1");

    fireEvent.click(screen.getByRole("button", { name: "课程" }));
    expect(await screen.findByPlaceholderText("搜索课程、代码或学期")).toBeDefined();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课程" }), {
      target: { value: "COURSE101" }
    });
    expect(screen.getByText("COURSE101")).toBeDefined();

    fireEvent.change(screen.getByRole("textbox", { name: "搜索课程" }), {
      target: { value: "" }
    });
    fireEvent.click(screen.getByRole("button", { name: /第二门课程/ }));
    expect(screen.getByText("COURSE202")).toBeDefined();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索课程" }), {
      target: { value: "COURSE101" }
    });
    expect(screen.getByText("COURSE101")).toBeDefined();
    expect(screen.queryByText("REAL-2")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "素拓" }));
    expect(await screen.findByText("实践项目")).toBeDefined();
    expect(reads).toContain("practice.records@1");

    const beforeRefresh = reads.length;
    rerender(
      createElement(AcademicView, {
        capabilities,
        loading: false,
        onRefresh: async () => undefined,
        snapshot: { generatedAt: "2026-08-30T00:01:00.000Z" } as never
      })
    );
    await waitFor(() => expect(reads.length).toBeGreaterThan(beforeRefresh));
  });

  it("defaults the course catalog to the current term and keeps prior terms available", async () => {
    const historicalCourse = {
      ...courses.courses[0], sourceId: "history", courseName: "历史课程",
      academicYearStart: 2025, season: "2|春" as const,
      semesterLabel: "2025-2026 春夏学期"
    };
    const capabilities = createCapabilities([]);
    const originalRead = capabilities.read;
    capabilities.read = async <T,>(capability: PluginCapability) => capability === "academic.course-catalog@1"
      ? [record(capability, { courses: [...courses.courses, historicalCourse] })] as unknown as CapabilityRecord<T>[]
      : originalRead<T>(capability);
    render(createElement(AcademicView, {
      capabilities, loading: false, onRefresh: async () => undefined,
      snapshot: { generatedAt: "2026-09-15T00:00:00.000Z", term: { label: "2026-2027 秋冬学期", phase: "active", currentWeek: 1, progressPercent: 10 } } as never
    }));
    fireEvent.click(screen.getByRole("button", { name: "课程" }));
    expect(await screen.findAllByText("目标学期课程")).toHaveLength(2);
    expect(screen.queryByText("历史课程")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "课程学期" }), { target: { value: "2025:2" } });
    expect(screen.getAllByText("历史课程")).toHaveLength(2);
    expect(screen.queryByText("目标学期课程")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "课程学期" }), { target: { value: "all" } });
    expect(screen.getByText("历史课程")).toBeDefined();
    expect(screen.getAllByText("目标学期课程")).toHaveLength(2);
  });

  it("honors an explicit semester when navigation targets same-named courses", async () => {
    const historicalCourse = {
      ...courses.courses[0], sourceId: "history", realId: "HIST-1", courseCode: "HISTORY-CODE", courseName: "同名课程",
      academicYearStart: 2025, season: "2|春" as const,
      semesterLabel: "2025-2026 春夏学期"
    };
    const currentCourse = {
      ...courses.courses[0], sourceId: "current", realId: "CUR-1", courseCode: "CURRENT-CODE", courseName: "同名课程"
    };
    const capabilities = createCapabilities([]);
    const originalRead = capabilities.read;
    capabilities.read = async <T,>(capability: PluginCapability) => capability === "academic.course-catalog@1"
      ? [record(capability, { courses: [historicalCourse, currentCourse] })] as unknown as CapabilityRecord<T>[]
      : originalRead<T>(capability);
    render(createElement(AcademicView, {
      capabilities, loading: false, onRefresh: async () => undefined,
      snapshot: { generatedAt: "2026-09-15T00:00:00.000Z", term: { label: "2026-2027 秋冬学期", phase: "active", currentWeek: 1, progressPercent: 10 } } as never,
      navigationTarget: { requestId: "search-current-course", viewId: "academic", entityId: "同名课程", semester: "2026:1" }
    }));
    fireEvent.click(screen.getByRole("button", { name: "课程" }));
    expect(await screen.findByText("CURRENT-CODE")).toBeDefined();
    expect(screen.queryByText("HISTORY-CODE")).toBeNull();
    expect(screen.queryByText("课程标识")).toBeNull();
    expect((screen.getByRole("combobox", { name: "课程学期" }) as HTMLSelectElement).value).toBe("2026:1");
  });
});
