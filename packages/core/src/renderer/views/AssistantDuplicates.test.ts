import { describe, expect, it } from "vitest";
import type { CampusDeadline } from "@campusos/shared";
import { findLikelyDuplicate } from "@campusos/plugin-ai-assistant";

const deadline = (overrides: Partial<CampusDeadline>): CampusDeadline => ({
  id: "d1",
  title: "软件工程课程设计报告",
  dueAt: "2026-10-28T07:00:00Z",
  sourceId: "zju-learning",
  kind: "assignment",
  priority: "important",
  courseName: "软件工程课程设计",
  ...overrides
} as CampusDeadline);

describe("findLikelyDuplicate", () => {
  it("matches an existing deadline on the same Shanghai day with an overlapping title", () => {
    const match = findLikelyDuplicate({ title: "课程设计报告", courseName: "", deadlineAt: "2026-10-28T15:00" }, [deadline({})]);
    expect(match?.id).toBe("d1");
  });

  it("matches by course name when titles differ", () => {
    const match = findLikelyDuplicate({ title: "设计报告初稿", courseName: "软件工程课程设计", deadlineAt: "2026-10-28T23:59" }, [deadline({})]);
    expect(match?.id).toBe("d1");
  });

  it("ignores deadlines on another day or without a candidate date", () => {
    expect(findLikelyDuplicate({ title: "课程设计报告", courseName: "", deadlineAt: "2026-10-29T15:00" }, [deadline({})])).toBeNull();
    expect(findLikelyDuplicate({ title: "课程设计报告", courseName: "", deadlineAt: "" }, [deadline({})])).toBeNull();
  });
});
