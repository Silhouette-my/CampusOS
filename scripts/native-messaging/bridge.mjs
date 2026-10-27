import { MAX_MESSAGE_BYTES } from "./framing.mjs";
import { parseSiteSnapshot } from "./site-snapshot.mjs";

const sources = new Set(["zdbk", "pta"]);

/** Host contract adapter. Inject the live CampusOS host capability; this module never opens a DB. */
export function createBridgeHandler({ acceptCapture, acceptStage, isOriginAuthorized }) {
  if (typeof acceptCapture !== "function" || typeof acceptStage !== "function" || typeof isOriginAuthorized !== "function") {
    throw new TypeError("HOST_ADAPTER_REQUIRED");
  }
  return async (message) => {
    const capture = validateCaptureEnvelope(message);
    if (!(await isOriginAuthorized(capture.source, capture.page.origin))) {
      return { schemaVersion: 1, ok: false, code: "PERMISSION_REQUIRED" };
    }
    const action = capture.action ?? "preview";
    const result = action === "stage" ? await acceptStage(capture) : await acceptCapture(capture);
    if (action === "stage" && !isStageMetadata(result)) {
      throw new Error("INVALID_STAGE_RESPONSE");
    }
    const response = action === "stage"
      ? { schemaVersion: 1, ok: true, staged: result }
      : { schemaVersion: 1, ok: true, preview: result };
    if (Buffer.byteLength(JSON.stringify(response), "utf8") > MAX_MESSAGE_BYTES) {
      return { schemaVersion: 1, ok: false, code: "RESPONSE_TOO_LARGE" };
    }
    return response;
  };
}

export function validateCaptureEnvelope(message) {
  if (
    !isRecord(message) || message.schemaVersion !== 1 || message.type !== "page.capture" ||
    Object.keys(message).some((key) => !["schemaVersion", "type", "source", "observedAt", "page", "records", "action", "siteSnapshot"].includes(key)) ||
    !sources.has(message.source) || typeof message.observedAt !== "string" ||
    (message.action !== undefined && message.action !== "preview" && message.action !== "stage") ||
    !Number.isFinite(Date.parse(message.observedAt)) || !isRecord(message.page) ||
    !Array.isArray(message.records)
  ) {
    throw new Error("INVALID_MESSAGE");
  }
  const url = new URL(message.page.origin);
  if (
    Object.keys(message.page).some((key) => !["origin", "pathname", "title"].includes(key)) ||
    url.protocol !== "https:" || url.origin !== message.page.origin || url.username || url.password ||
    url.port || url.pathname !== "/" || url.search || url.hash ||
    typeof message.page.pathname !== "string" || !message.page.pathname.startsWith("/") ||
    message.page.pathname.length > 2048 ||
    (message.page.title !== undefined && (typeof message.page.title !== "string" || message.page.title.length > 256))
  ) {
    throw new Error("INVALID_PAGE");
  }
  if (Buffer.byteLength(JSON.stringify(message), "utf8") > MAX_MESSAGE_BYTES) {
    throw new Error("MESSAGE_TOO_LARGE");
  }
  if (message.records.length !== 1 || message.records.some((record) => (
    !isRecord(record) || Object.keys(record).some((key) => key !== "kind" && key !== "text") ||
    record.kind !== "selection" || typeof record.text !== "string" ||
    record.text.length === 0 || record.text.length > 8192
  ))) {
    throw new Error("INVALID_RECORD");
  }
  if (message.siteSnapshot !== undefined) {
    const snapshot = parseSiteSnapshot(message.siteSnapshot, message.source, message.observedAt);
    const summary = snapshot.kind === "zdbk.applications.v1"
      ? `zdbk 当前页申请状态（zdbk.applications.v1）：${snapshot.applications.length} 条；仅含页面可见字段。`
      : `PTA 当前页作业元数据（pta.assignments.v1）：${snapshot.assignments.length} 条；不含答案或代码。`;
    if (message.records[0].text !== summary) throw new Error("INVALID_RECORD");
  }
  return message;
}

function isStageMetadata(value) {
  return isRecord(value) && value.staged === true && typeof value.id === "string" && value.id.length > 0 &&
    Number.isFinite(Date.parse(value.expiresAt)) && Object.keys(value).every((key) => ["staged", "id", "expiresAt"].includes(key));
}

function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
