import { useEffect, useState } from "react";
import type { HubProjection } from "@campusos/shared";
import type { HubToolsBridge } from "../../shared/hubToolsBridge";
import type { HubHostOperation } from "../../main/hubLocalHost";
import type { HubConsumer, HubEvent, HubSubscriptionRule } from "../../../../shared/src/hubSubscriptions";
import { Button } from "./ui/button";

const subscriptionKinds = [
  "added", "title_changed", "due_changed", "submission_changed", "removed", "message.captured",
  "source.degraded", "source.recovered", "task.confirmed", "application.status_changed"
] as const;
const subscriptionKindLabels: Record<(typeof subscriptionKinds)[number], string> = {
  added: "新增事项", title_changed: "标题变化", due_changed: "截止时间变化",
  submission_changed: "提交状态变化", removed: "事项移除", "message.captured": "手动捕获已保存",
  "source.degraded": "来源异常", "source.recovered": "来源恢复", "task.confirmed": "已确认加入日程", "application.status_changed": "教务办事状态变化"
};
type SubscriptionPreview = { accountId: string; consumerId: string; baseCursor: number; events: HubEvent[]; nextCursor: number; gap: boolean };

export const HubToolsPanel = ({ bridge, hub }: { bridge: HubToolsBridge; hub?: HubProjection | null }): JSX.Element => {
  const activeAccountId = hub?.accountId ?? "local-manual";
  const [status, setStatus] = useState<Awaited<ReturnType<HubToolsBridge["status"]>> | null>(null);
  const [consumers, setConsumers] = useState<HubConsumer[]>([]);
  const [error, setError] = useState<string | null>(null); const [feedback, setFeedback] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const [clientId, setClientId] = useState("local-agent"); const [allowInbox, setAllowInbox] = useState(false); const [allowWrites, setAllowWrites] = useState(false);
  const [scope, setScope] = useState(""); const [consumerId, setConsumerId] = useState(""); const [quiet, setQuiet] = useState(false);
  const [channel, setChannel] = useState<HubSubscriptionRule["channel"]>("inbox"); const [quietStart, setQuietStart] = useState(""); const [quietEnd, setQuietEnd] = useState("");
  const [kinds, setKinds] = useState<string[]>([]); const [subscriptionPreview, setSubscriptionPreview] = useState<SubscriptionPreview | null>(null); const [confirmGap, setConfirmGap] = useState(false);
  const [exportIds, setExportIds] = useState<string[]>([]);
  const act = async (fn: () => Promise<void>) => { setBusy(true); setError(null); setFeedback(null); try { await fn(); } catch (cause) { setError(cause instanceof Error ? cause.message : "操作失败"); } finally { setBusy(false); } };
  const reload = async () => { setStatus(await bridge.status()); setConsumers(await bridge.operation("subscriptions.list", {}) as HubConsumer[]); };
  useEffect(() => { void act(reload); }, [bridge, hub]);
  useEffect(() => { setSubscriptionPreview(null); setConfirmGap(false); }, [bridge, activeAccountId]);
  const operations: HubHostOperation[] = ["tasks.list", "today", "sources.list", "changes.list", "watch.read", "subscriptions.list", "subscriptions.preview", "calendar.export"];
  if (allowInbox) operations.push("inbox.list", "capture.preview");
  if (allowWrites) operations.push("work.set", "changes.ack", "capture.confirm", "inbox.process", "workspace.set", "subscriptions.set", "subscriptions.ack", "subscriptions.revoke");
  return <section className="content-section hub-panel" aria-labelledby="hub-tools-title"><h2 id="hub-tools-title">订阅与本地工具</h2>
    {error ? <p role="alert" className="panel-error">{error}</p> : null}{feedback ? <p role="status">{feedback}</p> : null}
    <div className="panel-card grid gap-3"><h3>来源变更订阅</h3><p>只消费已持久化的变化，不启动来源采集。首次订阅从当前基线开始；静默时保留待处理变化，超过保留范围会要求重新建立快照。</p>
      <label>订阅名称<input aria-label="订阅名称" value={consumerId} onChange={event => setConsumerId(event.target.value)} maxLength={100} /></label>
      <label>来源范围<select aria-label="订阅来源范围" value={scope} onChange={event => setScope(event.target.value)}><option value="">选择已接入范围</option>{[...new Set([...(hub?.sources.map(source => source.scope) ?? []), "manual"])].map(scope => <option value={scope} key={scope}>{scope === "manual" ? "主动捕获" : "当前课程事项"}</option>)}</select></label>
      <label>输出<select value={channel} onChange={event => setChannel(event.target.value as HubSubscriptionRule["channel"])}><option value="inbox">本地变更队列</option><option value="notification">系统通知（仅通用提示）</option><option value="jsonl">本地工具消费</option></select></label>
      <label><input type="checkbox" checked={quiet} onChange={event => setQuiet(event.target.checked)} />保持静默</label><div className="settings-actions"><label>静默开始<input type="time" value={quietStart} onChange={event => setQuietStart(event.target.value)} /></label><label>静默结束<input type="time" value={quietEnd} onChange={event => setQuietEnd(event.target.value)} /></label></div><p className="muted">静默时段按本机时区计算。通知没有消息正文；系统拒绝、休眠和退出会影响送达。</p>
      <fieldset className="grid gap-2"><legend>事件类型（不选表示全部）</legend>{subscriptionKinds.map(kind => <label key={kind}><input type="checkbox" checked={kinds.includes(kind)} onChange={event => setKinds(current => event.target.checked ? [...current, kind] : current.filter(value => value !== kind))} />{subscriptionKindLabels[kind]}</label>)}</fieldset>
      <Button disabled={busy || !consumerId.trim() || !scope || Boolean(quietStart) !== Boolean(quietEnd)} onClick={() => void act(async () => { await bridge.operation("subscriptions.set", { consumerId, rule: { id: consumerId, scopes: [scope], kinds, channel, enabled: true, quiet, ...(quietStart && quietEnd ? { quietHours: { start: quietStart, end: quietEnd } } : {}) } }); await reload(); })}>预览规则并确认订阅</Button>
      <ul>{consumers.map(consumer => <li key={consumer.id} className="data-row"><span>{consumer.id} · {consumer.revoked ? "已撤销" : consumer.rule.quiet ? "静默" : "已启用"} · 游标 {consumer.cursor} · 类型 {consumer.rule.kinds.length ? consumer.rule.kinds.map(kind => subscriptionKindLabels[kind as keyof typeof subscriptionKindLabels] ?? kind).join("、") : "全部"}</span><div className="settings-actions"><Button size="xs" disabled={busy || consumer.revoked} onClick={() => void act(async () => { setSubscriptionPreview(null); setConfirmGap(false); const page = await bridge.operation("subscriptions.preview", { consumerId: consumer.id }) as { events: HubEvent[]; gap: boolean; nextCursor: number }; setSubscriptionPreview({ accountId: activeAccountId, consumerId: consumer.id, baseCursor: consumer.cursor, ...page }); })}>预览待处理变化</Button><Button size="xs" variant="outline" disabled={busy || consumer.revoked} onClick={() => void act(async () => { setSubscriptionPreview(null); await bridge.operation("subscriptions.revoke", { consumerId: consumer.id }); await reload(); })}>撤销</Button></div></li>)}</ul>
      {subscriptionPreview?.accountId === activeAccountId ? (() => {
        const consumer = consumers.find(entry => entry.id === subscriptionPreview.consumerId);
        const stale = subscriptionPreview.accountId !== activeAccountId || !consumer || consumer.revoked || consumer.cursor !== subscriptionPreview.baseCursor;
        return <div className="panel-card" aria-label="订阅待处理预览"><h4>{subscriptionPreview.consumerId} 的待处理变化</h4><p>{subscriptionPreview.events.length} 条事件；游标 {subscriptionPreview.baseCursor} → {subscriptionPreview.nextCursor}{subscriptionPreview.gap ? "；存在采集缺口，不能据此推断完整变化" : ""}</p>{stale ? <p role="alert">此预览已过期或订阅状态已变化。请重新预览；当前不会确认消费。</p> : null}{subscriptionPreview.gap ? <label><input type="checkbox" checked={confirmGap} onChange={event => setConfirmGap(event.target.checked)} />我已注意到采集缺口，仍确认消费本页</label> : null}<ul>{subscriptionPreview.events.map(event => <li key={`${event.cursor}:${event.id}`} className="data-row"><span>{event.kind} · {event.scope} · {event.observedAt} · 实体 {event.entityId} · 修订 {event.revision}{event.gap ? " · 存在缺口" : ""}</span></li>)}</ul><Button disabled={busy || stale || (subscriptionPreview.gap && !confirmGap) || subscriptionPreview.nextCursor <= subscriptionPreview.baseCursor} onClick={() => void act(async () => { const expectedAccountId = subscriptionPreview.accountId; const latest = await bridge.operation("subscriptions.list", {}) as HubConsumer[]; setConsumers(latest); const current = latest.find(entry => entry.id === subscriptionPreview.consumerId); if (activeAccountId !== expectedAccountId || !current || current.revoked || current.cursor !== subscriptionPreview.baseCursor) { setFeedback("账号或订阅游标已变化；未确认消费，请重新预览。"); setSubscriptionPreview(null); return; } await bridge.operation("subscriptions.ack", { consumerId: subscriptionPreview.consumerId, cursor: subscriptionPreview.nextCursor, expectedAccountId }); setSubscriptionPreview(null); setConfirmGap(false); await reload(); setFeedback("已明确确认消费本页变化。"); })}>确认消费本页</Button></div>;
      })() : null}
    </div>
    <div className="panel-card grid gap-3"><h3>本地连接</h3><p>{status?.available ? "本地接口已开启，默认客户端仅能查询当前账号的缓存事项。" : "本地接口已关闭。开启后才允许本机工具连接；不会刷新来源或读取网页。"}</p>
      <p className="muted">浏览器与工具权限在连接后分别授予。关闭接口会断开连接并移除本次客户端凭据；入箱和日程保留。</p>
      {status?.error ? <p role="alert">本地接口未能开启：{status.error}。可重试；当前不会允许工具连接。</p> : null}
      <Button disabled={busy || !status} variant={status?.available ? "outline" : "default"} onClick={() => void act(async () => { await bridge.setEnabled(!status!.available); await reload(); setFeedback(status!.available ? "本地接口已关闭，客户端需重新授权才能连接。" : "本地接口已开启。可稍后选择客户端与站点范围。" ); })}>{status?.available ? "关闭本地接口并撤销连接" : "开启本地接口"}</Button>
      {status?.directory ? <p className="meta-line">本地工具目录：{status.directory}</p> : null}
      <h4>本地 CLI / MCP 授权</h4>
      <label>客户端名称<input aria-label="本地客户端名称" value={clientId} onChange={event => setClientId(event.target.value)} /></label><label><input type="checkbox" checked={allowInbox} onChange={event => setAllowInbox(event.target.checked)} />允许读取入箱原文和预览捕获（工具可能把内容交给模型）</label><label><input type="checkbox" checked={allowWrites} onChange={event => setAllowWrites(event.target.checked)} />允许本地处理与确认捕获（不含外部发送或提交）</label>
      <Button disabled={busy || !status?.available || status.clients?.some(client => client.clientId === clientId)} onClick={() => void act(async () => { await bridge.grant({ clientId, operations }); await reload(); setFeedback(`已授权 ${clientId}；凭据仅保存在本机私有目录，不显示密钥。`); })}>确认所选客户端权限</Button>
      <details><summary>浏览器接入</summary><div className="grid gap-3"><p>先开启本地接口，再授予浏览器预览与待审核权限。浏览器扩展及原生桥接仍需安装；接口开启或权限授予本身不代表浏览器已经连接。</p><p>站点可稍后选择：扩展只读取你明确授权的当前页面选文。发送后可在桌面主动载入待审核内容，确认保存前不会写入入箱，也不会调用 AI。</p><p className="muted">已有同名授权时请先在下面撤销，再重新授予。安装与权限步骤见随项目提供的浏览器扩展使用说明。</p>
      <Button variant="outline" disabled={busy || !status?.available || status.clients?.some(client => client.clientId === "browser-extension")} onClick={() => void act(async () => { await bridge.grant({ clientId: "browser-extension", operations: ["capture.preview", "capture.stage"] }); await reload(); setFeedback("浏览器可预览或送到桌面待审核；仍需逐站授权。不会自动保存或读取聊天。" ); })}>授权浏览器预览与待审核</Button></div></details>
      <ul>{status?.clients?.map(client => <li className="data-row" key={client.clientId}><span>{client.clientId} · {client.scopes.length} 项固定操作</span><Button size="xs" variant="outline" disabled={busy} onClick={() => void act(async () => { await bridge.revoke(client.clientId); await reload(); })}>撤销客户端</Button></li>)}</ul>
    </div>
    <div className="panel-card"><h3>导出日历文件</h3><p className="muted">只导出你勾选的事项；未知时间不会形成日程，文件导出不代表持续订阅。</p>{hub?.items.map(item => <label className="data-row" key={item.id}><span>{item.label}</span><input type="checkbox" checked={exportIds.includes(item.id)} onChange={event => setExportIds(ids => event.target.checked ? [...ids, item.id] : ids.filter(id => id !== item.id))} /></label>)}<Button disabled={busy || exportIds.length === 0} onClick={() => void act(async () => { const result = await bridge.exportCalendar(exportIds); setFeedback(result.canceled ? "已取消导出" : `导出 ${result.eventCount} 条日程。${result.warnings.join(" ")}`); })}>选择位置并导出 ICS</Button></div>
  </section>;
};
