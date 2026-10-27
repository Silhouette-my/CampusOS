import type { CampusDeadline } from "@campusos/shared";

const shanghaiDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

const normalize = (value: string): string =>
  value.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

/**
 * Finds an existing deadline the candidate most likely duplicates: same day in
 * Asia/Shanghai, and either the titles contain one another or both name the same
 * course. `deadlineAt` is the datetime-local value from the candidate form.
 */
export const findLikelyDuplicate = (
  candidate: { title: string; courseName: string; deadlineAt: string },
  deadlines: readonly CampusDeadline[]
): CampusDeadline | null => {
  const day = candidate.deadlineAt.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const title = normalize(candidate.title);
  const course = normalize(candidate.courseName);
  return deadlines.find((deadline) => {
    const due = new Date(deadline.dueAt);
    if (!Number.isFinite(due.getTime()) || shanghaiDate.format(due) !== day) return false;
    const existing = normalize(deadline.title);
    const titlesOverlap = title.length > 0 && existing.length > 0 && (existing.includes(title) || title.includes(existing));
    const sameCourse = course.length > 0 && normalize(deadline.courseName ?? "") === course;
    return titlesOverlap || sameCourse;
  }) ?? null;
};
