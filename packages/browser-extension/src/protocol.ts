export const EXTENSION_SCHEMA_VERSION = 1 as const;
export const MAX_CAPTURE_BYTES = 256 * 1024;

export type SupportedSource = "zdbk" | "pta";

export interface SiteAuthorization {
  readonly source: SupportedSource;
  readonly origin: string;
  readonly grantedAt: string;
}

export interface PageCaptureRequest {
  readonly schemaVersion: typeof EXTENSION_SCHEMA_VERSION;
  readonly type: "page.capture";
  readonly source: SupportedSource;
  readonly observedAt: string;
  readonly page: {
    readonly origin: string;
    readonly pathname: string;
    readonly title?: string;
  };
  readonly records: readonly SelectionRecord[];
  readonly siteSnapshot?: SiteSnapshot;
  /** Missing action is the existing, non-persistent preview contract. */
  readonly action?: "preview" | "stage";
}

export type SiteSnapshot =
  | {
      readonly kind: "zdbk.applications.v1";
      readonly attemptedAt: string;
      readonly observedAt: string;
      readonly applications: readonly {
        readonly applicationId: string;
        readonly title: string;
        readonly rawStatus: string | null;
        readonly status: "unknown" | "draft" | "submitted" | "processing" | "approved" | "rejected";
      }[];
    }
  | {
      readonly kind: "pta.assignments.v1";
      readonly attemptedAt: string;
      readonly observedAt: string;
      readonly assignments: readonly {
        readonly sourceId: string;
        readonly title: string;
        readonly courseName: string;
        readonly dueAt: string | null;
        readonly submissionStatus: "submitted" | "pending" | "unknown";
        readonly rawSubmissionStatus: string | null;
        readonly rawScore: string | null;
      }[];
    };

export interface SelectionRecord {
  readonly kind: "selection";
  readonly text: string;
}

export type BridgeRequest = PageCaptureRequest;

export function parseHttpsOrigin(value: unknown): string {
  if (typeof value !== "string" || value.length > 512) {
    throw new Error("INVALID_ORIGIN");
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("INVALID_ORIGIN");
  }
  if (
    url.protocol !== "https:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.pathname !== "/" ||
    url.search !== "" ||
    url.hash !== "" ||
    url.port !== ""
  ) {
    throw new Error("INVALID_ORIGIN");
  }
  return url.origin;
}

export function validateCapture(value: unknown): PageCaptureRequest {
  if (!isRecord(value)) throw new Error("INVALID_MESSAGE");
  if (Object.keys(value).some((key) => !["schemaVersion", "type", "source", "observedAt", "page", "records", "siteSnapshot", "action"].includes(key))) {
    throw new Error("INVALID_MESSAGE");
  }
  if (value.schemaVersion !== EXTENSION_SCHEMA_VERSION || value.type !== "page.capture") {
    throw new Error("UNSUPPORTED_MESSAGE");
  }
  if (value.source !== "zdbk" && value.source !== "pta") {
    throw new Error("UNSUPPORTED_SOURCE");
  }
  if (value.action !== undefined && value.action !== "preview" && value.action !== "stage") {
    throw new Error("UNSUPPORTED_ACTION");
  }
  if (typeof value.observedAt !== "string" || !Number.isFinite(Date.parse(value.observedAt))) {
    throw new Error("INVALID_OBSERVED_AT");
  }
  if (!isRecord(value.page) || !Array.isArray(value.records)) throw new Error("INVALID_CAPTURE");
  if (Object.keys(value.page).some((key) => !["origin", "pathname", "title"].includes(key))) {
    throw new Error("INVALID_PAGE");
  }
  const origin = parseHttpsOrigin(value.page.origin);
  if (
    typeof value.page.pathname !== "string" ||
    !value.page.pathname.startsWith("/") ||
    value.page.pathname.length > 2048 ||
    (value.page.title !== undefined && (typeof value.page.title !== "string" || value.page.title.length > 256))
  ) {
    throw new Error("INVALID_PAGE");
  }
  if (value.records.length !== 1) throw new Error("INVALID_RECORD");
  const records = value.records.map((record): SelectionRecord => {
    if (
      !isRecord(record) ||
      Object.keys(record).some((key) => key !== "kind" && key !== "text") ||
      record.kind !== "selection" || typeof record.text !== "string" ||
      record.text.length === 0 || record.text.length > 8192
    ) {
      throw new Error("INVALID_RECORD");
    }
    return { kind: "selection", text: record.text };
  });
  const siteSnapshot = value.siteSnapshot === undefined ? undefined : validateSiteSnapshot(value.siteSnapshot, value.source);
  if (siteSnapshot) {
    const expectedSummary = siteSnapshot.kind === "zdbk.applications.v1"
      ? `zdbk 当前页申请状态（zdbk.applications.v1）：${siteSnapshot.applications.length} 条；仅含页面可见字段。`
      : `PTA 当前页作业元数据（pta.assignments.v1）：${siteSnapshot.assignments.length} 条；不含答案或代码。`;
    if (records[0]?.text !== expectedSummary) throw new Error("INVALID_SITE_SUMMARY");
  }
  const capture: PageCaptureRequest = {
    schemaVersion: EXTENSION_SCHEMA_VERSION,
    type: "page.capture",
    source: value.source,
    observedAt: value.observedAt,
    page: {
      origin,
      pathname: value.page.pathname,
      ...(typeof value.page.title === "string" ? { title: value.page.title } : {})
    },
    records,
    ...(siteSnapshot ? { siteSnapshot } : {}),
    ...(value.action !== undefined ? { action: value.action } : {})
  };
  const byteLength = new TextEncoder().encode(JSON.stringify(capture)).byteLength;
  if (byteLength > MAX_CAPTURE_BYTES) throw new Error("MESSAGE_TOO_LARGE");
  return capture;
}

function validateSiteSnapshot(value: unknown, source: unknown): SiteSnapshot {
  if (!isRecord(value) || typeof value.kind !== "string") throw new Error("INVALID_SITE_SNAPSHOT");
  if (value.kind === "zdbk.applications.v1" && source === "zdbk") {
    if (Object.keys(value).some((key) => !["kind", "attemptedAt", "observedAt", "applications"].includes(key)) ||
      !isTimestamp(value.attemptedAt) || !isTimestamp(value.observedAt) || value.observedAt !== value.attemptedAt ||
      !Array.isArray(value.applications) || value.applications.length === 0 || value.applications.length > 100) throw new Error("INVALID_SITE_SNAPSHOT");
    const ids = new Set<string>();
    const applications: Extract<SiteSnapshot, { kind: "zdbk.applications.v1" }>["applications"][number][] = value.applications.map((raw) => {
      if (!isRecord(raw) || Object.keys(raw).some((key) => !["applicationId", "title", "rawStatus", "status"].includes(key)) ||
        !boundedText(raw.applicationId, 128) || !boundedText(raw.title, 512) ||
        !(raw.rawStatus === null || boundedText(raw.rawStatus, 512)) ||
        !(raw.status === "unknown" || raw.status === "draft" || raw.status === "submitted" || raw.status === "processing" || raw.status === "approved" || raw.status === "rejected")) {
        throw new Error("INVALID_SITE_SNAPSHOT");
      }
      if (ids.has(raw.applicationId)) throw new Error("DUPLICATE_SITE_RECORD");
      ids.add(raw.applicationId);
      return { applicationId: raw.applicationId, title: raw.title, rawStatus: raw.rawStatus, status: raw.status as Extract<SiteSnapshot, { kind: "zdbk.applications.v1" }>["applications"][number]["status"] };
    });
    return { kind: value.kind, attemptedAt: value.attemptedAt, observedAt: value.observedAt, applications };
  }
  if (value.kind === "pta.assignments.v1" && source === "pta") {
    if (Object.keys(value).some((key) => !["kind", "attemptedAt", "observedAt", "assignments"].includes(key)) ||
      !isTimestamp(value.attemptedAt) || !isTimestamp(value.observedAt) || value.observedAt !== value.attemptedAt ||
      !Array.isArray(value.assignments) || value.assignments.length === 0 || value.assignments.length > 100) throw new Error("INVALID_SITE_SNAPSHOT");
    const ids = new Set<string>();
    const assignments: Extract<SiteSnapshot, { kind: "pta.assignments.v1" }>["assignments"][number][] = value.assignments.map((raw) => {
      if (!isRecord(raw) || Object.keys(raw).some((key) => !["sourceId", "title", "courseName", "dueAt", "submissionStatus", "rawSubmissionStatus", "rawScore"].includes(key)) ||
        !boundedText(raw.sourceId, 128) || !boundedText(raw.title, 512) || !boundedText(raw.courseName, 512) ||
        !(raw.dueAt === null || typeof raw.dueAt === "string" && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(raw.dueAt) && Number.isFinite(Date.parse(raw.dueAt))) ||
        !(raw.submissionStatus === "submitted" || raw.submissionStatus === "pending" || raw.submissionStatus === "unknown") ||
        !(raw.rawSubmissionStatus === null || boundedText(raw.rawSubmissionStatus, 512)) ||
        !(raw.rawScore === null || boundedText(raw.rawScore, 128))) throw new Error("INVALID_SITE_SNAPSHOT");
      if (ids.has(raw.sourceId)) throw new Error("DUPLICATE_SITE_RECORD");
      ids.add(raw.sourceId);
      return {
        sourceId: raw.sourceId, title: raw.title, courseName: raw.courseName, dueAt: raw.dueAt,
        submissionStatus: raw.submissionStatus as Extract<SiteSnapshot, { kind: "pta.assignments.v1" }>["assignments"][number]["submissionStatus"],
        rawSubmissionStatus: raw.rawSubmissionStatus, rawScore: raw.rawScore
      };
    });
    return { kind: value.kind, attemptedAt: value.attemptedAt, observedAt: value.observedAt, assignments };
  }
  throw new Error("SITE_SOURCE_MISMATCH");
}

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= maximum;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
