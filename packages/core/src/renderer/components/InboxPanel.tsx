import { useEffect, useRef, useState } from "react";
import type { CapturePreview, HubInboxState } from "../../../../shared/src/hubInbox";
import type { HubProjection } from "@campusos/shared";
import type { HubInboxBridge } from "../../shared/hubInboxBridge";
import { Button } from "./ui/button";
import type { AiAssistantBridge } from "../../shared/assistantBridge";
import type { AiAssistantExtractionResult } from "@campusos/shared";
import { inboxCandidatesFromAssistant } from "../../../../shared/src/hubInboxCandidates";
import { InboxCandidateReview } from "./InboxCandidateReview";
import { TodoHubImportPanel } from "./TodoHubImportPanel";

type ManagementPreview =
  | { kind: "cleanup"; accountId: string; revision: number; workspaceId: string | null; label: string; records: { id: string; title: string; scheduled: boolean }[] }
  | { kind: "workspace-delete"; accountId: string; revision: number; workspaceId: string; label: string; recordCount: number; itemCount: number };
const RECORD_PAGE_SIZE = 20;
const candidateEditorKey = (accountId: string, recordId: string): string => `${accountId}\u001f${recordId}`;

export const InboxPanel = ({ bridge, hub, assistant }: { bridge?: HubInboxBridge; hub?: HubProjection | null; assistant?: AiAssistantBridge }): JSX.Element => {
  const [state, setState] = useState<HubInboxState | null>(null);
  const [title, setTitle] = useState(""); const [text, setText] = useState("");
  const [sourceRef, setSourceRef] = useState<string | undefined>();
  const [pending, setPending] = useState<Awaited<ReturnType<HubInboxBridge["pending"]>>>(null);
  const [replaceDraft, setReplaceDraft] = useState(false);
  const [preview, setPreview] = useState<CapturePreview | null>(null);
  const [draftAccountId, setDraftAccountId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [workspaceName, setWorkspaceName] = useState(""); const [workspaceKind, setWorkspaceKind] = useState<"course" | "project">("course");
  const [scope, setScope] = useState(""); const [scheduleId, setScheduleId] = useState<string | null>(null);
  const [startAt, setStartAt] = useState(""); const [endAt, setEndAt] = useState("");
  const [aiConsent, setAiConsent] = useState(false); const [aiResult, setAiResult] = useState<AiAssistantExtractionResult | null>(null);
  const [news, setNews] = useState<Awaited<ReturnType<HubInboxBridge["cachedNews"]>>>([]);
  const [rename, setRename] = useState("");
  const [management, setManagement] = useState<ManagementPreview | null>(null);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [recordFilter, setRecordFilter] = useState<"open" | "processed" | "all">("open");
  const [recordPage, setRecordPage] = useState(0);
  const [deleteConfirmationId, setDeleteConfirmationId] = useState<string | null>(null);
  const [visitedCandidateRecords, setVisitedCandidateRecords] = useState<Set<string>>(() => new Set());
  const activeAccountId = hub?.accountId ?? state?.accountId ?? null;
  const activeAccount = useRef(activeAccountId);
  const acting = useRef(false);
  activeAccount.current = activeAccountId;
  const currentText = useRef(text);
  currentText.current = text;
  const acceptPreview = (value: CapturePreview, accountId: string) => {
    if (activeAccount.current !== accountId) throw new Error("ACCOUNT_CHANGED");
    setTitle(value.title); setText(value.text); setSourceRef(value.sourceRef); setPreview(value); setDraftAccountId(accountId);
  };
  useEffect(() => { setAiConsent(false); setAiResult(null); }, [text]);
  const act = async (fn: () => Promise<void>): Promise<void> => {
    if (acting.current) return;
    acting.current = true;
    setBusy(true); setError(null);
    try { await fn(); } catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败"); }
    finally { acting.current = false; setBusy(false); }
  };
  const reviewCurrentText = async (): Promise<void> => {
    const accountId = activeAccount.current;
    const submittedText = text;
    const result = await assistant!.parseMessage({
      text: submittedText, courseNames: [], now: new Date().toISOString(),
      mode: "extract", source: { app: "manual" }
    });
    if (activeAccount.current !== accountId || currentText.current !== submittedText) return;
    if (result.intent !== "general") throw new Error("助手未返回事项候选。");
    setAiResult(result);
  };
  useEffect(() => {
    let active = true;
    if (bridge) {
      setBusy(true);
      void bridge.load().then(value => { if (active) setState(value); }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : "入箱暂不可用"); }).finally(() => { if (active) setBusy(false); });
    }
    return () => { active = false; };
  }, [bridge, hub]);
  useEffect(() => { setTitle(""); setText(""); setSourceRef(undefined); setPreview(null); setDraftAccountId(null); setAiConsent(false); setAiResult(null); setNews([]); }, [activeAccountId]);
  useEffect(() => {
    let active = true;
    setPending(null); setReplaceDraft(false);
    if (!bridge) return;
    const reload = async () => {
      try { const value = await bridge.pending(); if (active) { setPending(value); setReplaceDraft(false); } }
      catch (cause) { if (active) setError(cause instanceof Error ? cause.message : "待审核内容暂不可用"); }
    };
    void reload();
    const unsubscribe = bridge.onPendingChanged(() => { void reload(); });
    return () => { active = false; unsubscribe(); };
  }, [bridge, hub?.accountId]);
  const mutate = async (action: Parameters<HubInboxBridge["mutate"]>[0]): Promise<void> => {
    if (!bridge) return;
    const next = await bridge.mutate(action);
    if (activeAccount.current === next.accountId) setState(next);
  };
  const saveAssistantCandidates = async (): Promise<void> => {
    if (!aiResult || !state) return;
    const account = state.accountId;
    const candidates = inboxCandidatesFromAssistant(aiResult, text);
    if (!candidates.length) throw new Error("本次没有可新建的候选；更新或取消建议请在已有事项中处理。");
    await mutate({ kind: "confirm", expectedAccountId: account, input: { title, text, source: "manual", ...(sourceRef ? { sourceRef } : {}) }, candidates });
    if (activeAccount.current === account) {
      setPreview(null); setText(""); setTitle(""); setSourceRef(undefined); setDraftAccountId(null); setAiResult(null); setAiConsent(false);
    }
  };
  const records = state?.records.filter(record => !scope || record.workspaceId === scope) ?? [];
  const visibleRecords = records
    .filter(record => recordFilter === "all" || record.processed === (recordFilter === "processed"))
    .sort((left, right) => right.capturedAt.localeCompare(left.capturedAt));
  const pageCount = Math.max(1, Math.ceil(visibleRecords.length / RECORD_PAGE_SIZE));
  const currentRecordPage = Math.min(recordPage, pageCount - 1);
  const pageRecords = visibleRecords.slice(currentRecordPage * RECORD_PAGE_SIZE, (currentRecordPage + 1) * RECORD_PAGE_SIZE);
  const accountId = state?.accountId ?? activeAccountId;
  const visibleRecordIds = new Set(pageRecords.map(record => record.id));
  const visitedRecords = state && accountId === state.accountId
    ? state.records.filter(record => visitedCandidateRecords.has(candidateEditorKey(state.accountId, record.id)) && !visibleRecordIds.has(record.id))
    : [];
  const mountedRecords = [...pageRecords, ...visitedRecords];
  const workspace = state?.workspaces.find(item => item.id === scope);
  useEffect(() => { setRename(workspace?.name ?? ""); }, [workspace?.id, workspace?.name]);
  useEffect(() => { if (scope && state && !state.workspaces.some(item => item.id === scope)) setScope(""); }, [scope, state]);
  useEffect(() => { setManagement(null); setScheduleId(null); setScope(""); }, [state?.accountId]);
  useEffect(() => { if (pending && (!activeAccountId || pending.accountId === activeAccountId)) setCaptureOpen(true); }, [pending, activeAccountId]);
  useEffect(() => { setRecordPage(0); setDeleteConfirmationId(null); }, [recordFilter, scope, state?.accountId]);
  const managementStale = !!management && (management.accountId !== state?.accountId || management.revision !== state?.revision);
  return <section className="content-section hub-panel inbox-panel" aria-labelledby="inbox-title">
    {bridge?.todoHub ? <TodoHubImportPanel bridge={bridge.todoHub} accountId={activeAccountId} disabled={busy} onImported={next => {
      if (activeAccount.current !== next.accountId) return;
      setState(current => {
        if (current && current.accountId !== next.accountId) return current;
        if (current && next.revision < current.revision) return current;
        return next;
      });
    }} /> : null}
    <div className="inbox-heading"><div><h2 id="inbox-title">收件箱</h2><p className="page-copy">未处理 {records.filter(record => !record.processed).length} · 已处理 {records.filter(record => record.processed).length}</p></div></div>
    {error ? <p role="alert" className="panel-error">{error}</p> : null}
    {pending && (!activeAccountId || pending.accountId === activeAccountId) ? <div className="panel-card grid gap-3" aria-label="外部待审核内容"><h3>送来的待审核内容</h3><p>{pending.title} · 有效至 {pending.expiresAt}</p><p>内容暂存于本次应用内存，尚未保存，也未交给 AI。主动载入后再确认入箱；忽略、过期或退出应用后丢弃。</p>{text ? <label><input type="checkbox" checked={replaceDraft} onChange={event => setReplaceDraft(event.target.checked)} />载入时替换当前未保存的草稿</label> : null}<div className="settings-actions"><Button disabled={!bridge || !state || busy || (!!text && !replaceDraft)} onClick={() => void act(async () => { try { const value = await bridge!.reviewPending({ id: pending.id, expectedAccountId: pending.accountId }); acceptPreview(value, pending.accountId); setAiConsent(false); setAiResult(null); } finally { setPending(await bridge!.pending()); setReplaceDraft(false); } })}>载入并预览待审核内容</Button><Button variant="outline" disabled={!bridge || busy} onClick={() => void act(async () => { await bridge!.discardPending({ id: pending.id, expectedAccountId: pending.accountId }); setPending(null); setReplaceDraft(false); })}>忽略待审核内容</Button></div></div> : null}
    <details className="inbox-section" open={captureOpen} onToggle={event => setCaptureOpen(event.currentTarget.open)}>
      <summary>主动捕获与 AI 审核</summary>
      <p className="page-copy">粘贴或选择文字文件，先预览再保存。不会自动读取剪贴板或调用 AI。</p>
      <div className="panel-card grid gap-3">
      <label>捕获标题<input aria-label="捕获标题" disabled={busy} value={title} onChange={event => { setTitle(event.target.value); setPreview(null); }} maxLength={300} /></label>
      <label>原文<textarea aria-label="捕获原文" disabled={busy} rows={4} value={text} onChange={event => { setText(event.target.value); if (!event.target.value) setSourceRef(undefined); setPreview(null); }} maxLength={65536} /></label>
      <div className="settings-actions">
        <Button disabled={!bridge || !state || busy || !title.trim() || !text} onClick={() => void act(async () => { const account = state!.accountId; acceptPreview(await bridge!.preview({ title, text, source: "manual", ...(sourceRef ? { sourceRef } : {}) }), account); })}>预览候选</Button>
        <Button variant="outline" disabled={!bridge || !state || busy} onClick={() => void act(async () => { const account = state!.accountId; const value = await bridge!.importFile(); if (value) acceptPreview(value, account); })}>选择文字文件</Button>
        <Button variant="outline" disabled={!bridge || busy} onClick={() => void act(async () => { setNews(await bridge!.cachedNews()); })}>查看已缓存资讯</Button>
      </div>
      {news.length ? <ul>{news.map(item => <li className="data-row" key={item.id}><span>{item.title}</span><Button size="xs" variant="outline" disabled={busy || !state} onClick={() => void act(async () => { const account = state!.accountId; acceptPreview(await bridge!.preview({ title: item.title, text: item.summary || item.title, source: "news", sourceRef: item.url }), account); })}>预览这条资讯候选</Button></li>)}</ul> : null}
      {assistant ? <div className="grid gap-3">
        <label><input type="checkbox" checked={aiConsent} disabled={busy} onChange={event => setAiConsent(event.target.checked)} />允许把当前这段原文发送给已配置的 AI 服务进行候选审核</label>
        <Button variant="outline" disabled={busy || !aiConsent || !text} onClick={() => void act(reviewCurrentText)}>仅审核当前原文</Button>
        <p className="muted">AI 不可用时仍可预览与保存。结果只展示候选，不自动写入日程或调用外部操作。</p>
        {aiResult?.intents.map(intent => <div key={intent.id}><strong>{intent.title.value}</strong><p>候选时间：{intent.deadlineAt.value ?? "未知"} · {intent.deadlineAt.needsConfirmation ? "需确认" : "仍需人工核对"}</p><p>原文证据：{intent.deadlineAt.evidence?.text ?? "没有直接时间证据"}</p><p>{intent.warnings.join(" ")}</p></div>)}
        {aiResult ? <><p>保存新建候选后，可在入箱逐项编辑并确认加入待办。更新和取消建议不在这里新建事项。</p>
          <Button disabled={!bridge || !state || busy || !title.trim() || !aiResult.intents.some(intent => intent.intent === "create")} onClick={() => void act(saveAssistantCandidates)}>保存新建候选到入箱</Button></> : null}
      </div> : null}
      {preview && draftAccountId === activeAccountId ? <div role="status"><strong>{preview.title}</strong><p>候选时间：{preview.proposedDueAt ?? "未知"}</p><p>{preview.warnings.join(" ")}</p>{preview.sourceRef ? <p>来源页面：{preview.sourceRef}</p> : null}
        <Button disabled={busy || !draftAccountId || state?.accountId !== draftAccountId} onClick={() => void act(async () => { await mutate({ kind: "confirm", expectedAccountId: draftAccountId!, input: { title: preview.title, text: preview.text, source: preview.source, ...(preview.sourceRef ? { sourceRef: preview.sourceRef } : {}) } }); setPreview(null); setText(""); setTitle(""); setSourceRef(undefined); setDraftAccountId(null); })}>确认保存到入箱</Button></div> : null}
      </div>
    </details>
    <details className="inbox-section" open={workspaceOpen} onToggle={event => setWorkspaceOpen(event.currentTarget.open)}>
      <summary>工作空间与原文清理</summary>
      <div className="panel-card grid gap-3">
      <h3>课程与项目工作空间</h3>
      <div className="settings-actions"><input aria-label="工作空间名称" value={workspaceName} onChange={event => setWorkspaceName(event.target.value)} maxLength={100} />
        <select aria-label="工作空间类型" value={workspaceKind} onChange={event => setWorkspaceKind(event.target.value as "course" | "project")}><option value="course">课程</option><option value="project">项目</option></select>
        <Button disabled={!bridge || busy || !workspaceName.trim()} onClick={() => void act(async () => { await mutate({ kind: "workspace", name: workspaceName, workspaceKind }); setWorkspaceName(""); })}>建立工作空间</Button>
      </div>
      <label>查看范围<select aria-label="入箱工作空间" value={scope} onChange={event => setScope(event.target.value)}><option value="">全部入箱</option>{state?.workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select></label>
      <Button variant="outline" disabled={!bridge || busy} onClick={() => void act(async () => { setState(await bridge!.load()); })}>刷新入箱</Button>
      {workspace && state ? <div className="grid gap-3"><label>新名称<input aria-label="工作空间新名称" value={rename} maxLength={100} onChange={event => setRename(event.target.value)} /></label><div className="settings-actions">
        <Button variant="outline" disabled={busy || !rename.trim() || rename.trim() === workspace.name} onClick={() => void act(() => mutate({ kind: "workspace-rename", workspaceId: workspace.id, name: rename, expectedRevision: state.revision, expectedAccountId: state.accountId }))}>保存工作空间名称</Button>
        <Button variant="outline" disabled={busy} onClick={() => setManagement({ kind: "workspace-delete", accountId: state.accountId, revision: state.revision, workspaceId: workspace.id, label: workspace.name, recordCount: state.records.filter(item => item.workspaceId === workspace.id).length, itemCount: workspace.itemIds.length })}>预览移除工作空间</Button>
      </div></div> : null}
      {workspace ? <div><p>关联的已有事项（由你逐项确认）</p>{hub?.items.map(item => <label key={item.id} className="data-row"><span>{item.label}</span><input type="checkbox" checked={workspace.itemIds.includes(item.id)} disabled={busy} onChange={event => void act(async () => { await mutate({ kind: "workspace-items", workspaceId: workspace.id, itemIds: event.target.checked ? [...workspace.itemIds, item.id] : workspace.itemIds.filter(id => id !== item.id) }); })} /></label>)}</div> : null}
    </div>
    <div className="panel-card"><h3>入箱与学业雷达</h3><p className="muted">{records.filter(record => !record.processed).length} 条未处理；含“截止／考试／报名”的原文仅提示关注，不推断事实。</p>
      <Button variant="outline" disabled={!state || busy || !records.some(record => record.processed)} onClick={() => { if (state) setManagement({ kind: "cleanup", accountId: state.accountId, revision: state.revision, workspaceId: workspace?.id ?? null, label: workspace?.name ?? "全部入箱", records: records.filter(record => record.processed).map(record => ({ id: record.id, title: record.title, scheduled: !!record.scheduledTaskId || !!record.candidates?.some(candidate => candidate.scheduledTaskId) })) }); }}>预览清理已处理记录</Button>
      {management ? <div role="region" aria-label="入箱管理确认" className="grid gap-3">
        {management.kind === "cleanup" ? <><h4>清理范围：{management.label}</h4><p>将删除 {management.records.length} 条已处理入箱记录及其原文，无法撤销。未处理记录、工作空间、关联事项和已生成的日程都会保留。</p><p>其中 {management.records.filter(record => record.scheduled).length} 条已有日程；清理后日程保留，入箱原文入口将消失。</p><ul>{management.records.map(record => <li key={record.id}>{record.title}</li>)}</ul></> : <><h4>移除工作空间：{management.label}</h4><p>{management.recordCount} 条入箱记录将回到未分组，{management.itemCount} 个已有事项将解除与此工作空间的关联。原文、事项本身和日程都保留。</p></>}
        {managementStale ? <p role="status">记录已变化，请取消后重新预览。</p> : null}
        <div className="settings-actions"><Button disabled={busy || managementStale} onClick={() => void act(async () => {
          if (management.kind === "cleanup") await mutate({ kind: "cleanup-processed", workspaceId: management.workspaceId, expectedRevision: management.revision, expectedAccountId: management.accountId });
          else { await mutate({ kind: "workspace-delete", workspaceId: management.workspaceId, expectedRevision: management.revision, expectedAccountId: management.accountId }); setScope(""); }
          setManagement(null);
        })}>{management.kind === "cleanup" ? "确认删除这些已处理记录" : "确认移除工作空间"}</Button><Button variant="outline" disabled={busy} onClick={() => setManagement(null)}>取消管理操作</Button></div>
      </div> : null}
    </div>
    </details>
    <section aria-labelledby="inbox-records-title" className="inbox-records">
      <header className="inbox-records-heading"><div><h3 id="inbox-records-title">记录</h3><p className="page-copy">最近导入与保存的记录</p></div><label>显示<select aria-label="入箱记录状态" value={recordFilter} onChange={event => setRecordFilter(event.target.value as typeof recordFilter)}><option value="open">未处理</option><option value="processed">已处理</option><option value="all">全部</option></select></label></header>
      <ul className="data-list">{mountedRecords.map(record => {
        const recordVisible = visibleRecordIds.has(record.id);
        return <li className="data-row inbox-record" hidden={!recordVisible} key={candidateEditorKey(state?.accountId ?? "", record.id)} style={{ flexWrap: "wrap" }}><div className="inbox-record-main"><strong>{record.title}</strong><span className="meta-line">{record.processed ? "已处理" : "未处理"} · {new Date(record.capturedAt).toLocaleString("zh-CN")}{record.proposedDueAt ? ` · 候选时间 ${record.proposedDueAt}` : ""}</span>
        <details className="inbox-record-details"><summary>查看原文与处理详情</summary><div><p style={{ whiteSpace: "pre-wrap" }}>{record.text}</p>
        <span className="meta-line">{record.processed ? "已处理" : "未处理"} · {record.capturedAt} · {record.proposedDueAt ?? "时间未知"}{/截止|考试|报名/.test(record.text) ? " · 建议关注" : ""}</span>
        {record.origin?.provider === "todohub" ? <p className="meta-line" style={{ overflowWrap: "anywhere" }}>
          来源：{record.origin.source === "dingtalk" ? "钉钉" : record.origin.source === "wechat" ? "微信" : record.origin.source === "qq" ? "QQ" : record.origin.source} · {record.origin.chatName || "未命名会话"} · 消息时间 {record.origin.messageAt}
          {record.origin.rawDeadline ? ` · todohub原始时间（未验证）：${record.origin.rawDeadline}` : ""}
          {record.origin.media ? ` · 附件：${record.origin.media.fileName || record.origin.media.kind}${record.origin.media.localPath ? ` · 本地路径：${record.origin.media.localPath}` : ""}` : ""}
        </p> : null}
        {record.linkedItemId ? <p>关联事项：{hub?.items.find(item => item.id === record.linkedItemId)?.label ?? "来源当前不可见"}</p> : null}
        {record.scheduledTaskId ? <p>已由你确认加入日程</p> : null}
        {state && !record.scheduledTaskId ? <div className="inbox-candidate-review"><InboxCandidateReview record={record} accountId={state.accountId} revision={state.revision} bridge={bridge} disabled={busy} onOpen={() => setVisitedCandidateRecords(current => new Set(current).add(candidateEditorKey(state.accountId, record.id)))} onChanged={next => { if (activeAccount.current === next.accountId) setState(next); }} /></div> : null}
      </div></details></div><div className="row-side"><select aria-label={`为${record.title}选择工作空间`} value={record.workspaceId ?? ""} disabled={busy} onChange={event => void act(async () => { await mutate({ kind: "assign", id: record.id, workspaceId: event.target.value || null, linkedItemId: record.linkedItemId }); })}><option value="">不分组</option>{state?.workspaces.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
        <select aria-label={`为${record.title}关联已有事项`} value={record.linkedItemId ?? ""} disabled={busy} onChange={event => void act(async () => { await mutate({ kind: "assign", id: record.id, workspaceId: record.workspaceId, linkedItemId: event.target.value || null }); })}><option value="">不关联</option>{hub?.items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}</select>
        <Button size="xs" disabled={busy} onClick={() => void act(() => mutate({ kind: "process", id: record.id, processed: !record.processed }))}>{record.processed ? "恢复未处理" : "标记已处理"}</Button>
        <Button size="xs" variant="outline" disabled={busy || !!record.scheduledTaskId || !!record.candidates?.some(candidate => candidate.scheduledTaskId)} onClick={() => { setScheduleId(record.id); setStartAt(""); setEndAt(""); }}>确认日程时间…</Button>
        {deleteConfirmationId === record.id ? <div role="group" aria-label={`确认删除${record.title}`}><p>将删除这条入箱原文；已生成的日程和关联事项会保留。</p><Button size="xs" disabled={busy} onClick={() => void act(async () => { await mutate({ kind: "delete", id: record.id }); setDeleteConfirmationId(null); })}>确认删除原文</Button><Button size="xs" variant="outline" onClick={() => setDeleteConfirmationId(null)}>取消</Button></div> : <Button size="xs" variant="outline" disabled={busy} onClick={() => setDeleteConfirmationId(record.id)}>删除入箱原文…</Button>}
        </div></li>;
      })}</ul>
        {visibleRecords.length === 0 ? <p className="muted">{recordFilter === "open" ? "没有未处理记录。" : recordFilter === "processed" ? "没有已处理记录。" : "没有入箱记录。"}</p> : null}
        {visibleRecords.length > RECORD_PAGE_SIZE ? <div className="settings-actions"><Button variant="outline" disabled={currentRecordPage === 0} onClick={() => setRecordPage(value => Math.max(0, value - 1))}>上一页</Button><span className="meta-line">第 {currentRecordPage + 1} / {pageCount} 页</span><Button variant="outline" disabled={currentRecordPage + 1 >= pageCount} onClick={() => setRecordPage(value => Math.min(pageCount - 1, value + 1))}>下一页</Button></div> : null}
    </section>
      {scheduleId ? <div className="grid gap-3"><p>确认以下时间后才新增日程。原文不会被复制到日程描述。</p><label>开始时间（含时区 ISO）<input aria-label="候选日程开始" value={startAt} onChange={event => setStartAt(event.target.value)} placeholder="2026-10-15T09:00:00+08:00" /></label><label>结束时间（含时区 ISO）<input aria-label="候选日程结束" value={endAt} onChange={event => setEndAt(event.target.value)} /></label><Button disabled={busy || !startAt || !endAt} onClick={() => void act(async () => { const record = state!.records.find(record => record.id === scheduleId)!; const next = await bridge!.schedule({ id: scheduleId, expectedRevision: state!.revision, title: record.title, startAt, endAt }); if (activeAccount.current === next.accountId) setState(next); setScheduleId(null); })}>确认加入日程</Button><Button variant="outline" onClick={() => setScheduleId(null)}>取消</Button></div> : null}
  </section>;
};
