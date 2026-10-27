import { applyHubSync, createHubState } from "./hubEngine";
import type { CampusHubStateV1, HubChange, HubSourceStatus } from "./hub";
import type { LearningAssignmentRecord } from "./pluginCapabilities";

export type ZdbkApplicationStage = "unknown" | "draft" | "submitted" | "processing" | "approved" | "rejected";
export type ZdbkApplicationRecord = {
  applicationId: string;
  title: string;
  rawStatus: string | null;
  status: ZdbkApplicationStage;
  observedAt: string;
};
export type ZdbkObservation = {
  outcome: "success" | "failed";
  attemptedAt: string;
  observedAt: string;
  applications: Array<Omit<ZdbkApplicationRecord, "observedAt">>;
  failureCode?: string;
};
export type ZdbkSnapshotState = {
  version: 1;
  revision: number;
  applications: ZdbkApplicationRecord[];
  source: {
    attemptedAt: string | null;
    lastSuccessAt: string | null;
    status: "unknown" | "ok" | "failed";
    warning: string | null;
  };
};
export type ZdbkSnapshotChange = {
  kind: "status_changed";
  applicationId: string;
  before: ZdbkApplicationStage;
  after: ZdbkApplicationStage;
  observedAt: string;
};
const MAX_FIXTURE_ROWS = 1000;
const MAX_FIXTURE_OBSERVATIONS = 100;

export const createZdbkSnapshotState = (): ZdbkSnapshotState => ({
  version: 1,
  revision: 0,
  applications: [],
  source: { attemptedAt: null, lastSuccessAt: null, status: "unknown", warning: null }
});

export function parseZdbkObservation(value: unknown): ZdbkObservation {
  if (!isRecord(value) || Object.keys(value).some((key) => ![
    "outcome", "attemptedAt", "observedAt", "applications", "failureCode"
  ].includes(key))) throw new Error("INVALID_ZDBK_OBSERVATION");
  if (value.outcome !== "success" && value.outcome !== "failed") throw new Error("INVALID_ZDBK_OUTCOME");
  assertTimestamp(value.attemptedAt, "attemptedAt");
  assertTimestamp(value.observedAt, "observedAt");
  if (!Array.isArray(value.applications) || value.applications.length > MAX_FIXTURE_ROWS) throw new Error("INVALID_ZDBK_APPLICATIONS");
  if (value.outcome === "failed" && value.applications.length !== 0) throw new Error("FAILED_OBSERVATION_HAS_RECORDS");
  if (value.failureCode !== undefined && (typeof value.failureCode !== "string" || !/^[A-Z0-9_]{1,64}$/.test(value.failureCode))) {
    throw new Error("INVALID_FAILURE_CODE");
  }
  const seen = new Set<string>();
  const applications = value.applications.map((entry) => {
    if (!isRecord(entry) || Object.keys(entry).some((key) => !["applicationId", "title", "rawStatus", "status"].includes(key))) {
      throw new Error("INVALID_ZDBK_APPLICATION");
    }
    if (typeof entry.applicationId !== "string" || entry.applicationId.trim() === "" || entry.applicationId.length > 128) {
      throw new Error("INVALID_APPLICATION_ID");
    }
    if (seen.has(entry.applicationId)) throw new Error("DUPLICATE_APPLICATION_ID");
    seen.add(entry.applicationId);
    if (typeof entry.title !== "string" || entry.title.trim() === "" || entry.title.length > 512) {
      throw new Error("INVALID_APPLICATION_TITLE");
    }
    if (!(entry.rawStatus === null || typeof entry.rawStatus === "string" && entry.rawStatus.length <= 512)) throw new Error("INVALID_RAW_STATUS");
    if (!isApplicationStage(entry.status)) throw new Error("INVALID_APPLICATION_STATUS");
    return {
      applicationId: entry.applicationId,
      title: entry.title,
      rawStatus: entry.rawStatus,
      status: entry.status
    };
  });
  return {
    outcome: value.outcome,
    attemptedAt: value.attemptedAt,
    observedAt: value.observedAt,
    applications,
    ...(typeof value.failureCode === "string" ? { failureCode: value.failureCode } : {})
  };
}

export function applyZdbkObservation(
  state: ZdbkSnapshotState,
  inputValue: unknown
): { state: ZdbkSnapshotState; changes: ZdbkSnapshotChange[] } {
  const observation = parseZdbkObservation(inputValue);
  if (state.version !== 1 || !Number.isSafeInteger(state.revision) || state.revision < 0 || !Array.isArray(state.applications)) {
    throw new Error("INVALID_ZDBK_STATE");
  }
  const fail = (warning: string): { state: ZdbkSnapshotState; changes: ZdbkSnapshotChange[] } => ({
    state: { ...state, source: { ...state.source, attemptedAt: observation.attemptedAt, status: "failed", warning } },
    changes: []
  });
  if (observation.outcome === "failed") return fail(observation.failureCode ?? "SOURCE_READ_FAILED");
  if (state.source.lastSuccessAt && Date.parse(observation.observedAt) < Date.parse(state.source.lastSuccessAt)) {
    return fail("STALE_OBSERVATION");
  }

  const existing = new Map(state.applications.map((item) => [item.applicationId, item]));
  const incomingById = new Map(observation.applications.map((item) => [item.applicationId, item]));
  const changes: ZdbkSnapshotChange[] = [];
  let contentChanged = false;
  const applications = state.applications.map((item) => {
    const incoming = incomingById.get(item.applicationId);
    if (!incoming) return item;
    if (item.status !== incoming.status) {
      changes.push({ kind: "status_changed", applicationId: item.applicationId, before: item.status, after: incoming.status, observedAt: observation.observedAt });
    }
    if (item.status !== incoming.status || item.rawStatus !== incoming.rawStatus || item.title !== incoming.title) contentChanged = true;
    return { ...incoming, observedAt: observation.observedAt };
  });
  for (const incoming of observation.applications) {
    if (existing.has(incoming.applicationId)) continue;
    applications.push({ ...incoming, observedAt: observation.observedAt });
    contentChanged = true;
  }
  // Missing rows in a page snapshot are never treated as completed or removed applications.
  const next: ZdbkSnapshotState = {
    version: 1,
    revision: state.revision + (contentChanged ? 1 : 0),
    applications,
    source: { attemptedAt: observation.attemptedAt, lastSuccessAt: observation.observedAt, status: "ok", warning: null }
  };
  return { state: next, changes };
}

export type PtaFixtureRecord = {
  sourceId: string;
  title: string;
  courseName: string;
  dueAt: string | null;
  submissionStatus: "submitted" | "pending" | "unknown";
  rawSubmissionStatus: string | null;
  rawScore: string | null;
};
export type PtaObservation = {
  outcome: "success" | "failed";
  attemptedAt: string;
  observedAt: string;
  assignments: PtaFixtureRecord[];
  failureCode?: string;
};
export type PtaRawScoreObservation = { sourceId: string; rawScore: string | null; interpretation: "unknown" };
export type PtaSnapshotState = { hub: CampusHubStateV1; rawScores: PtaRawScoreObservation[] };
export const createPtaSnapshotState = (accountId: string): PtaSnapshotState => ({
  hub: createHubState(accountId),
  rawScores: []
});

export function parsePtaObservation(value: unknown): PtaObservation {
  if (!isRecord(value) || Object.keys(value).some((key) => ![
    "outcome", "attemptedAt", "observedAt", "assignments", "failureCode"
  ].includes(key))) throw new Error("INVALID_PTA_OBSERVATION");
  if (value.outcome !== "success" && value.outcome !== "failed") throw new Error("INVALID_PTA_OUTCOME");
  assertTimestamp(value.attemptedAt, "attemptedAt");
  assertTimestamp(value.observedAt, "observedAt");
  if (!Array.isArray(value.assignments) || value.assignments.length > MAX_FIXTURE_ROWS) throw new Error("INVALID_PTA_ASSIGNMENTS");
  if (value.outcome === "failed" && value.assignments.length !== 0) throw new Error("FAILED_OBSERVATION_HAS_RECORDS");
  if (value.failureCode !== undefined && (typeof value.failureCode !== "string" || !/^[A-Z0-9_]{1,64}$/.test(value.failureCode))) {
    throw new Error("INVALID_FAILURE_CODE");
  }
  const seen = new Set<string>();
  const assignments = value.assignments.map((entry): PtaFixtureRecord => {
    if (!isRecord(entry) || Object.keys(entry).some((key) => ![
      "sourceId", "title", "courseName", "dueAt", "submissionStatus", "rawSubmissionStatus", "rawScore"
    ].includes(key))) throw new Error("INVALID_PTA_ASSIGNMENT");
    for (const key of ["sourceId", "title", "courseName"] as const) {
      if (typeof entry[key] !== "string" || entry[key].trim() === "" || entry[key].length > 512) throw new Error(`INVALID_PTA_${key.toUpperCase()}`);
    }
    if (seen.has(entry.sourceId as string)) throw new Error("DUPLICATE_PTA_SOURCE_ID");
    seen.add(entry.sourceId as string);
    if (!(entry.dueAt === null || typeof entry.dueAt === "string" && Number.isFinite(Date.parse(entry.dueAt)))) {
      throw new Error("INVALID_PTA_DUE_AT");
    }
    if (!isPtaSubmissionStatus(entry.submissionStatus)) throw new Error("INVALID_PTA_SUBMISSION_STATUS");
    if (!(entry.rawSubmissionStatus === null || typeof entry.rawSubmissionStatus === "string" && entry.rawSubmissionStatus.length <= 512)) throw new Error("INVALID_PTA_RAW_STATUS");
    if (!(entry.rawScore === null || typeof entry.rawScore === "string" && entry.rawScore.length <= 128)) throw new Error("INVALID_PTA_RAW_SCORE");
    return {
      sourceId: entry.sourceId as string,
      title: entry.title as string,
      courseName: entry.courseName as string,
      dueAt: entry.dueAt,
      submissionStatus: entry.submissionStatus,
      rawSubmissionStatus: entry.rawSubmissionStatus,
      rawScore: entry.rawScore
    };
  });
  return {
    outcome: value.outcome,
    attemptedAt: value.attemptedAt,
    observedAt: value.observedAt,
    assignments,
    ...(typeof value.failureCode === "string" ? { failureCode: value.failureCode } : {})
  };
}

export function applyPtaObservation(
  state: PtaSnapshotState,
  inputValue: unknown,
  accountId = state.hub.accountId,
  scope = "synthetic-fixture"
): { state: PtaSnapshotState; changes: HubChange[] } {
  const observation = parsePtaObservation(inputValue);
  const successful = observation.outcome === "success";
  const assignments: LearningAssignmentRecord[] = successful
    ? observation.assignments.map((record) => ({
      sourceId: record.sourceId,
      title: record.title,
      courseName: record.courseName,
      dueAt: record.dueAt,
      submissionStatus: record.submissionStatus,
      submissionRawStatus: record.rawSubmissionStatus ?? undefined,
      observedAt: observation.observedAt,
      submissionObservedAt: observation.observedAt
    }))
    : [];
  const applied = applyHubSync(state.hub, {
    accountId,
    connector: "pta",
    scope,
    coverage: successful ? "complete" : "unknown",
    successful,
    attemptedAt: observation.attemptedAt,
    observedAt: observation.observedAt,
    sourceStatus: (successful ? "ok" : "failed") as HubSourceStatus,
    removalSemantics: false,
    gapDetected: !successful,
    warnings: successful ? [] : [observation.failureCode ?? "SOURCE_READ_FAILED"],
    assignments
  });
  const rawScores = successful
    ? observation.assignments.map(({ sourceId, rawScore }) => ({ sourceId, rawScore, interpretation: "unknown" as const }))
    : state.rawScores;
  return { state: { hub: applied.state, rawScores }, changes: applied.changes };
}

export function runSiteFixture(value: unknown) {
  if (!isRecord(value) || Object.keys(value).some((key) => !["version", "zdbk", "pta"].includes(key)) ||
    value.version !== 1 || !Array.isArray(value.zdbk) || value.zdbk.length > MAX_FIXTURE_OBSERVATIONS ||
    !Array.isArray(value.pta) || value.pta.length > MAX_FIXTURE_OBSERVATIONS) {
    throw new Error("INVALID_SITE_FIXTURE");
  }
  let zdbk = createZdbkSnapshotState();
  const zdbkChanges: ZdbkSnapshotChange[] = [];
  for (const observation of value.zdbk) {
    const applied = applyZdbkObservation(zdbk, observation);
    zdbk = applied.state;
    zdbkChanges.push(...applied.changes);
  }
  let pta = createPtaSnapshotState("campus-site-fixture");
  const ptaChanges: HubChange[] = [];
  for (const observation of value.pta) {
    const applied = applyPtaObservation(pta, observation);
    pta = applied.state;
    ptaChanges.push(...applied.changes);
  }
  return {
    source: "synthetic_fixture" as const,
    liveValidation: false as const,
    zdbk: { state: zdbk, changes: zdbkChanges },
    pta: { state: pta.hub, changes: ptaChanges, rawScores: pta.rawScores }
  };
}

function assertTimestamp(value: unknown, name: string): asserts value is string {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`INVALID_${name.toUpperCase()}`);
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isApplicationStage = (value: unknown): value is ZdbkApplicationStage =>
  value === "unknown" || value === "draft" || value === "submitted" || value === "processing" || value === "approved" || value === "rejected";
const isPtaSubmissionStatus = (value: unknown): value is PtaFixtureRecord["submissionStatus"] =>
  value === "submitted" || value === "pending" || value === "unknown";
