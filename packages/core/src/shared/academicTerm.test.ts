import { describe, expect, it } from "vitest";
import { classifyAcademicTerm } from "@campusos/shared";

describe("source-owned academic term classification", () => {
  const current = "2026-2027 秋学期";
  it("matches academic years and combined quarters, with short semesters separate", () => {
    expect(classifyAcademicTerm(current, { semesterName: "2026-2027 秋冬学期" })).toBe("current");
    expect(classifyAcademicTerm(current, { semesterName: "2025-2026 秋冬学期" })).toBe("other");
    expect(classifyAcademicTerm(current, { semesterName: "2026-2027 春夏学期" })).toBe("other");
    expect(classifyAcademicTerm("2025-2026 春夏学期（含短学期）", { semesterName: "2025-2026 短学期" })).toBe("other");
  });
  it("does not infer a year from IDs, course names, or the current calendar", () => {
    expect(classifyAcademicTerm(current, {})).toBe("unknown");
    expect(classifyAcademicTerm(current, { courseId: "2026", academicYearId: "12", semesterId: "34", semesterName: "秋冬学期" })).toBe("unknown");
    expect(classifyAcademicTerm("校历不可用", { semesterName: "2026-2027 秋冬学期" })).toBe("unknown");
  });
});
