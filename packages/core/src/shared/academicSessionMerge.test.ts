import { describe, expect, it } from "vitest";
import { mergeAcademicTimetableSessions, type AcademicTimetableSession, type AcademicTimetableSessionContext } from "@campusos/shared";

const entry = (sourceId: string, overrides: Partial<AcademicTimetableSession> = {}): AcademicTimetableSessionContext => ({
  providerId: "provider", academicYearStart: 2026, semesterNumber: 1,
  session: {
    sourceId, courseId: "course", courseName: "Course", teacher: "Teacher", location: "Room",
    dayOfWeek: 1, periods: [1], firstHalf: true, secondHalf: false,
    weekPattern: "all", confirmed: true, ...overrides
  }
});

describe("timetable merge preserves each occurrence's scope", () => {
  it("retains explicit week sets and differently confirmed or taught sessions", () => {
    const input = [entry("early", { weeks: [1, 2, 3] }), entry("late", { weeks: [4, 5, 6] }),
      entry("unconfirmed", { weeks: [1, 2, 3], confirmed: false }),
      entry("other-teacher", { weeks: [1, 2, 3], teacher: "Other" })];
    expect(mergeAcademicTimetableSessions(input)).toEqual(input);
  });

  it("does not extend an autumn period into an adjacent winter period", () => {
    const input = [entry("autumn"), entry("winter", { periods: [2], firstHalf: false, secondHalf: true })];
    expect(mergeAcademicTimetableSessions(input)).toEqual(input);
  });

  it("does not drop additional periods just because their first period matches", () => {
    const input = [entry("short"), entry("long", { periods: [1, 2] })];
    expect(mergeAcademicTimetableSessions(input)).toEqual(input);
  });

  it("still combines identical half copies and truly adjacent sessions without mutating inputs", () => {
    const autumn = entry("autumn");
    const winter = entry("winter", { firstHalf: false, secondHalf: true });
    const both = entry("both", { periods: [2], firstHalf: true, secondHalf: true });
    const input = [autumn, winter, both];
    const before = structuredClone(input);
    expect(mergeAcademicTimetableSessions(input)).toEqual([
      entry("autumn", { periods: [1, 2], firstHalf: true, secondHalf: true })
    ]);
    expect(input).toEqual(before);
  });
});
