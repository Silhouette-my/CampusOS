import type {
  AcademicTermMetadata,
  AcademicCalendarQuarter,
  AcademicTimetableSeason,
  AcademicTimetableSession
} from "./pluginCapabilities";

export type AcademicSemesterNumber = 1 | 2;

export interface AcademicSemesterWindow {
  academicYearStart: number;
  semesterNumber: AcademicSemesterNumber;
  startDate: string;
  endDate: string;
}

export interface AcademicTimetableSessionContext {
  session: AcademicTimetableSession;
  providerId: string;
  academicYearStart: number;
  semesterNumber: AcademicSemesterNumber;
}

export const academicSemesterNumberForSeason = (
  season: AcademicTimetableSeason | string
): AcademicSemesterNumber | null => {
  const seasonName = season.split("|").at(-1);
  if (seasonName === "秋" || seasonName === "冬") return 1;
  if (seasonName === "春" || seasonName === "夏") return 2;
  return null;
};

export const academicSemesterKey = (
  academicYearStart: number,
  semesterNumber: AcademicSemesterNumber
): string => `${academicYearStart}:${semesterNumber}`;

/** Convert the academic-calendar label to the same key used by timetable semesters. */
export const academicSemesterKeyFromLabel = (label: string): string | null => {
  const normalized = label.trim().replaceAll("–", "-").replaceAll("—", "-");
  const year = /(20\d{2})\s*-\s*20\d{2}/.exec(normalized);
  if (!year) return null;
  const standaloneTerm = normalized.replace(/含\s*(?:小)?短学期/g, "");
  if (/(?:^|[^含])(?:短学期|小学期)/.test(standaloneTerm)) return `${year[1]}:short`;
  if (/秋|冬/.test(standaloneTerm)) return `${year[1]}:1`;
  if (/春|夏/.test(standaloneTerm)) return `${year[1]}:2`;
  return null;
};

export type AcademicTermScope = "current" | "other" | "unknown";

/** Only a source label with an academic year can prove the term; IDs and due dates cannot. */
export const classifyAcademicTerm = (currentTermLabel: string, metadata: AcademicTermMetadata): AcademicTermScope => {
  const current = academicSemesterKeyFromLabel(currentTermLabel);
  const item = metadata.semesterName ? academicSemesterKeyFromLabel(metadata.semesterName) : null;
  return !current || !item ? "unknown" : current === item ? "current" : "other";
};

export const copyAcademicTermMetadata = (metadata: AcademicTermMetadata): AcademicTermMetadata => ({
  ...(metadata.courseId !== undefined ? { courseId: metadata.courseId } : {}),
  ...(metadata.academicYearId !== undefined ? { academicYearId: metadata.academicYearId } : {}),
  ...(metadata.semesterId !== undefined ? { semesterId: metadata.semesterId } : {}),
  ...(metadata.semesterName !== undefined ? { semesterName: metadata.semesterName } : {})
});

export const formatAcademicSemesterLabel = (
  academicYearStart: number,
  semesterNumber: AcademicSemesterNumber
): string => `${academicYearStart}-${academicYearStart + 1} ${
  semesterNumber === 1 ? "秋冬学期" : "春夏学期（含短学期）"
}`;

const formatShanghaiDate = (dateTime: string): string => {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit"
    })
      .formatToParts(new Date(dateTime))
      .filter((part) => part.type !== "literal")
      .map((part) => [part.type, part.value])
  );
  return `${values.year}-${values.month}-${values.day}`;
};

export const buildAcademicSemesterWindows = (
  quarters: readonly AcademicCalendarQuarter[]
): AcademicSemesterWindow[] => {
  const bySemester = new Map<string, AcademicSemesterWindow>();
  for (const quarter of quarters) {
    const semesterNumber = academicSemesterNumberForSeason(quarter.season);
    if (semesterNumber === null) continue;
    const key = academicSemesterKey(quarter.academicYearStart, semesterNumber);
    const existing = bySemester.get(key);
    bySemester.set(key, {
      academicYearStart: quarter.academicYearStart,
      semesterNumber,
      // 学期从「开始上课日」起算。quarter.startDate 是学季区间起始日，可能落在
      // 报到注册日（2026-2027 秋冬为 09-11），不能当成学期已经开始。
      startDate:
        existing && existing.startDate < quarter.classesBeginDate
          ? existing.startDate
          : quarter.classesBeginDate,
      endDate:
        existing && existing.endDate > quarter.endDate
          ? existing.endDate
          : quarter.endDate
    });
  }

  return [...bySemester.values()].sort((left, right) =>
    left.startDate.localeCompare(right.startDate)
  );
};

export const selectAcademicSemesterWindow = (
  quarters: readonly AcademicCalendarQuarter[],
  generatedAt: string
): AcademicSemesterWindow | null => {
  const windows = buildAcademicSemesterWindows(quarters);
  if (windows.length === 0) return null;
  const today = formatShanghaiDate(generatedAt);

  // The upstream model exposes one current Semester.
  // CampusOS mechanically groups ZJU's two quarter records into that Semester.
  const active = windows.find(
    (window) => window.startDate <= today && today <= window.endDate
  );
  if (active) return active;

  // The second loaded semester stays
  // current only while the latest period ended within the previous 14 days.
  // CampusOS mechanically applies that boundary to the spring-summer window so
  // 小学期 remains visible briefly after classes end, without hiding the next
  // complete autumn-winter semester for the rest of the summer break.
  const recentSpringSummer = windows
    .filter((window) => window.semesterNumber === 2 && window.endDate < today)
    .sort((left, right) => right.endDate.localeCompare(left.endDate))[0];
  if (recentSpringSummer) {
    const daysSinceEnd = Math.round(
      (Date.parse(today) - Date.parse(recentSpringSummer.endDate)) /
        (24 * 60 * 60 * 1000)
    );
    if (daysSinceEnd <= SUMMER_TERM_FALLBACK_DAYS) {
      return recentSpringSummer;
    }
  }

  return (
    windows.find((window) => window.startDate > today) ??
    windows.at(-1) ??
    null
  );
};

/** 14 天内仍视为当前学期。 */
export const SUMMER_TERM_FALLBACK_DAYS = 14;

const sameRepeatPattern = (
  left: AcademicTimetableSession,
  right: AcademicTimetableSession
): boolean =>
  left.dayOfWeek === right.dayOfWeek &&
  left.weekPattern === right.weekPattern &&
  left.location === right.location &&
  left.teacher === right.teacher &&
  left.confirmed === right.confirmed &&
  left.weeks?.length === right.weeks?.length &&
  (left.weeks?.every((week, index) => week === right.weeks?.[index]) ?? true);

export const mergeAcademicTimetableSessions = (
  entries: readonly AcademicTimetableSessionContext[]
): AcademicTimetableSessionContext[] => {
  // The context fields only preserve provider and semester provenance.
  const courses = new Map<string, AcademicTimetableSessionContext[]>();
  for (const entry of entries) {
    const courseIdentity = entry.session.courseId?.trim()
      ? `id:${entry.session.courseId.trim()}`
      : `name:${entry.session.courseName}`;
    const courseKey = [
      entry.providerId,
      entry.academicYearStart,
      entry.semesterNumber,
      courseIdentity
    ].join(":");
    const sessions = courses.get(courseKey) ?? [];
    const firstPeriod = entry.session.periods[0];
    if (firstPeriod === undefined) continue;

    // Only identical period spans may combine their half-semester flags.
    // Matching just the first period would discard a longer source session.
    const duplicate = sessions.find(
      (current) =>
        sameRepeatPattern(current.session, entry.session) &&
        current.session.periods.length === entry.session.periods.length &&
        current.session.periods.every((period, index) => period === entry.session.periods[index])
    );
    if (duplicate) {
      duplicate.session.firstHalf ||= entry.session.firstHalf;
      duplicate.session.secondHalf ||= entry.session.secondHalf;
      continue;
    }

    const adjacent = sessions.find(
      (current) =>
        sameRepeatPattern(current.session, entry.session) &&
        current.session.firstHalf === entry.session.firstHalf &&
        current.session.secondHalf === entry.session.secondHalf &&
        current.session.periods.at(-1)! + 1 === firstPeriod
    );
    if (adjacent) {
      adjacent.session.periods.push(...entry.session.periods);
      continue;
    }

    sessions.push({
      ...entry,
      session: {
        ...entry.session,
        periods: [...entry.session.periods],
        ...(entry.session.weeks ? { weeks: [...entry.session.weeks] } : {})
      }
    });
    courses.set(courseKey, sessions);
  }
  return [...courses.values()].flat();
};
