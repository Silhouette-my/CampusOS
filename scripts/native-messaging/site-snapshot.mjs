const record = value => typeof value === "object" && value !== null && !Array.isArray(value);
const fields = (value, allowed) => record(value) && Object.keys(value).every(key => allowed.includes(key));
const text = (value, max) => typeof value === "string" && value.trim().length > 0 && value.length <= max;
const nullableText = (value, max) => value === null || typeof value === "string" && value.length <= max;
const normalized = value => (value ?? "").toLocaleLowerCase().replace(/[\s:：*_\-]/g, "");
const applicationStatus = raw => {
  const status = normalized(raw);
  if (status === "草稿") return "draft";
  if (["已提交", "申请已提交", "提交成功"].includes(status)) return "submitted";
  if (["审核中", "审批中", "待审核", "处理中", "办理中"].includes(status)) return "processing";
  if (["审批通过", "审核通过"].includes(status)) return "approved";
  if (["已驳回", "审批驳回", "审核驳回", "审批不通过", "审核不通过", "不予通过"].includes(status)) return "rejected";
  return "unknown";
};
const submissionStatus = raw => ["已提交", "提交成功"].includes(normalized(raw)) ? "submitted" : ["未提交", "待提交"].includes(normalized(raw)) ? "pending" : "unknown";
const timestamp = value => {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const date = new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value.slice(0, 10);
};

/** Validation at the Native Messaging and desktop trust boundaries, without reading any source. */
export function parseSiteSnapshot(value, source, observedAt) {
  const zdbk = source === "zdbk";
  const collection = zdbk ? "applications" : "assignments";
  if (!["zdbk", "pta"].includes(source) || !fields(value, ["kind", "attemptedAt", "observedAt", collection]) ||
    value.kind !== (zdbk ? "zdbk.applications.v1" : "pta.assignments.v1") ||
    !timestamp(value.attemptedAt) || !timestamp(value.observedAt) || Date.parse(value.attemptedAt) > Date.parse(value.observedAt) || value.observedAt !== observedAt ||
    !Array.isArray(value[collection]) || value[collection].length < 1 || value[collection].length > 100) throw new Error("INVALID_SITE_SNAPSHOT");
  const seen = new Set();
  for (const row of value[collection]) {
    const valid = zdbk
      ? fields(row, ["applicationId", "title", "rawStatus", "status"]) && text(row.applicationId, 128) && text(row.title, 512) && nullableText(row.rawStatus, 512) && ["unknown", "draft", "submitted", "processing", "approved", "rejected"].includes(row.status)
      : fields(row, ["sourceId", "title", "courseName", "dueAt", "submissionStatus", "rawSubmissionStatus", "rawScore"]) && text(row.sourceId, 512) && text(row.title, 512) && text(row.courseName, 512) && (row.dueAt === null || timestamp(row.dueAt)) && ["unknown", "submitted", "pending"].includes(row.submissionStatus) && nullableText(row.rawSubmissionStatus, 512) && nullableText(row.rawScore, 128);
    if (!valid) throw new Error("INVALID_SITE_SNAPSHOT");
    const id = zdbk ? row.applicationId : row.sourceId;
    if (seen.has(id)) throw new Error("INVALID_SITE_SNAPSHOT");
    if (zdbk ? row.status !== "unknown" && row.status !== applicationStatus(row.rawStatus) : row.submissionStatus !== "unknown" && row.submissionStatus !== submissionStatus(row.rawSubmissionStatus)) throw new Error("INVALID_SITE_STATUS");
    seen.add(id);
  }
  return value;
}
