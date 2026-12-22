import {
  applyHubSync, createHubState, parseHubState, projectHub, setHubWorkState,
  recordUserSubmissionClaim, linkHubItems, unlinkHubItems, postponeHubItem,
  acknowledgeHubChanges
} from "@campusos/shared";
import type { CampusHubStateV1, CapabilityRecord, HubProjection, LearningAssignmentsData } from "@campusos/shared";
import type { DatabaseService } from "./databaseService";
import type { HubAction } from "../shared/hubBridge";

export type HubStorage = Pick<DatabaseService, "loadHubJournal" | "saveHubJournal" | "transaction">;

export const loadHubState = (database: HubStorage, accountId: string): CampusHubStateV1 => {
  const stored = database.loadHubJournal(accountId);
  const state = stored === null ? createHubState(accountId) : parseHubState(stored);
  if (state.accountId !== accountId) throw new Error("Hub account mismatch");
  return state;
};

export const hubProjection = (state: CampusHubStateV1, now: string): HubProjection => projectHub(
  state, state.sources.length > 0 && state.sources.every(source => source.coverage === "complete" && !source.gapDetected)
    ? "complete" : state.sources.some(source => source.coverage === "partial") ? "partial" : "unknown", now
);

/** Reuses the existing capability publication; no source fetch or scheduler. */
export const syncHubAssignments = (
  database: HubStorage, accountId: string, connector: string,
  record: CapabilityRecord<LearningAssignmentsData> | null, now: string,
  previouslyCompleted: Readonly<Record<string, boolean>> = {}
): HubProjection => database.transaction(() => {
  if (record && (record.accountId !== accountId || record.providerId !== connector)) throw new Error("Hub capability scope mismatch");
  const state = loadHubState(database, accountId);
  const data = record?.data;
  const cached = record?.state !== "live";
  const result = applyHubSync(state, {
    accountId, connector, scope: data?.sync?.scope ?? "visible-courses-and-todos",
    attemptedAt: now, observedAt: data?.sync?.observedAt ?? record?.updatedAt ?? now,
    coverage: data?.sync?.coverage ?? "unknown", successful: Boolean(data),
    sourceStatus: data ? cached ? "cached" : "ok" : "failed", fromCache: cached,
    gapDetected: !data || cached || data.sync?.gapDetected !== false,
    removalSemantics: data?.sync?.removalSemantics === true,
    warnings: [
      ...(record?.message ? [record.message] : []),
      ...(!data ? ["来源尚未同步；不能推断没有作业。"] : []),
      ...(cached ? ["显示缓存；提交状态尚未重新核验。"] : []),
      ...(!data?.sync || data.sync.coverage !== "complete" ? ["覆盖范围未确认完整；缺失记录不作为删除。"] : [])
    ], assignments: data?.assignments ?? []
  });
  let updated = result.state;
  for (const change of result.changes.filter(change => change.kind === "added")) {
    const item = updated.items.find(item => item.id === change.itemId)!;
    if (previouslyCompleted[item.source.sourceId]) updated = setHubWorkState(updated, item.id, "done");
  }
  database.saveHubJournal(accountId, updated, now);
  return hubProjection(updated, now);
});

export const mutateHubState = (state: CampusHubStateV1, action: HubAction, now: string): CampusHubStateV1 => {
  switch (action.kind) {
    case "work": return setHubWorkState(state, action.itemId, action.state);
    case "work-batch": {
      if (action.expectedAccountId !== state.accountId) throw new Error("ACCOUNT_CHANGED");
      const ids = new Set(action.itemIds);
      if (state.items.filter(item => ids.has(item.id)).length !== ids.size) throw new Error("Unknown Hub item in selection");
      const groups = hubProjection(state, now).items.filter(item => item.linkedItemIds.some(id => ids.has(id)));
      const currentIds = new Set(groups.flatMap(item => item.linkedItemIds));
      if (currentIds.size !== ids.size || [...currentIds].some(id => !ids.has(id))) {
        throw new Error("STALE_SELECTION: 关联事项已变化，请重新预览。");
      }
      return { ...state, items: state.items.map(item => ids.has(item.id) ? { ...item, workState: action.state } : item) };
    }
    case "claim": return recordUserSubmissionClaim(state, action.itemId, action.status, now);
    case "postpone": return postponeHubItem(state, action.itemId, action.until);
    case "link": return linkHubItems(state, action.leftId, action.rightId, now);
    case "unlink": return unlinkHubItems(state, action.leftId, action.rightId);
    case "acknowledge": return acknowledgeHubChanges(state, action.changeIds, now);
  }
};
