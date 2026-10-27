/** Minimal, deterministic iCalendar export for explicitly selected Hub items. */
export type HubCalendarExportItem = {
  id: string;
  title: string;
  /** RFC3339 instant; absent/null means the time is unknown and the item is omitted. */
  startAt?: string | null;
  /** Explicit ISO date is exported as an all-day event. */
  allDayDate?: string | null;
  endAt?: string | null;
  description?: string | null;
};

export type HubCalendarExportResult = { ics: string; eventCount: number; warnings: string[] };

const escapeText = (value: string): string => value
  .replace(/\\/g, "\\\\")
  .replace(/\r\n|\r|\n/g, "\\n")
  .replace(/,/g, "\\,")
  .replace(/;/g, "\\;");

const formatUtc = (value: string): string => {
  const datePart = value.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) {
    throw new TypeError(`Calendar timestamp must include an explicit timezone: ${value}`);
  }
  formatDate(datePart);
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError(`Invalid calendar timestamp: ${value}`);
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
};

const formatDate = (value: string): string => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new TypeError(`Invalid all-day date: ${value}`);
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new TypeError(`Invalid all-day date: ${value}`);
  }
  return value.replace(/-/g, "");
};

// RFC 5545 limits content lines to 75 octets. Fold by UTF-8 byte length and
// prepend one space to continuation lines; do not split Unicode code points.
const foldLine = (line: string): string => {
  const chunks: string[] = [];
  let current = "";
  let octets = 0;
  const encoder = new TextEncoder();
  for (const character of line) {
    const size = encoder.encode(character).length;
    if (octets + size > 75) {
      chunks.push(current);
      current = ` ${character}`;
      octets = 1 + size;
    } else {
      current += character;
      octets += size;
    }
  }
  chunks.push(current);
  return chunks.join("\r\n");
};

const stableUid = (id: string): string => `${encodeURIComponent(id)}@campusos.local`;

/**
 * Export an explicitly selected set of items. `revision` is the Hub revision
 * used as SEQUENCE, while `generatedAt` is the stable DTSTAMP for this export.
 * Items without an explicit timed instant or all-day date are omitted.
 */
export const exportHubCalendar = (input: {
  items: readonly HubCalendarExportItem[];
  revision: number;
  generatedAt: string;
}): HubCalendarExportResult => {
  if (!Number.isSafeInteger(input.revision) || input.revision < 0) throw new TypeError("Calendar revision must be a non-negative safe integer");
  const stamp = formatUtc(input.generatedAt);
  const warnings: string[] = [];
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//CampusOS//Hub Calendar//EN", "CALSCALE:GREGORIAN"];
  const seen = new Set<string>();
  let eventCount = 0;

  for (const item of input.items) {
    if (!item.id.trim()) throw new TypeError("Calendar item id must not be empty");
    if (seen.has(item.id)) throw new TypeError(`Duplicate calendar item id: ${item.id}`);
    seen.add(item.id);
    const allDayDate = item.allDayDate ?? null;
    const startAt = item.startAt ?? null;
    if (allDayDate === null && startAt === null) {
      warnings.push(`Omitted ${item.id}: event time is unknown.`);
      continue;
    }
    const eventLines = [
      "BEGIN:VEVENT",
      `UID:${stableUid(item.id)}`,
      `DTSTAMP:${stamp}`,
      `SEQUENCE:${input.revision}`,
      `SUMMARY:${escapeText(item.title)}`,
    ];
    if (allDayDate !== null) {
      const date = formatDate(allDayDate);
      eventLines.push(`DTSTART;VALUE=DATE:${date}`);
      // iCalendar all-day DTEND is exclusive; a one-day event ends next day.
      const nextDate = new Date(`${allDayDate}T00:00:00.000Z`);
      nextDate.setUTCDate(nextDate.getUTCDate() + 1);
      eventLines.push(`DTEND;VALUE=DATE:${nextDate.toISOString().slice(0, 10).replace(/-/g, "")}`);
    } else {
      const start = formatUtc(startAt!);
      eventLines.push(`DTSTART:${start}`);
      if (item.endAt != null) {
        const end = formatUtc(item.endAt);
        if (new Date(item.endAt).getTime() <= new Date(startAt!).getTime()) throw new TypeError(`Calendar event end must follow start: ${item.id}`);
        eventLines.push(`DTEND:${end}`);
      }
    }
    if (item.description) eventLines.push(`DESCRIPTION:${escapeText(item.description)}`);
    eventLines.push("END:VEVENT");
    lines.push(...eventLines);
    eventCount += 1;
  }

  lines.push("END:VCALENDAR");
  return { ics: `${lines.map(foldLine).join("\r\n")}\r\n`, eventCount, warnings };
};
