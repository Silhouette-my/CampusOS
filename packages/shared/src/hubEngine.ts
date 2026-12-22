import type { AcademicTermMetadata, LearningAssignmentRecord } from "./pluginCapabilities";
import { copyAcademicTermMetadata } from "./academicSemester";
import type { CampusHubStateV1, HubChange, HubItem, HubJournalEntry, HubProjection, HubSourceCoverage, HubSourceSubmissionEvidence, HubSubmissionStatus, HubSyncInput, HubUserSubmissionClaim, HubWorkState } from "./hub";

const tupleId = (connector: string, scope: string, sourceId: string): string =>
  `hub:${encodeURIComponent(JSON.stringify([connector, scope, sourceId]))}`;
const assertTimestamp = (value: unknown, field: string): void => {
  if (typeof value !== "string" || !Number.isFinite(Date.parse(value))) throw new Error(`${field} must be a valid timestamp`);
};
const assertString = (value: string, field: string): void => {
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${field} must be a non-empty string`);
};
const validateTermMetadata = (metadata: AcademicTermMetadata): void => {
  if (metadata.courseId !== undefined) assertString(metadata.courseId, "assignment.courseId");
  for (const key of ["academicYearId", "semesterId", "semesterName"] as const) {
    const value = metadata[key];
    if (value !== undefined && value !== null) assertString(value, `assignment.${key}`);
  }
};
const isStatus = (value: unknown): value is HubSubmissionStatus =>
  value === "unknown" || value === "not_submitted" || value === "submitted" || value === "returned" || value === "accepted";
const assertHttpsUrl = (value: string, field: string): void => {
  try { if (new URL(value).protocol === "https:") return; } catch { /* rejected below */ }
  throw new Error(`${field} must be an HTTPS URL`);
};
const statusOf = (raw: string | undefined): HubSubmissionStatus => {
  if (raw === "submitted" || raw === "accepted" || raw === "returned") return raw;
  if (raw === "pending") return "not_submitted";
  return "unknown";
};
const plainText = (value: string | null | undefined): string | null | undefined => {
  if (value === undefined || value === null) return value;
  return value.replace(/<[^>]*>/g, " ").replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&quot;/gi, '"').replace(/&#39;/gi, "'").replace(/\s+/g, " ").trim();
};
const makeEvidence = (status: HubSubmissionStatus, rawStatus: string | null, observedAt: string, sourceUrl?: string): HubSourceSubmissionEvidence => ({
  kind: "source_observed", status, rawStatus, observedAt, ...(sourceUrl ? { sourceUrl } : {})
});
const sameSource = (item: HubItem, input: HubSyncInput): boolean =>
  item.source.connector === input.connector && item.source.scope === input.scope;

export const createHubState = (accountId: string): CampusHubStateV1 => {
  assertString(accountId, "accountId");
  return { version: 1, accountId, revision: 0, items: [], links: [], sources: [], changeJournal: [] };
};

/** Strict boundary parser for persisted/imported JSON. */
export const parseHubState = (value: unknown): CampusHubStateV1 => {
  if (typeof value !== "object" || value === null) throw new Error("Hub state must be an object");
  const candidate = value as Partial<CampusHubStateV1>;
  if (candidate.version !== 1 || typeof candidate.accountId !== "string" || candidate.accountId.trim() === "" || typeof candidate.revision !== "number" || !Number.isSafeInteger(candidate.revision) || candidate.revision < 0 || !Array.isArray(candidate.items) || !Array.isArray(candidate.links) || !Array.isArray(candidate.sources) || !Array.isArray(candidate.changeJournal)) {
    throw new Error("Invalid Hub state v1 envelope");
  }
  const ids = new Set<string>();
  for (const item of candidate.items) {
    if (typeof item !== "object" || item === null || typeof item.id !== "string" || !item.source || !item.assignment || !item.sourceObservation) throw new Error("Invalid Hub item");
    if (ids.has(item.id)) throw new Error(`Duplicate Hub item id: ${item.id}`);
    ids.add(item.id);
    assertString(item.source.connector, "item.source.connector"); assertString(item.source.scope, "item.source.scope"); assertString(item.source.sourceId, "item.source.sourceId");
    assertString(item.assignment.title, "item.assignment.title"); assertString(item.assignment.courseName, "item.assignment.courseName");
    validateTermMetadata(item.assignment);
    if (item.assignment.activityType !== undefined && !["homework", "quiz", "classroom"].includes(item.assignment.activityType)) throw new Error("Invalid assignment activityType");
    if (item.assignment.startAt !== undefined && item.assignment.startAt !== null) assertTimestamp(item.assignment.startAt, "assignment.startAt");
    if (item.assignment.upstreamUpdatedAt !== undefined && item.assignment.upstreamUpdatedAt !== null) assertTimestamp(item.assignment.upstreamUpdatedAt, "assignment.upstreamUpdatedAt");
    if (item.assignment.description !== undefined && item.assignment.description !== null && typeof item.assignment.description !== "string") throw new Error("Invalid assignment description");
    if (item.assignment.attachments !== undefined && (!Array.isArray(item.assignment.attachments) || !item.assignment.attachments.every((attachment) => typeof attachment === "string"))) throw new Error("Invalid assignment attachments");
    if (item.id !== tupleId(item.source.connector, item.source.scope, item.source.sourceId)) throw new Error("Hub item id does not match its source identity");
    if (!["not_started", "in_progress", "done", "archived"].includes(item.workState)) throw new Error("Invalid Hub workState");
    if (item.sourceObservation.observedAt !== null) assertTimestamp(item.sourceObservation.observedAt, "sourceObservation.observedAt");
    if (!isStatus(item.sourceObservation.submissionStatus) || !(item.sourceObservation.rawStatus === null || typeof item.sourceObservation.rawStatus === "string")) throw new Error("Invalid source observation status");
    if (item.submissionEvidence) {
      if (item.submissionEvidence.kind !== "source_observed") throw new Error("Invalid source submission evidence kind");
      if (!isStatus(item.submissionEvidence.status)) throw new Error("Invalid submission evidence status");
      if (!(item.submissionEvidence.rawStatus === null || typeof item.submissionEvidence.rawStatus === "string")) throw new Error("Invalid submission evidence rawStatus");
      assertTimestamp(item.submissionEvidence.observedAt, "submissionEvidence.observedAt");
      if (item.submissionEvidence.sourceUrl) assertHttpsUrl(item.submissionEvidence.sourceUrl, "submissionEvidence.sourceUrl");
    }
    if (item.userSubmissionClaim !== undefined) {
      if (item.userSubmissionClaim.kind !== "user_claimed" || !isStatus(item.userSubmissionClaim.status) || !(item.userSubmissionClaim.rawStatus === null || typeof item.userSubmissionClaim.rawStatus === "string")) throw new Error("Invalid user submission claim");
      assertTimestamp(item.userSubmissionClaim.observedAt, "userSubmissionClaim.observedAt");
      if (item.userSubmissionClaim.sourceUrl) assertHttpsUrl(item.userSubmissionClaim.sourceUrl, "userSubmissionClaim.sourceUrl");
    }
    if (item.assignment.dueAt !== null) assertTimestamp(item.assignment.dueAt, "assignment.dueAt");
    if (item.assignment.sourceUrl) assertHttpsUrl(item.assignment.sourceUrl, "assignment.sourceUrl");
    if (item.reminderUntil !== undefined) assertTimestamp(item.reminderUntil, "reminderUntil");
    if (item.removedAt !== undefined) assertTimestamp(item.removedAt, "removedAt");
  }
  for (const link of candidate.links) {
    if (!ids.has(link.leftId) || !ids.has(link.rightId) || link.leftId === link.rightId) throw new Error("Invalid Hub link endpoints");
    assertTimestamp(link.confirmedAt, "link.confirmedAt");
  }
  for (const source of candidate.sources) {
    if (typeof source !== "object" || source === null) throw new Error("Invalid Hub source state");
    assertString(source.connector, "source.connector"); assertString(source.scope, "source.scope"); assertTimestamp(source.attemptedAt, "source.attemptedAt");
    if (source.lastSuccessAt !== null) assertTimestamp(source.lastSuccessAt, "source.lastSuccessAt");
    if (!["complete", "partial", "unknown"].includes(source.coverage) || !["ok", "cached", "failed", "unknown"].includes(source.status) || typeof source.gapDetected !== "boolean" || !Array.isArray(source.warnings) || !source.warnings.every((warning) => typeof warning === "string")) throw new Error("Invalid Hub source state");
  }
  for (const entry of candidate.changeJournal) {
    if (typeof entry !== "object" || entry === null || typeof entry.id !== "string" || entry.id === "" || !ids.has(entry.itemId) || !Number.isSafeInteger(entry.revision) || entry.revision < 1 || entry.revision > candidate.revision || typeof entry.kind !== "string" || !["added", "title_changed", "due_changed", "submission_changed", "removed"].includes(entry.kind)) throw new Error("Invalid Hub change journal entry");
    assertTimestamp(entry.observedAt, "changeJournal.observedAt");
    if (entry.acknowledgedAt !== null) assertTimestamp(entry.acknowledgedAt, "changeJournal.acknowledgedAt");
  }
  return candidate as CampusHubStateV1;
};

const validateAssignment = (assignment: LearningAssignmentRecord): void => {
  assertString(assignment.sourceId, "assignment.sourceId");
  assertString(assignment.title, "assignment.title");
  assertString(assignment.courseName, "assignment.courseName");
  validateTermMetadata(assignment);
  if (assignment.dueAt !== null) assertTimestamp(assignment.dueAt, "assignment.dueAt");
  if (assignment.startAt !== undefined && assignment.startAt !== null) assertTimestamp(assignment.startAt, "assignment.startAt");
  if (assignment.upstreamUpdatedAt !== undefined && assignment.upstreamUpdatedAt !== null) assertTimestamp(assignment.upstreamUpdatedAt, "assignment.upstreamUpdatedAt");
  if (assignment.description !== undefined && assignment.description !== null && typeof assignment.description !== "string") throw new Error("assignment.description must be text");
  if (assignment.attachments !== undefined && !assignment.attachments.every((attachment) => typeof attachment === "string")) throw new Error("assignment.attachments must be strings");
};

export const applyHubSync = (state: CampusHubStateV1, input: HubSyncInput): { state: CampusHubStateV1; changes: HubChange[] } => {
  if (input.accountId !== state.accountId) throw new Error("Hub account mismatch");
  assertString(input.connector, "connector"); assertString(input.scope, "scope"); assertTimestamp(input.attemptedAt, "attemptedAt"); assertTimestamp(input.observedAt, "observedAt");
  if (input.successful && input.sourceStatus === "failed") throw new Error("A successful sync cannot have failed status");
  if (!Array.isArray(input.assignments)) throw new Error("assignments must be an array");
  if (input.warnings && !input.warnings.every((warning) => typeof warning === "string")) throw new Error("warnings must contain strings");
  input.assignments.forEach(validateAssignment);
  const changes: HubChange[] = [];
  const items = state.items.map((item) => ({ ...item, source: { ...item.source }, assignment: { ...item.assignment }, sourceObservation: { ...item.sourceObservation }, submissionEvidence: item.submissionEvidence ? { ...item.submissionEvidence } : null }));
  const existingById = new Map(items.map((item) => [item.id, item]));
  const seen = new Set<string>();
  if (input.successful) for (const assignment of input.assignments) {
    const id = tupleId(input.connector, input.scope, assignment.sourceId);
    if (seen.has(id)) throw new Error(`Duplicate source assignment id: ${assignment.sourceId}`);
    seen.add(id);
    const old = existingById.get(id);
    const url = assignment.sourceUrl ?? input.sourceUrls?.[assignment.sourceId];
    if (url) assertHttpsUrl(url, "assignment.sourceUrl");
    const raw = assignment.submissionRawStatus ?? assignment.submissionStatus ?? null;
    const hasStatus = assignment.submissionStatus !== undefined || assignment.submissionRawStatus !== undefined;
    const observedStatus = statusOf(assignment.submissionStatus ?? assignment.submissionRawStatus);
    const itemObservedAt = assignment.observedAt ?? null;
    const submissionObservedAt = assignment.submissionObservedAt ?? assignment.assessmentObservedAt ?? null;
    if (itemObservedAt) assertTimestamp(itemObservedAt, "assignment.observedAt");
    if (submissionObservedAt) assertTimestamp(submissionObservedAt, "assignment.submissionObservedAt");
    if (!old) {
      const item: HubItem = {
        id, source: { connector: input.connector, scope: input.scope, sourceId: assignment.sourceId },
        assignment: { title: assignment.title, courseName: assignment.courseName, dueAt: assignment.dueAt, ...copyAcademicTermMetadata(assignment), ...(assignment.activityType ? { activityType: assignment.activityType } : {}), ...(assignment.startAt !== undefined ? { startAt: assignment.startAt } : {}), ...(assignment.upstreamUpdatedAt !== undefined ? { upstreamUpdatedAt: assignment.upstreamUpdatedAt } : {}), ...(url ? { sourceUrl: url } : {}), ...(assignment.description !== undefined ? { description: plainText(assignment.description) } : {}), ...(assignment.attachments !== undefined ? { attachments: [...assignment.attachments] } : {}) },
        workState: "not_started", submissionEvidence: hasStatus && submissionObservedAt ? makeEvidence(observedStatus, raw, submissionObservedAt, url) : null,
        sourceObservation: { observedAt: itemObservedAt ?? (hasStatus ? submissionObservedAt : null), rawStatus: hasStatus ? raw : null, submissionStatus: hasStatus ? observedStatus : "unknown" }
      };
      items.push(item); changes.push({ itemId: id, kind: "added", after: assignment.title }); continue;
    }
    if (input.fromCache && (!itemObservedAt || (old.sourceObservation.observedAt !== null && Date.parse(itemObservedAt) < Date.parse(old.sourceObservation.observedAt)))) continue;
    if (old.assignment.title !== assignment.title) changes.push({ itemId: id, kind: "title_changed", before: old.assignment.title, after: assignment.title });
    if (old.assignment.dueAt !== assignment.dueAt) changes.push({ itemId: id, kind: "due_changed", before: old.assignment.dueAt, after: assignment.dueAt });
    const changedSubmission = hasStatus && (old.sourceObservation.submissionStatus !== observedStatus || old.sourceObservation.rawStatus !== raw);
    if (changedSubmission) changes.push({ itemId: id, kind: "submission_changed", before: old.sourceObservation.rawStatus, after: raw });
    old.assignment = { title: assignment.title, courseName: assignment.courseName, dueAt: assignment.dueAt,
      ...copyAcademicTermMetadata(old.assignment), ...copyAcademicTermMetadata(assignment),
      ...(assignment.activityType !== undefined ? { activityType: assignment.activityType } : old.assignment.activityType !== undefined ? { activityType: old.assignment.activityType } : {}),
      ...(assignment.startAt !== undefined ? { startAt: assignment.startAt } : old.assignment.startAt !== undefined ? { startAt: old.assignment.startAt } : {}),
      ...(assignment.upstreamUpdatedAt !== undefined ? { upstreamUpdatedAt: assignment.upstreamUpdatedAt } : old.assignment.upstreamUpdatedAt !== undefined ? { upstreamUpdatedAt: old.assignment.upstreamUpdatedAt } : {}),
      ...(url ?? old.assignment.sourceUrl ? { sourceUrl: url ?? old.assignment.sourceUrl } : {}),
      ...(assignment.description !== undefined ? { description: plainText(assignment.description) } : old.assignment.description !== undefined ? { description: old.assignment.description } : {}),
      ...(assignment.attachments !== undefined ? { attachments: [...assignment.attachments] } : old.assignment.attachments !== undefined ? { attachments: [...old.assignment.attachments] } : {}) };
    old.sourceObservation = { observedAt: itemObservedAt ?? (hasStatus ? submissionObservedAt : null), rawStatus: hasStatus ? raw : null, submissionStatus: hasStatus ? observedStatus : "unknown" };
    delete old.removedAt;
    if (hasStatus && submissionObservedAt) {
      old.submissionEvidence = makeEvidence(observedStatus, raw, submissionObservedAt, url ?? old.assignment.sourceUrl);
    }
  }
  if (input.successful && !input.fromCache && input.coverage === "complete" && input.removalSemantics === true && input.gapDetected !== true) {
    for (const item of items) if (sameSource(item, input) && !seen.has(item.id) && !item.removedAt) {
      item.removedAt = input.observedAt; changes.push({ itemId: item.id, kind: "removed", before: item.assignment.title, after: null });
    }
  }
  const sourceIndex = state.sources.findIndex((source) => source.connector === input.connector && source.scope === input.scope);
  const previousSource = sourceIndex < 0 ? undefined : state.sources[sourceIndex];
  const lastSuccessAt = !input.successful || input.fromCache
    ? previousSource?.lastSuccessAt ?? null
    : previousSource?.lastSuccessAt && Date.parse(previousSource.lastSuccessAt) > Date.parse(input.observedAt)
      ? previousSource.lastSuccessAt
      : input.observedAt;
  const source = {
    connector: input.connector, scope: input.scope, attemptedAt: input.attemptedAt,
    lastSuccessAt,
    coverage: input.coverage, gapDetected: input.gapDetected ?? input.coverage !== "complete",
    status: input.successful ? input.fromCache ? "cached" as const : input.sourceStatus : input.sourceStatus === "cached" ? "cached" as const : "failed" as const,
    warnings: [...(input.warnings ?? [])]
  };
  const sources = [...state.sources];
  if (sourceIndex < 0) sources.push(source); else sources[sourceIndex] = source;
  const revision = state.revision + (changes.length > 0 ? 1 : 0);
  const journalEntries: HubJournalEntry[] = changes.map((change, index) => ({ ...change, id: `hub-change:${revision}:${index}:${encodeURIComponent(change.itemId)}`, revision, observedAt: input.fromCache ? input.attemptedAt : input.observedAt, acknowledgedAt: null }));
  return { state: { ...state, revision, items, links: state.links.map((link) => ({ ...link })), sources, changeJournal: [...state.changeJournal, ...journalEntries] }, changes };
};

export const acknowledgeHubChanges = (state: CampusHubStateV1, changeIds: readonly string[], acknowledgedAt: string): CampusHubStateV1 => {
  if (!Array.isArray(changeIds) || !changeIds.every((id) => typeof id === "string")) throw new Error("changeIds must be strings");
  assertTimestamp(acknowledgedAt, "acknowledgedAt");
  const selected = new Set(changeIds);
  return { ...state, changeJournal: state.changeJournal.map((entry) => selected.has(entry.id) && entry.acknowledgedAt === null ? { ...entry, acknowledgedAt } : entry) };
};

export const setHubWorkState = (state: CampusHubStateV1, itemId: string, workState: HubWorkState): CampusHubStateV1 => {
  if (!["not_started", "in_progress", "done", "archived"].includes(workState)) throw new Error("Invalid workState");
  const item = state.items.find((candidate) => candidate.id === itemId);
  if (!item) throw new Error(`Unknown Hub item: ${itemId}`);
  return { ...state, items: state.items.map((candidate) => candidate.id === itemId ? { ...candidate, workState } : candidate) };
};

export const postponeHubItem = (state: CampusHubStateV1, itemId: string, until: string): CampusHubStateV1 => {
  assertTimestamp(until, "until");
  if (!state.items.some((item) => item.id === itemId)) throw new Error(`Unknown Hub item: ${itemId}`);
  return { ...state, items: state.items.map((item) => item.id === itemId ? { ...item, reminderUntil: until } : item) };
};

export const recordUserSubmissionClaim = (state: CampusHubStateV1, itemId: string, status: Extract<HubSubmissionStatus, "submitted" | "not_submitted">, observedAt: string): CampusHubStateV1 => {
  assertTimestamp(observedAt, "observedAt");
  if (!state.items.some((item) => item.id === itemId)) throw new Error(`Unknown Hub item: ${itemId}`);
  const claim: HubUserSubmissionClaim = { kind: "user_claimed", status, rawStatus: null, observedAt };
  return { ...state, items: state.items.map((item) => item.id === itemId ? { ...item, userSubmissionClaim: claim } : item) };
};

export const linkHubItems = (state: CampusHubStateV1, leftId: string, rightId: string, confirmedAt: string): CampusHubStateV1 => {
  assertTimestamp(confirmedAt, "confirmedAt");
  if (leftId === rightId || !state.items.some((item) => item.id === leftId) || !state.items.some((item) => item.id === rightId)) throw new Error("Cannot link unknown or identical Hub items");
  if (state.links.some((link) => (link.leftId === leftId && link.rightId === rightId) || (link.leftId === rightId && link.rightId === leftId))) return state;
  const [a, b] = [leftId, rightId].sort();
  return { ...state, links: [...state.links, { leftId: a!, rightId: b!, confirmedAt }] };
};

export const unlinkHubItems = (state: CampusHubStateV1, leftId: string, rightId: string): CampusHubStateV1 => ({
  ...state, links: state.links.filter((link) => !((link.leftId === leftId && link.rightId === rightId) || (link.leftId === rightId && link.rightId === leftId)))
});

export const projectHub = (state: CampusHubStateV1, coverage: HubSourceCoverage, now: string): HubProjection => {
  assertTimestamp(now, "now");
  const active = state.items.filter((item) => !item.removedAt);
  const parent = new Map<string, string>(active.map((item): [string, string] => [item.id, item.id]));
  const find = (id: string): string => {
    const next = parent.get(id);
    if (!next) return id;
    if (next === id) return id;
    const root = find(next);
    parent.set(id, root);
    return root;
  };
  for (const link of state.links) {
    if (!parent.has(link.leftId) || !parent.has(link.rightId)) continue;
    const left = find(link.leftId); const right = find(link.rightId);
    if (left !== right) {
      const root = left < right ? left : right;
      parent.set(left, root);
      parent.set(right, root);
    }
  }
  const groups = new Map<string, typeof active>();
  for (const item of active) {
    const root = find(item.id);
    const group = groups.get(root) ?? [];
    group.push(item); groups.set(root, group);
  }
  const unified = [...groups.values()].map((group) => {
    const ordered = [...group].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const primary = ordered[0]!;
    const reliableStatus = (item: HubItem): HubSubmissionStatus | null => item.submissionEvidence?.kind === "source_observed" && item.submissionEvidence.observedAt === item.sourceObservation.observedAt && item.sourceObservation.submissionStatus === item.submissionEvidence.status ? item.submissionEvidence.status : null;
    const activeMembers = ordered.filter((item) => item.workState !== "archived");
    const statuses = activeMembers.map(reliableStatus);
    const allSubmitted = activeMembers.length > 0 && statuses.every((status) => status === "submitted" || status === "accepted");
    const hasSubmitted = statuses.some((status) => status === "submitted" || status === "accepted");
    const hasNotSubmitted = statuses.some((status) => status === "not_submitted" || status === "returned");
    const dueDates = activeMembers.map((item) => item.assignment.dueAt).filter((dueAt): dueAt is string => Boolean(dueAt) && Number.isFinite(Date.parse(dueAt!))).sort((left, right) => Date.parse(left) - Date.parse(right));
    const linkedItems = ordered.map((item) => ({ ...item, assignment: { ...item.assignment }, source: { ...item.source }, sourceObservation: { ...item.sourceObservation }, submissionEvidence: item.submissionEvidence ? { ...item.submissionEvidence } : null }));
    const activeNeedsReminder = activeMembers.some((item) => !item.reminderUntil || Date.parse(item.reminderUntil) <= Date.parse(now));
    return { ...primary, assignment: { ...primary.assignment, dueAt: dueDates[0] ?? null }, shouldRemind: !allSubmitted && activeNeedsReminder, linkedItemIds: ordered.map((item) => item.id), linkedItems, submissionConflict: hasSubmitted && hasNotSubmitted, label: `${primary.assignment.courseName}: ${primary.assignment.title}` };
  });
  const warnings = coverage === "complete" ? [] : [coverage === "partial" ? "Source coverage is partial; missing assignments are retained." : "Source coverage is unknown; absence is not evidence of removal."];
  const sourceWarnings = state.sources.flatMap((source) => [
    ...source.warnings,
    ...(source.status === "failed" ? [`${source.connector}/${source.scope} sync failed.`] : []),
    ...(source.status === "cached" ? [`${source.connector}/${source.scope} data is cached; source freshness is unchanged.`] : []),
    ...(source.gapDetected ? [`${source.connector}/${source.scope} has a coverage gap.`] : [])
  ]);
  return { accountId: state.accountId, items: unified, sources: state.sources.map((source) => ({ ...source, warnings: [...source.warnings] })), coverage, warnings: [...warnings, ...sourceWarnings], pendingChanges: state.changeJournal.filter((entry) => entry.acknowledgedAt === null).map((entry) => ({ ...entry })) };
};
