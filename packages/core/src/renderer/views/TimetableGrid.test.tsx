/* @vitest-environment jsdom */

import { createElement } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { AcademicTimetableSession } from "@campusos/shared";
import { TimetableGrid } from "@campusos/plugin-academic";

afterEach(cleanup);

const session = (overrides: Partial<AcademicTimetableSession>): { providerId: string; session: AcademicTimetableSession } => ({
  providerId: "zju",
  session: {
    sourceId: "s1",
    courseName: "数据库系统",
    teacher: "测试教师",
    location: "曹西-201",
    dayOfWeek: 2,
    periods: [6, 7, 8],
    firstHalf: true,
    secondHalf: true,
    weekPattern: "all",
    confirmed: true,
    ...overrides
  }
});

describe("TimetableGrid", () => {
  it("places a course in its weekday column spanning its periods", () => {
    render(createElement(TimetableGrid, {
      sessions: [session({})],
      periodTimes: [{ period: 6, start: "13:25", end: "14:10" }]
    }));
    const block = screen.getByText("数据库系统").closest(".timetable-grid-block") as HTMLElement;
    expect(block.style.gridColumn).toBe("3");
    expect(block.style.gridRow).toBe("7 / 10");
    expect(screen.getByText("13:25")).toBeTruthy();
  });

  it("merges odd and even week courses that share a slot into one block", () => {
    render(createElement(TimetableGrid, {
      sessions: [
        session({ sourceId: "a", courseName: "计算机网络", weekPattern: "odd", dayOfWeek: 4, periods: [1, 2] }),
        session({ sourceId: "b", courseName: "操作系统", weekPattern: "even", dayOfWeek: 4, periods: [1, 2] })
      ]
    }));
    const blocks = document.querySelectorAll(".timetable-grid-block");
    expect(blocks).toHaveLength(1);
    expect(screen.getByText(/单周/)).toBeTruthy();
    expect(screen.getByText(/双周/)).toBeTruthy();
  });
});
