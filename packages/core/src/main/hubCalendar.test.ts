import { describe, expect, it } from "vitest";
import { exportHubCalendar } from "../../../shared/src/hubCalendar";

describe("Hub ICS export", () => {
  it("uses stable item UIDs and revision sequence, normalizing instants to UTC", () => {
    const input = {
      revision: 12,
      generatedAt: "2026-10-14T10:20:30.123+08:00",
      items: [{ id: "course/作业 1", title: "作业", startAt: "2026-10-15T13:00:00+08:00", endAt: "2026-10-15T14:00:00+08:00" }],
    } as const;
    const first = exportHubCalendar(input);
    const second = exportHubCalendar(input);
    expect(first.ics).toBe(second.ics);
    expect(first.ics).toContain("UID:course%2F%E4%BD%9C%E4%B8%9A%201@campusos.local");
    expect(first.ics).toContain("DTSTAMP:20261014T022030Z");
    expect(first.ics).toContain("SEQUENCE:12");
    expect(first.ics).toContain("DTSTART:20261015T050000Z");
    expect(first.ics).toContain("DTEND:20261015T060000Z");
  });

  it("exports explicitly dated all-day events with exclusive end and omits unknown time", () => {
    const result = exportHubCalendar({
      revision: 2,
      generatedAt: "2026-10-14T00:00:00Z",
      items: [
        { id: "day", title: "全天", allDayDate: "2026-10-20" },
        { id: "unknown", title: "时间未定" },
      ],
    });
    expect(result.eventCount).toBe(1);
    expect(result.ics).toContain("DTSTART;VALUE=DATE:20261020");
    expect(result.ics).toContain("DTEND;VALUE=DATE:20261021");
    expect(result.ics).not.toContain("SUMMARY:时间未定");
    expect(result.warnings).toEqual(["Omitted unknown: event time is unknown."]);
  });

  it("escapes text and folds UTF-8 content lines to at most 75 octets", () => {
    const result = exportHubCalendar({
      revision: 0,
      generatedAt: "2026-10-14T00:00:00Z",
      items: [{ id: "x", title: `标题,含;分隔\\符\n${"界面".repeat(40)}`, startAt: "2026-10-14T08:00:00Z" }],
    });
    expect(result.ics).toContain("SUMMARY:标题\\,含\\;分隔\\\\符\\n");
    expect(result.ics).toMatch(/\r\n /);
    for (const line of result.ics.split("\r\n").filter(Boolean)) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(result.ics).not.toMatch(/(?<!\r)\n/);
  });

  it("rejects invalid dates, end-before-start, and duplicate identities", () => {
    const base = { revision: 1, generatedAt: "2026-10-14T00:00:00Z" };
    expect(() => exportHubCalendar({ ...base, items: [{ id: "x", title: "x", allDayDate: "2026-02-30" }] })).toThrow("Invalid all-day date");
    expect(() => exportHubCalendar({ ...base, items: [{ id: "x", title: "x", startAt: "2026-10-14T08:00:00Z", endAt: "2026-10-14T07:00:00Z" }] })).toThrow("end must follow start");
    expect(() => exportHubCalendar({ ...base, items: [{ id: "x", title: "x", startAt: "2026-10-14T08:00:00" }] })).toThrow("explicit timezone");
    expect(() => exportHubCalendar({ ...base, items: [{ id: "x", title: "x", allDayDate: "2026-10-14" }, { id: "x", title: "y", startAt: "2026-10-14T08:00:00Z" }] })).toThrow("Duplicate calendar item id");
  });
});
