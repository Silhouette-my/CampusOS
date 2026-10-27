import type { SupportedSource } from "../protocol.js";

export interface ParsedFixtureRecord {
  readonly externalId: string;
  readonly title: string;
  readonly status: "open" | "submitted" | "unknown";
  readonly dueAt?: string;
}

/** Parses structured synthetic fixture data only; no selectors or live-page assumptions. */
export function parseStructuredFixture(source: SupportedSource, input: unknown): ParsedFixtureRecord[] {
  if (!isRecord(input) || input.fixtureSource !== source || !Array.isArray(input.records)) {
    throw new Error("INVALID_FIXTURE");
  }
  return input.records.map((item) => {
    if (
      !isRecord(item) ||
      typeof item.externalId !== "string" || item.externalId.length === 0 || item.externalId.length > 128 ||
      typeof item.title !== "string" || item.title.length === 0 || item.title.length > 512
    ) {
      throw new Error("INVALID_FIXTURE_RECORD");
    }
    const status = item.status === "open" || item.status === "submitted" ? item.status : "unknown";
    if (item.dueAt !== undefined && (typeof item.dueAt !== "string" || !Number.isFinite(Date.parse(item.dueAt)))) {
      throw new Error("INVALID_FIXTURE_DATE");
    }
    return {
      externalId: item.externalId,
      title: item.title,
      status,
      ...(typeof item.dueAt === "string" ? { dueAt: item.dueAt } : {})
    };
  });
}

export const fixtureAdapterSources: readonly SupportedSource[] = ["zdbk", "pta"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
