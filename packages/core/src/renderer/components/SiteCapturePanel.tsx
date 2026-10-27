import { useCallback, useEffect, useRef, useState } from "react";
import type { HubSiteBridge, SitePending, SiteReview, SavedSiteCapture } from "../../shared/hubSiteBridge";
import type { SiteCapture } from "../../../../shared/src/siteCapture";
import { Button } from "./ui/button";

const submissionLabels = { submitted: "已观察到提交", pending: "已观察到未提交", unknown: "未知" };
const stageLabels = { unknown: "未知", draft: "草稿", submitted: "已提交", processing: "处理中", approved: "已通过", rejected: "已驳回" };
const CaptureDetails = ({ capture }: { capture: SiteCapture }): JSX.Element => <div>
  <p>页面：{capture.page.origin}{capture.page.path}</p><p>观察时间：{capture.observedAt} · 仅当前页面 · 来源账号未经核验</p>
  {capture.siteSnapshot.kind === "pta.assignments.v1" ? <ul>{capture.siteSnapshot.assignments.map(row => <li key={row.sourceId}><strong>{row.title}</strong><p>课程：{row.courseName} · 截止：{row.dueAt ?? "未知"}</p><p>提交原文：{row.rawSubmissionStatus ?? "未知"} · 记录状态：{submissionLabels[row.submissionStatus]} · 分数原文：{row.rawScore ?? "未知"}（不解释为完成）</p></li>)}</ul> : <ul>{capture.siteSnapshot.applications.map(row => <li key={row.applicationId}><strong>{row.title}</strong><p>状态原文：{row.rawStatus ?? "未知"} · 阶段：{stageLabels[row.status]}</p></li>)}</ul>}
</div>;

export const SiteCapturePanel = ({ bridge, accountId }: { bridge: HubSiteBridge; accountId: string }): JSX.Element => {
  const [pending, setPending] = useState<SitePending | null>(null);
  const [review, setReview] = useState<SiteReview | null>(null);
  const [saved, setSaved] = useState<SavedSiteCapture[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const active = useRef(accountId); active.current = accountId;
  const reload = useCallback(async () => {
    const account = accountId;
    const value = await bridge.pending();
    if (active.current === account) { setPending(value?.accountId === account ? value : null); setReview(previous => previous?.id === value?.id ? previous : null); }
  }, [accountId, bridge]);
  useEffect(() => {
    setReview(null); setSaved([]); setPending(null); setError(null); setMessage(null);
    let mounted = true;
    const refresh = () => { if (mounted) void reload().catch(() => { if (mounted) setError("网页待审核内容暂不可用。"); }); };
    refresh(); const unsubscribe = bridge.onChanged(refresh);
    return () => { mounted = false; unsubscribe(); };
  }, [bridge, accountId, reload]);
  const act = async (fn: () => Promise<void>) => { setBusy(true); setError(null); setMessage(null); try { await fn(); } catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败"); } finally { setBusy(false); } };
  const selection = pending ? { id: pending.id, expectedAccountId: accountId } : null;
  return <section className="content-section hub-panel" aria-labelledby="site-capture-title">
    <h2 id="site-capture-title">网页事项与办事状态</h2>
    <p className="page-copy">在浏览器扩展中主动采集当前 PTA／教务页面元数据，再在此审核并确认同步。只处理页面已经呈现的字段；不刷新页面、不提交申请或作业。</p>
    {error ? <p role="alert">{error}</p> : null}{message ? <p role="status">{message}</p> : null}
    {pending ? <div className="panel-card grid gap-3"><p>{pending.source} · {pending.recordCount} 条 · 有效至 {pending.expiresAt}</p>
      <Button disabled={busy} onClick={() => void act(async () => { const value = await bridge.review(selection!); if (active.current === value.accountId) setReview(value); })}>审核网页元数据</Button>
      {review && review.id === pending.id && review.accountId === accountId ? <><CaptureDetails capture={review.capture} /><p>确认后 PTA 记录进入现有事项；教务状态保存到本地并记录后续变化。缺少的行不作为删除，未知时间不生成提醒，不会自动调用 AI。</p><Button disabled={busy} onClick={() => void act(async () => { const account = accountId; const result = await bridge.confirm(selection!); if (active.current !== account) return; setReview(null); setSaved([]); setMessage(`已确认同步 ${result.recordCount} 条页面元数据。`); await reload(); })}>确认同步这些网页记录</Button></> : null}
      <Button variant="outline" disabled={busy} onClick={() => void act(async () => { await bridge.discard(selection!); await reload(); })}>丢弃网页待审核内容</Button>
    </div> : <p className="muted">没有网页待审核记录。连接器不会主动读取浏览器。</p>}
    <Button variant="outline" disabled={busy} onClick={() => void act(async () => { const account = accountId; const values = await bridge.saved({ expectedAccountId: account }); if (active.current === account) setSaved(values); })}>查看已确认的页面记录</Button>
    {saved.map(item => <div className="panel-card" key={item.scope}><CaptureDetails capture={item.capture} /></div>)}
  </section>;
};
