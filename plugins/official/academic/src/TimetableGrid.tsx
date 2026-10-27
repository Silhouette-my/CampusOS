import type { AcademicTimetableSession, PeriodTimeRecord } from "@campusos/shared";

const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const PERIOD_COUNT = 13;
/** 上午 1–5、下午 6–10、晚上 11–13：在 6、11 节上方画一条较深的分隔线。 */
const SECTION_STARTS = new Set([6, 11]);

const weekPatternLabel = (value: AcademicTimetableSession["weekPattern"]): string | null =>
  value === "odd" ? "单周" : value === "even" ? "双周" : null;

interface TimetableGridProps {
  sessions: ReadonlyArray<{ providerId: string; session: AcademicTimetableSession }>;
  periodTimes?: ReadonlyArray<PeriodTimeRecord>;
  /** 1–7（周一到周日）；高亮今天所在的列。 */
  today?: number;
}

interface GridBlock {
  key: string;
  day: number;
  start: number;
  end: number;
  entries: AcademicTimetableSession[];
}

/**
 * 课表周网格：列为周一到周日，行为 13 节。同一天同一节段的课（如单双周轮换）合并成一个色块，
 * 避免在网格里重叠。
 */
export const TimetableGrid = ({ sessions, periodTimes = [], today }: TimetableGridProps): JSX.Element => {
  const blocks = new Map<string, GridBlock>();
  for (const { session } of sessions) {
    if (session.dayOfWeek < 1 || session.dayOfWeek > 7 || session.periods.length === 0) continue;
    const start = Math.max(1, Math.min(...session.periods));
    const end = Math.min(PERIOD_COUNT, Math.max(...session.periods));
    const key = `${session.dayOfWeek}:${start}:${end}`;
    const block = blocks.get(key) ?? { key, day: session.dayOfWeek, start, end, entries: [] };
    block.entries.push(session);
    blocks.set(key, block);
  }
  const startTime = (period: number): string | undefined =>
    periodTimes.find((record) => record.period === period)?.start;

  return (
    <section className="timetable-grid" aria-label="课表周视图">
      <div className="timetable-grid-corner" style={{ gridColumn: 1, gridRow: 1 }} />
      {WEEKDAYS.map((label, index) => (
        <div
          key={label}
          className={today === index + 1 ? "timetable-grid-day is-today" : "timetable-grid-day"}
          style={{ gridColumn: index + 2, gridRow: 1 }}
        >
          {label}
        </div>
      ))}
      {Array.from({ length: PERIOD_COUNT }, (_, index) => {
        const period = index + 1;
        const divider = SECTION_STARTS.has(period) ? " is-section-start" : "";
        return [
          <div key={`p${period}`} className={`timetable-grid-period${divider}`} style={{ gridColumn: 1, gridRow: period + 1 }}>
            {startTime(period) ? <span>{startTime(period)}</span> : null}
            <strong>{period}</strong>
          </div>,
          ...WEEKDAYS.map((label, day) => (
            <div
              key={`c${period}-${label}`}
              aria-hidden="true"
              className={`timetable-grid-cell${divider}${today === day + 1 ? " is-today" : ""}`}
              style={{ gridColumn: day + 2, gridRow: period + 1 }}
            />
          ))
        ];
      })}
      {[...blocks.values()].map((block) => (
        <div
          key={block.key}
          className="timetable-grid-block"
          data-course-name={block.entries[0]?.courseName}
          style={{ gridColumn: block.day + 1, gridRow: `${block.start + 1} / ${block.end + 2}` }}
        >
          {block.entries.map((entry) => (
            <div key={`${entry.sourceId}:${entry.weekPattern}`} className="timetable-grid-entry">
              <strong>{entry.courseName}</strong>
              <span>
                {[entry.location ?? "地点待定", weekPatternLabel(entry.weekPattern)].filter(Boolean).join(" · ")}
              </span>
            </div>
          ))}
        </div>
      ))}
    </section>
  );
};
