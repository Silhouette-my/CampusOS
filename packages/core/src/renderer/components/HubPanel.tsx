import { useEffect, useMemo, useRef, useState } from "react";
import type { HubProjection, HubSourceCoverage, HubSourceStatus, HubSourceSubmissionEvidence, HubSubmissionStatus, HubUnifiedItem, HubUserSubmissionClaim, HubWorkState } from "@campusos/shared";
import { classifyAcademicTerm, type AcademicTermScope } from "@campusos/shared";
import type { HubBridge } from "../../shared/hubBridge";
import { Button } from "./ui/button";

interface HubPanelProps {
  hub: HubProjection | null | undefined;
  bridge?: HubBridge;
  now: Date;
  currentTermLabel?: string;
  termScopeRequest?: { scope: AcademicTermScope | "all"; requestId: number };
}

type ItemFilter = "recent" | "unarchived" | "all" | "completed" | "archived";
type TermScope = AcademicTermScope | "all";
const PAGE_SIZE = 20;

const workLabels: Record<HubWorkState, string> = {
  not_started: "未开始", in_progress: "进行中", done: "已完成", archived: "已归档"
};
const submissionLabels: Record<HubSubmissionStatus, string> = {
  unknown: "提交状态未知", not_submitted: "未提交", submitted: "已提交", returned: "已退回", accepted: "已接收"
};
const coverageLabels: Record<HubSourceCoverage, string> = {
  complete: "覆盖完整", partial: "部分覆盖", unknown: "覆盖范围未知"
};
const sourceStatusLabels: Record<HubSourceStatus, string> = {
  ok: "同步成功", cached: "显示缓存", failed: "同步失败", unknown: "状态未知"
};
const changeLabels = {
  added: "发现新事项", title_changed: "标题已更新", due_changed: "截止时间已更新",
  submission_changed: "提交状态已更新", removed: "来源已移除事项"
} as const;
const sourceName = (connector: string): string =>
  connector === "org.campusos.zju-learning" || connector === "zju-learning" ? "学在浙大" : "校园数据源";
const scopeName = (scope: string): string =>
  scope === "visible-courses-and-todos" ? "当前账号可见课程与待办" : "当前已授权范围";
const coverageSentence = (coverage: HubSourceCoverage, gapDetected = false): string => {
  const description = coverage === "complete"
    ? "本轮已覆盖来源报告的范围。"
    : coverage === "partial"
      ? "本轮仅覆盖部分范围，未出现的事项仍保留。"
      : "覆盖范围尚未确认，不能据此判断没有待办。";
  return `${description}${gapDetected ? "检测到数据缺口，缺失事项不会被标记为已移除。" : ""}`;
};
const activityLabels = { homework: "作业", quiz: "小测", classroom: "课堂互动" } as const;

const formatTimestamp = (value: string | null | undefined): string => {
  if (!value || !Number.isFinite(Date.parse(value))) return "时间未知";
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
};

const sourceEvidenceLabel = (evidence: HubSourceSubmissionEvidence | null, current: boolean): string => {
  if (!evidence) return "尚无已核验记录";
  return `${current ? "来源观察" : "历史来源记录（本轮未重新核验）"}：${submissionLabels[evidence.status]} · ${formatTimestamp(evidence.observedAt)}`;
};
const claimLabel = (claim: HubUserSubmissionClaim): string =>
  `用户自述：${submissionLabels[claim.status]}，尚未核验 · ${formatTimestamp(claim.observedAt)}`;

const journalValue = (value: string | null | undefined): string => value === null ? "无" : value === undefined ? "未知" : value;
const itemDue = (item: HubUnifiedItem): number | null => {
  const value = item.assignment.dueAt ? Date.parse(item.assignment.dueAt) : Number.NaN;
  return Number.isFinite(value) ? value : null;
};
const isCompleted = (item: HubUnifiedItem): boolean => item.workState === "done" || item.workState === "archived";
export const classifyHubItemTerm = (item: HubUnifiedItem, currentTermLabel: string): AcademicTermScope => {
  const members = item.linkedItems.length ? item.linkedItems : [item];
  const scopes = new Set(members.map(member => classifyAcademicTerm(currentTermLabel, member.assignment)));
  return scopes.size === 1 ? [...scopes][0]! : "unknown";
};

export const HubPanel = ({ hub, bridge, now, currentTermLabel, termScopeRequest }: HubPanelProps): JSX.Element => {
  const [projection, setProjection] = useState<HubProjection | null>(hub ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<ItemFilter>("recent");
  const [query, setQuery] = useState("");
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [visibleChangeCount, setVisibleChangeCount] = useState(PAGE_SIZE);
  const [termScope, setTermScope] = useState<TermScope>(currentTermLabel ? "current" : "all");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [managing, setManaging] = useState(false);
  const [archivePreview, setArchivePreview] = useState<{ accountId: string; items: HubUnifiedItem[] } | null>(null);
  const activeAccount = useRef(hub?.accountId);
  activeAccount.current = hub?.accountId;

  useEffect(() => setProjection(hub ?? null), [hub]);
  useEffect(() => { setVisibleCount(PAGE_SIZE); setVisibleChangeCount(PAGE_SIZE); setSelected(new Set()); setArchivePreview(null); }, [filter, query, termScope, hub?.accountId]);
  useEffect(() => { setTermScope(currentTermLabel ? "current" : "all"); }, [currentTermLabel, hub?.accountId]);
  useEffect(() => {
    if (termScopeRequest) { setTermScope(termScopeRequest.scope); setQuery(""); setFilter("unarchived"); }
  }, [termScopeRequest]);
  const items = projection?.items ?? [];
  const archivePreviewStale = !!archivePreview && (archivePreview.accountId !== projection?.accountId || archivePreview.items.some(saved => {
    const current = items.find(item => item.linkedItemIds.includes(saved.id));
    return !current || current.linkedItemIds.length !== saved.linkedItemIds.length ||
      saved.linkedItemIds.some(id => !current.linkedItemIds.includes(id));
  }));
  const scopeByItemId = new Map(items.flatMap(item => item.linkedItemIds.map(id => [id, classifyHubItemTerm(item, currentTermLabel ?? "")] as const)));
  const archivedIds = new Set(items.filter(item => item.workState === "archived").flatMap(item => item.linkedItemIds));
  const pendingChanges = (projection?.pendingChanges ?? []).filter(change =>
    (termScope === "all" || scopeByItemId.get(change.itemId) === termScope) &&
    (filter === "archived" ? archivedIds.has(change.itemId) : filter === "all" || !archivedIds.has(change.itemId))
  );
  const scopeCounts = items.filter(item => item.workState !== "archived").reduce((counts, item) => {
    counts[classifyHubItemTerm(item, currentTermLabel ?? "")]++;
    return counts;
  }, { current: 0, other: 0, unknown: 0 });
  const search = query.trim().toLocaleLowerCase();
  const filteredItems = useMemo(() => {
    const horizon = now.getTime() + 30 * 86_400_000;
    const recentPast = now.getTime() - 30 * 86_400_000;
    return items.filter((item) => {
      if (termScope !== "all" && classifyHubItemTerm(item, currentTermLabel ?? "") !== termScope) return false;
      const completed = isCompleted(item);
      const dueAt = itemDue(item);
      const sourceItems = (item.linkedItems.length > 0 ? item.linkedItems : [item]).filter((sourceItem) => sourceItem.workState !== "archived");
      const allSourcesSubmitted = sourceItems.length > 0 && sourceItems.every((sourceItem) => {
        const evidence = sourceItem.submissionEvidence;
        return evidence?.kind === "source_observed" &&
          evidence.observedAt === sourceItem.sourceObservation.observedAt &&
          sourceItem.sourceObservation.submissionStatus === evidence.status &&
          (evidence.status === "submitted" || evidence.status === "accepted");
      });
      if (filter === "recent" && (completed || allSourcesSubmitted || (dueAt !== null && (dueAt < recentPast || dueAt > horizon)))) return false;
      if (filter === "completed" && !completed) return false;
      if (filter === "unarchived" && item.workState === "archived") return false;
      if (filter === "archived" && item.workState !== "archived") return false;
      if (search && ![item.label, item.assignment.title, item.assignment.courseName ?? ""].some((value) => value.toLocaleLowerCase().includes(search))) return false;
      return true;
    }).sort((left, right) => {
      const leftDue = itemDue(left) ?? Number.POSITIVE_INFINITY;
      const rightDue = itemDue(right) ?? Number.POSITIVE_INFINITY;
      return leftDue - rightDue || left.label.localeCompare(right.label, "zh-CN");
    });
  }, [filter, items, now, search, currentTermLabel, termScope]);
  const visibleItems = filteredItems.slice(0, visibleCount);

  const mutate = async (key: string, action: Parameters<HubBridge["mutate"]>[0]): Promise<void> => {
    if (!bridge) return;
    setBusy(key); setError(null); setFeedback(null);
    try {
      const next = await bridge.mutate(action);
      if (next.accountId === activeAccount.current) setProjection(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "保存失败，请重试。");
    } finally {
      setBusy(null);
    }
  };

  const archiveSelected = async (): Promise<void> => {
    if (!archivePreview || !bridge || archivePreviewStale) return;
    setBusy("archive"); setError(null); setFeedback(null);
    try {
      const next = await bridge.mutate({ kind: "work-batch", expectedAccountId: archivePreview.accountId,
        itemIds: [...new Set(archivePreview.items.flatMap(item => item.linkedItemIds))], state: "archived" });
      if (next.accountId === activeAccount.current) {
        setProjection(next); setSelected(new Set()); setArchivePreview(null); setFeedback("已归档，可在“已归档”中恢复。");
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : "归档失败，请重试。"); }
    finally { setBusy(null); }
  };

  const verify = async (): Promise<void> => {
    if (!bridge) return;
    setBusy("verify"); setError(null); setFeedback(null);
    try {
      await bridge.verify();
      const loaded = await bridge.load();
      setProjection(loaded);
      setFeedback(loaded && loaded.sources.length > 0 && loaded.sources.every((source) => source.status === "ok")
        ? "已刷新；所有已接入来源均报告同步成功。"
        : "刷新完成，部分来源未能核验，请查看来源状态。" );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "来源核验失败。");
    } finally {
      setBusy(null);
    }
  };

  const openSource = async (item: HubUnifiedItem): Promise<void> => {
    if (!bridge) return;
    setBusy(`open:${item.id}`); setError(null); setFeedback(null);
    try {
      const result = await bridge.openSource(item.id);
      setFeedback(result.destination === "item" ? "已打开该事项来源。" : "该事项没有单独链接，已打开来源主页。");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "无法打开来源。");
    } finally {
      setBusy(null);
    }
  };

  const acknowledgeChanges = async (): Promise<void> => {
    if (!bridge) return;
    const ids = pendingChanges.slice(0, visibleChangeCount).map((change) => change.id);
    setBusy("acknowledge"); setError(null); setFeedback(null);
    try {
      for (let offset = 0; offset < ids.length; offset += 100) {
        setProjection(await bridge.mutate({ kind: "acknowledge", changeIds: ids.slice(offset, offset + 100) }));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "确认变更失败，请重试。");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="content-section hub-panel" aria-labelledby="hub-panel-title">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 id="hub-panel-title">作业核验</h2>
          <p className="page-copy">{items.length} 项 · 本地进度与平台提交状态分开记录</p>
        </div>
        <Button type="button" variant="outline" disabled={!bridge || busy !== null} onClick={() => void verify()}>
          {busy === "verify" ? "核验中…" : "核验来源"}
        </Button>
      </div>

      {error ? <p className="panel-error" role="alert">{error}</p> : null}
      {feedback ? <p className="page-copy" role="status">{feedback}</p> : null}

      <section className="panel-card" aria-labelledby="hub-items-title">
        <div className="flex items-center justify-between gap-3">
          <h2 id="hub-items-title">事项</h2>
          <span className="muted">{filteredItems.length} 项</span>
        </div>
        {currentTermLabel ? <div className="flex flex-wrap items-center gap-2" role="group" aria-label="作业学期范围">
          {([['current', '本学期'], ['other', '其他学期'], ['unknown', '学期待确认']] as const).map(([scope, label]) => (
            <Button key={scope} size="sm" variant={termScope === scope ? "secondary" : "ghost"} aria-pressed={termScope === scope}
              onClick={() => { setTermScope(scope); setFilter(scope === "current" ? "recent" : "unarchived"); }}>{label} {scopeCounts[scope]}</Button>
          ))}
          <Button size="sm" variant={termScope === "all" ? "secondary" : "ghost"} aria-pressed={termScope === "all"} onClick={() => { setTermScope("all"); setFilter("unarchived"); }}>全部学期</Button>
        </div> : null}
        <div className="flex flex-wrap items-center gap-3" role="group" aria-label="筛选事项">
          <label>显示
            <select aria-label="显示事项" value={filter} onChange={(event) => { setFilter(event.target.value as ItemFilter); if (event.target.value === "archived") setTermScope("all"); }}>
              <option value="recent">近期待办</option>
              <option value="unarchived">未归档事项 · 不限时间</option>
              <option value="all">全部事项</option>
              <option value="completed">已完成与归档</option>
              <option value="archived">已归档</option>
            </select>
          </label>
          {filter === "recent" ? <span className="muted">前后 30 天，含无截止时间</span> : null}
          <label>搜索
            <input type="search" aria-label="搜索事项" placeholder="课程或事项名称" value={query} onChange={(event) => setQuery(event.target.value)} />
          </label>
        </div>
        <div className="settings-actions">
          <Button size="sm" variant="ghost" aria-expanded={managing} onClick={() => { setManaging(value => !value); setSelected(new Set()); }}>整理与归档</Button>
          {managing ? <><Button size="sm" variant="ghost" disabled={!visibleItems.some(item => item.workState !== "archived") || busy !== null}
            onClick={() => setSelected(new Set(visibleItems.filter(item => item.workState !== "archived").map(item => item.id)))}>选择已显示事项</Button>
          <Button size="sm" variant="outline" disabled={!bridge || !projection || busy !== null || selected.size === 0}
            onClick={() => { if (projection) setArchivePreview({ accountId: projection.accountId, items: filteredItems.filter(item => selected.has(item.id)) }); }}>归档所选 {selected.size || ""}</Button></> : null}
        </div>
        {archivePreview ? <div role="region" aria-label="归档确认" className="panel-card">
          <h3>归档 {archivePreview.items.length} 项？</h3>
          <p className="muted">从待办中移出并停止提醒，原文与提交记录保留，可随时恢复。</p>
          <ul>{archivePreview.items.map(item => <li key={item.id}>{item.label}</li>)}</ul>
          {archivePreviewStale ? <p role="status">关联事项已变化，请取消后重新预览。</p> : null}
          <div className="settings-actions"><Button disabled={busy !== null || archivePreviewStale} onClick={() => void archiveSelected()}>确认归档</Button>
            <Button variant="ghost" disabled={busy !== null} onClick={() => setArchivePreview(null)}>取消</Button></div>
        </div> : null}
        {items.length > 0 && filteredItems.length === 0 ? <p className="muted">没有符合条件的事项。</p> : null}
        {items.length === 0 ? <p className="muted">当前没有可显示的事项。请先核对来源覆盖状态。</p> : null}
        <ul className="data-list">
          {visibleItems.map((item) => {
            const target = targets[item.id] ?? "";
            const linkedTargets = item.linkedItemIds.filter((id) => id !== item.id);
            const options = linkedTargets.length > 0
              ? linkedTargets.map((id) => ({ id, label: `已关联事项 ${id}` }))
              : items.filter((candidate) => candidate.id !== item.id).map((candidate) => ({ id: candidate.id, label: candidate.label }));
            const evidenceCurrent = Boolean(item.submissionEvidence && item.submissionEvidence.observedAt === item.sourceObservation.observedAt && item.submissionEvidence.status === item.sourceObservation.submissionStatus);
            const dueAt = itemDue(item);
            return (
              <li className="data-row" key={item.id}>
                <div>
                  {managing && item.workState !== "archived" ? <input type="checkbox" aria-label={`选择${item.label}`} checked={selected.has(item.id)} disabled={busy !== null}
                    onChange={event => setSelected(current => { const next = new Set(current); if (event.target.checked) next.add(item.id); else next.delete(item.id); return next; })} /> : null}
                  <strong>{item.label}</strong>
                  <span className="meta-line">{item.assignment.courseName ?? "未分类"} · {item.assignment.dueAt ? formatTimestamp(item.assignment.dueAt) : "截止时间未知"}</span>
                  {currentTermLabel ? <span className="meta-line">{item.assignment.semesterName ?? "学期未确认"}</span> : null}
                  <span className="meta-line">本地进度：{workLabels[item.workState]}</span>
                  <span className="meta-line">平台状态：{sourceEvidenceLabel(item.submissionEvidence, evidenceCurrent)}</span>
                  {item.userSubmissionClaim ? <span className="meta-line">用户自述：{submissionLabels[item.userSubmissionClaim.status]}（未核验）</span> : null}
                  {item.submissionConflict ? <strong className="meta-line">关联来源的提交状态存在冲突，请逐个核对。</strong> : null}
                  <span className="meta-line">{item.shouldRemind ? "需要提醒" : "当前无需提醒"}{dueAt !== null && dueAt < now.getTime() ? " · 已逾期" : ""}</span>
                  <details>
                    <summary>来源证据与更多操作</summary>
                    <div className="hub-item-details">
                      <span className="meta-line">平台：{sourceEvidenceLabel(item.submissionEvidence, evidenceCurrent)}</span>
                      {item.userSubmissionClaim ? <span className="meta-line">{claimLabel(item.userSubmissionClaim)}</span> : null}
                      {item.sourceObservation.observedAt ? <span className="meta-line">来源观察：{formatTimestamp(item.sourceObservation.observedAt)}</span> : null}
                      {item.linkedItemIds.length > 1 ? <span className="meta-line">已关联 {item.linkedItemIds.length} 个来源事项</span> : null}
                      {item.linkedItems.length > 1 ? <div aria-label="关联来源中的独立提交记录">{item.linkedItems.map((member) => <span className="meta-line" key={member.id}>{sourceName(member.source.connector)} · {member.assignment.title}（截止：{member.assignment.dueAt ? formatTimestamp(member.assignment.dueAt) : "未知截止时间"}）：{sourceEvidenceLabel(member.submissionEvidence, Boolean(member.submissionEvidence && member.submissionEvidence.observedAt === member.sourceObservation.observedAt && member.submissionEvidence.status === member.sourceObservation.submissionStatus))}{member.userSubmissionClaim ? `；${claimLabel(member.userSubmissionClaim)}` : ""}</span>)}</div> : null}
                      {item.assignment.activityType ? <span className="meta-line">事项类型：{activityLabels[item.assignment.activityType]}</span> : null}
                      {item.assignment.startAt ? <span className="meta-line">开始时间：{formatTimestamp(item.assignment.startAt)}</span> : null}
                      {item.assignment.upstreamUpdatedAt ? <span className="meta-line">来源更新时间：{formatTimestamp(item.assignment.upstreamUpdatedAt)}</span> : null}
                      {item.assignment.description ? <p className="page-copy">要求：{item.assignment.description}</p> : null}
                      {item.assignment.attachments?.length ? <p className="meta-line">附件：{item.assignment.attachments.join("、")}</p> : null}
                      {options.length > 0 ? <div className="settings-actions">
                        <label><span className="sr-only">选择要关联的事项</span><select aria-label={`为${item.label}选择关联事项`} value={target} disabled={!bridge || busy !== null} onChange={(event) => setTargets((current) => ({ ...current, [item.id]: event.target.value }))}><option value="">选择事项…</option>{options.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}</select></label>
                        <Button size="xs" variant="outline" disabled={!bridge || busy !== null || !target} onClick={() => void mutate(`link:${item.id}`, { kind: linkedTargets.length > 0 ? "unlink" : "link", leftId: item.id, rightId: target })}>{linkedTargets.length > 0 ? "解除关联" : "关联所选事项"}</Button>
                      </div> : null}
                      <div className="settings-actions">
                        <Button size="xs" variant="outline" disabled={!bridge || busy !== null} onClick={() => void mutate(`reset:${item.id}`, { kind: "work", itemId: item.id, state: "not_started" })}>重置进度</Button>
                        <Button size="xs" variant="outline" disabled={!bridge || busy !== null} onClick={() => void mutate(`claim:${item.id}`, { kind: "claim", itemId: item.id, status: "submitted" })}>我已提交（未核验）</Button>
                        {bridge ? <Button size="xs" variant="outline" disabled={busy !== null} onClick={() => void openSource(item)}>{busy === `open:${item.id}` ? "打开中…" : item.assignment.sourceUrl ? "打开事项来源" : "打开来源主页"}</Button> : null}
                      </div>
                    </div>
                  </details>
                </div>
                <div className="settings-actions">
                  {item.workState === "archived" ? <Button size="xs" variant="outline" disabled={!bridge || !projection || busy !== null} onClick={() => void mutate(`restore:${item.id}`, { kind: "work-batch", expectedAccountId: projection!.accountId, itemIds: item.linkedItemIds, state: "not_started" })}>恢复待办</Button> : <>
                    {item.workState !== "in_progress" ? <Button size="xs" variant="outline" disabled={!bridge || busy !== null} onClick={() => void mutate(`start:${item.id}`, { kind: "work", itemId: item.id, state: "in_progress" })}>开始</Button> : null}
                    {item.workState !== "done" ? <Button size="xs" variant="outline" disabled={!bridge || busy !== null} onClick={() => void mutate(`done:${item.id}`, { kind: "work", itemId: item.id, state: "done" })}>标记完成</Button> : null}
                    <Button size="xs" variant="ghost" disabled={!bridge || !projection || busy !== null} onClick={() => { if (projection) setArchivePreview({ accountId: projection.accountId, items: [item] }); }}>归档</Button>
                  </>}
                </div>
              </li>
            );
          })}
        </ul>
        {filteredItems.length > visibleItems.length ? <Button type="button" variant="outline" onClick={() => setVisibleCount((count) => count + PAGE_SIZE)}>加载更多（剩余 {filteredItems.length - visibleItems.length} 项）</Button> : null}
      </section>

      <details className="panel-card" open={!projection || projection.sources.length === 0 || projection.sources.some((source) => source.status !== "ok" || source.coverage !== "complete" || source.gapDetected || source.warnings.length > 0)}>
        <summary>来源状态（{projection?.sources.length ?? 0}）</summary>
        <p className="muted">总体范围：{coverageSentence(projection?.coverage ?? "unknown")}</p>
        {!projection || projection.sources.length === 0 ? <p className="muted">尚无来源同步记录；没有数据不代表没有事项。</p> : null}
        {projection?.sources.map((source) => <p className="data-row" key={`${source.connector}:${source.scope}`}>
          <span><strong>{sourceName(source.connector)}</strong> · {scopeName(source.scope)}</span>
          <span className="row-side"><span>{sourceStatusLabels[source.status]} · {coverageLabels[source.coverage]}</span><span>最近成功：{formatTimestamp(source.lastSuccessAt)}</span><span>{coverageSentence(source.coverage, source.gapDetected)}</span>{source.warnings.length > 0 ? <span>来源还有补充提示；请在来源页面核对详情。</span> : null}</span>
        </p>)}
      </details>

      <details className="panel-card" open={pendingChanges.length > 0}>
        <summary>待确认变更（{pendingChanges.length}）</summary>
        {pendingChanges.length === 0 ? <p className="muted">没有待确认变更。</p> : <>
          <ul className="data-list">{pendingChanges.slice(0, visibleChangeCount).map((change) => <li className="data-row" key={change.id}><span>{changeLabels[change.kind]} · {journalValue(change.before)} → {journalValue(change.after)}</span><span className="row-side">{formatTimestamp(change.observedAt)}</span></li>)}</ul>
          {pendingChanges.length > visibleChangeCount ? <Button type="button" variant="outline" onClick={() => setVisibleChangeCount((count) => count + PAGE_SIZE)}>加载更多变更（剩余 {pendingChanges.length - visibleChangeCount} 项）</Button> : null}
          <Button type="button" variant="outline" disabled={!bridge || busy !== null} onClick={() => void acknowledgeChanges()}>确认已显示的 {Math.min(pendingChanges.length, visibleChangeCount)} 项</Button>
        </>}
      </details>
    </section>
  );
};
