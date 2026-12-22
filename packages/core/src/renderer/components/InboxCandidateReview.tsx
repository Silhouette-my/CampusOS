import { useEffect, useRef, useState } from "react";
import type { InboxRecord, HubInboxState } from "../../../../shared/src/hubInbox";
import { inboxRecordCandidates, type InboxCandidate, type InboxCandidateFields } from "../../../../shared/src/hubInboxCandidates";
import { fromDateTimeInput, toDateTimeInput } from "../../../../shared/src/assistantDraft";
import type { HubInboxBridge } from "../../shared/hubInboxBridge";
import { Button } from "./ui/button";

type CandidateDraft = Omit<InboxCandidateFields, "startAt" | "endAt" | "courseName"> & { courseName: string; startInput: string; endInput: string };
type CandidateDraftState = { scope: string; revision: number; baseline: Record<string, CandidateDraft>; drafts: Record<string, CandidateDraft> };
type CandidateError = { scope: string; candidateId: string; message: string };

const editFromCandidate = (candidate: InboxCandidate): CandidateDraft => ({
  title: candidate.title,
  courseName: candidate.courseName ?? "",
  type: candidate.type,
  startInput: toDateTimeInput(candidate.startAt),
  endInput: toDateTimeInput(candidate.endAt)
});

export const dateInputIso = (value: string): string | null => {
  if (!value) return null;
  try {
    const iso = fromDateTimeInput(value);
    return toDateTimeInput(iso) === value ? iso : null;
  } catch { return null; }
};

const initialDrafts = (record: InboxRecord): Record<string, CandidateDraft> => {
  try { return Object.fromEntries(inboxRecordCandidates(record).map(candidate => [candidate.id, editFromCandidate(candidate)])); }
  catch { return {}; }
};

const sameDraft = (left: CandidateDraft, right: CandidateDraft): boolean => left.title === right.title &&
  left.courseName === right.courseName && left.type === right.type && left.startInput === right.startInput && left.endInput === right.endInput;

const reconcileDraftState = (current: CandidateDraftState, record: InboxRecord, scope: string, revision: number,
                              keepUntouchedLocalDrafts: boolean): CandidateDraftState => {
  const baseline = initialDrafts(record);
  if (current.scope !== scope || current.revision === revision) {
    return current.scope === scope && current.revision === revision
      ? current
      : { scope, revision, baseline, drafts: baseline };
  }
  const drafts = { ...baseline };
  if (keepUntouchedLocalDrafts && current.scope === scope) {
    for (const [candidateId, local] of Object.entries(current.drafts)) {
      const oldBase = current.baseline[candidateId];
      const newBase = baseline[candidateId];
      const authoritativeCandidate = record.candidates?.find(candidate => candidate.id === candidateId);
      if (oldBase && newBase && !authoritativeCandidate?.scheduledTaskId && !sameDraft(local, oldBase) && sameDraft(newBase, oldBase)) drafts[candidateId] = local;
    }
  }
  return { scope, revision, baseline, drafts };
};

export const InboxCandidateReview = ({ record, accountId, revision, bridge, disabled = false, onChanged, onOpen }: {
  record: InboxRecord;
  accountId: string;
  revision: number;
  bridge?: HubInboxBridge;
  disabled?: boolean;
  onChanged: (state: HubInboxState) => void;
  onOpen?: () => void;
}): JSX.Element | null => {
  const [expanded, setExpanded] = useState<{ scope: string; value: boolean }>({ scope: `${accountId}:${record.id}`, value: false });
  const [draftState, setDraftState] = useState<CandidateDraftState>(() => {
    const baseline = initialDrafts(record);
    return { scope: `${accountId}:${record.id}`, revision, baseline, drafts: baseline };
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CandidateError | null>(null);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const recordScope = `${accountId}:${record.id}`;
  const scope = recordScope;
  const scopeRef = useRef(scope);
  if (scopeRef.current !== scope) { scopeRef.current = scope; generation.current += 1; }
  const open = expanded.scope === recordScope && expanded.value;
  const reconciledDraftState = reconcileDraftState(draftState, record, recordScope, revision, true);
  const drafts = reconciledDraftState.drafts;
  const currentAccount = useRef(accountId);
  currentAccount.current = accountId;
  const currentRevision = useRef(revision);
  currentRevision.current = revision;
  const currentRecord = useRef(record);
  currentRecord.current = record;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current += 1; };
  }, []);
  useEffect(() => { setError(null); }, [recordScope]);

  const updateDraft = (candidateId: string, patch: Partial<CandidateDraft>): void => {
    setDraftState(current => {
      const base = reconcileDraftState(current, record, recordScope, revision, true);
      return { ...base, drafts: { ...base.drafts, [candidateId]: { ...base.drafts[candidateId]!, ...patch } } };
    });
    setError(null);
  };

  const saveCandidate = async (candidate: InboxCandidate, adopt: boolean): Promise<void> => {
    if (!bridge || busy || disabled || inFlight.current) return;
    const draft = drafts[candidate.id];
    if (!draft) return;
    const startAt = dateInputIso(draft.startInput);
    const endAt = dateInputIso(draft.endInput);
    if ((draft.startInput && !startAt) || (draft.endInput && !endAt)) {
      setError({ scope: recordScope, candidateId: candidate.id, message: "时间格式无效，请重新输入，尚未保存。" });
      return;
    }
    if (adopt && (!draft.title.trim() || !startAt || !endAt || Date.parse(startAt) >= Date.parse(endAt))) {
      setError({ scope: recordScope, candidateId: candidate.id, message: "加入待办前，请填写事项标题，并确认有效的开始与结束时间；日期按北京时间解释。" });
      return;
    }
    const targetScope = scope;
    const targetAccount = accountId;
    const targetGeneration = generation.current;
    const fields: InboxCandidateFields = {
      title: draft.title,
      courseName: draft.courseName.trim() || null,
      type: draft.type,
      startAt,
      endAt
    };
    const current = (): boolean => mounted.current && generation.current === targetGeneration &&
      scopeRef.current === targetScope && currentAccount.current === targetAccount;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const state = adopt
        ? await bridge.adoptCandidate({ ...fields, id: record.id, candidateId: candidate.id, expectedAccountId: targetAccount, expectedRevision: revision })
        : await bridge.mutate({ kind: "candidate-edit", ...fields, id: record.id, candidateId: candidate.id, expectedAccountId: targetAccount, expectedRevision: revision });
      if (current() && state.accountId === targetAccount) {
        const persistedRecord = state.revision >= currentRevision.current
          ? state.records.find(item => item.id === record.id)
          : currentRecord.current;
        const persistedCandidate = persistedRecord ? inboxRecordCandidates(persistedRecord).find(item => item.id === candidate.id) : undefined;
        const savedDraft = persistedCandidate ? editFromCandidate(persistedCandidate) : draft;
        const nextRevision = Math.max(state.revision, currentRevision.current);
        const updatedDrafts = reconcileDraftState(draftState, persistedRecord ?? record, recordScope, nextRevision, true);
        setDraftState({ ...updatedDrafts, drafts: { ...updatedDrafts.drafts, [candidate.id]: savedDraft } });
        if (state.revision >= currentRevision.current) onChanged(state);
      }
    } catch (cause) {
      if (current()) {
        if (currentRevision.current !== revision) setDraftState(reconcileDraftState(draftState, currentRecord.current, recordScope, currentRevision.current, false));
        setError({ scope: recordScope, candidateId: candidate.id, message: cause instanceof Error ? cause.message : "保存候选失败。" });
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  if (record.scheduledTaskId) return null;
  let candidateProblem: string | null = null;
  let safeCandidates: InboxCandidate[] = [];
  try { safeCandidates = inboxRecordCandidates(record); }
  catch (cause) { candidateProblem = cause instanceof Error ? cause.message : "请把原文缩小后再整理候选。"; }

  if (candidateProblem) return <div className="muted" role="status">{candidateProblem} 原文仍保留在入箱中。</div>;
  if (safeCandidates.length === 0) return null;

  return <div role="group" className="grid gap-3" aria-label="候选事项整理" style={{ flex: "1 0 100%", width: "100%" }}>
    <Button type="button" variant="outline" size="xs" disabled={disabled || busy} aria-expanded={open} onClick={() => {
      setExpanded({ scope: recordScope, value: !open });
      if (!open) onOpen?.();
    }}>
      {open ? "收起候选事项" : `整理为待办（${safeCandidates.length}）`}
    </Button>
    {open ? <div className="grid gap-3">
      <p>对照原文逐项核对。时间按北京时间填写；未补齐时间的候选只保存在入箱。确认后将事项加入待办，原文仍保留在受保护入箱中。</p>
      {safeCandidates.map(candidate => {
        const draft = drafts[candidate.id] ?? editFromCandidate(candidate);
        const startAt = dateInputIso(draft.startInput);
        const endAt = dateInputIso(draft.endInput);
        const adopted = Boolean(candidate.scheduledTaskId);
        return <section className="panel-card grid gap-3" aria-label={`${candidate.title} 候选`} key={candidate.id}>
          <div><strong>{adopted ? "已加入待办" : "待核对事项"}</strong><p>原文依据：{candidate.evidence.text}</p>
            {candidate.timeEvidence ? <p>原文时间线索：{candidate.timeEvidence.text}</p> : <p>原文没有可确认的时间依据。</p>}
            {candidate.warnings.filter(warning => warning !== "按原文段落整理，事项含义与时间用途需你核对。").map((warning, index) => <p className="muted" key={`${index}-${warning}`}>{warning}</p>)}
          </div>
          <label>事项标题<input aria-label={`${candidate.title} 的事项标题`} value={draft.title} maxLength={300} disabled={busy || disabled || adopted} onChange={event => updateDraft(candidate.id, { title: event.target.value })} /></label>
          <label>课程（可留空）<input aria-label={`${candidate.title} 的课程`} value={draft.courseName ?? ""} maxLength={100} disabled={busy || disabled || adopted} onChange={event => updateDraft(candidate.id, { courseName: event.target.value })} /></label>
          <label>安排类型<select aria-label={`${candidate.title} 的安排类型`} value={draft.type} disabled={busy || disabled || adopted} onChange={event => updateDraft(candidate.id, { type: event.target.value as InboxCandidateFields["type"] })}>
            <option value="deadline">截止任务</option><option value="fixed">固定安排</option>
          </select></label>
          <label>计划开始<input type="datetime-local" aria-label={`${candidate.title} 的计划开始`} value={draft.startInput} disabled={busy || disabled || adopted} onChange={event => updateDraft(candidate.id, { startInput: event.target.value })} /></label>
          <label>{draft.type === "deadline" ? "截止时间" : "安排结束"}<input type="datetime-local" aria-label={`${candidate.title} 的计划结束`} value={draft.endInput} disabled={busy || disabled || adopted} onChange={event => updateDraft(candidate.id, { endInput: event.target.value })} /></label>
          {error?.scope === recordScope && error.candidateId === candidate.id ? <p role="alert" className="panel-error">{error.message}</p> : null}
          {adopted ? null : <div className="settings-actions">
            <Button type="button" variant="outline" disabled={!bridge || disabled || busy} onClick={() => void saveCandidate(candidate, false)}>{busy ? "正在保存…" : "保存候选修改"}</Button>
            <Button type="button" disabled={!bridge || disabled || busy || !draft.title.trim() || !startAt || !endAt || Date.parse(startAt) >= Date.parse(endAt)} onClick={() => void saveCandidate(candidate, true)}>{busy ? "正在加入…" : "确认加入待办"}</Button>
          </div>}
        </section>;
      })}
    </div> : null}
  </div>;
};
