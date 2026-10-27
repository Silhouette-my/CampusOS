import type { PtaFixtureRecord, ZdbkObservation } from "./siteSnapshotEngine";

/** Metadata from the currently rendered page. Never implies whole-site coverage. */
export type SiteSnapshot =
  | { kind: "zdbk.applications.v1"; attemptedAt: string; observedAt: string; applications: ZdbkObservation["applications"] }
  | { kind: "pta.assignments.v1"; attemptedAt: string; observedAt: string; assignments: PtaFixtureRecord[] };
export type SiteCapture = { source: "zdbk" | "pta"; page: { origin: string; path: string }; observedAt: string; siteSnapshot: SiteSnapshot };
