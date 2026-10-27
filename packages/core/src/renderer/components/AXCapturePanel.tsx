import { useEffect, useRef, useState } from "react";
import type { HubProjection } from "@campusos/shared";
import type { AXApp, AXProbeResult, HubAxBridge } from "../../shared/hubAxBridge";
import { Button } from "./ui/button";

const appNames: Record<AXApp, string> = { dingtalk: "钉钉", wechat: "微信", qq: "QQ", lark: "飞书" };
type Mode = "selection" | "probe";

export const AXCapturePanel = ({ bridge, hub }: { bridge?: HubAxBridge; hub?: HubProjection | null }): JSX.Element => {
  const [status, setStatus] = useState<{ available: boolean; permission: "unknown"; messageListSupport: "unverified" } | null>(null);
  const [app, setApp] = useState<AXApp>("dingtalk");
  const [conversationTitle, setConversationTitle] = useState("");
  const [mode, setMode] = useState<Mode>("selection");
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ id: string; expiresAt: string } | null>(null);
  const [probe, setProbe] = useState<AXProbeResult | null>(null);
  const activeAccount = useRef<string | undefined>(hub?.accountId);
  const inFlight = useRef(false);
  const requestGeneration = useRef(0);
  const mounted = useRef(false);
  activeAccount.current = hub?.accountId;
  const invalidateCurrentRequest = (): void => { requestGeneration.current += 1; };
  useEffect(() => {
    let active = true;
    mounted.current = true;
    setStatus(null);
    if (bridge) void bridge.status().then(value => { if (active) setStatus(value); }).catch(() => { if (active) setStatus({ available: false, permission: "unknown", messageListSupport: "unverified" }); });
    return () => { active = false; mounted.current = false; requestGeneration.current += 1; };
  }, [bridge]);
  useEffect(() => {
    invalidateCurrentRequest();
    setReceipt(null); setProbe(null); setError(null); setAcknowledged(false);
  }, [hub?.accountId]);
  const accountId = hub?.accountId;
  const scopeReady = Boolean(bridge && status?.available && accountId && conversationTitle.trim() === conversationTitle && conversationTitle.trim());
  const perform = async (target: { app: AXApp; conversationTitle: string; mode: Mode; accountId: string }): Promise<void> => {
    if (!bridge || inFlight.current) return;
    inFlight.current = true;
    const generation = requestGeneration.current;
    setBusy(true); setError(null); setReceipt(null); setProbe(null);
    try {
      if (target.mode === "probe") {
        const result = await bridge.probeCurrent({ app: target.app, conversationTitle: target.conversationTitle, expectedAccountId: target.accountId });
        if (mounted.current && requestGeneration.current === generation && activeAccount.current === target.accountId) setProbe(result);
      } else {
        const result = await bridge.captureSelection({ app: target.app, conversationTitle: target.conversationTitle, expectedAccountId: target.accountId });
        if (mounted.current && requestGeneration.current === generation && activeAccount.current === target.accountId) setReceipt({ id: result.id, expiresAt: result.expiresAt });
      }
    } catch (cause) { if (mounted.current && requestGeneration.current === generation && activeAccount.current === target.accountId) setError(cause instanceof Error ? cause.message : "CAPTURE_FAILED"); }
    finally { inFlight.current = false; if (mounted.current) setBusy(false); }
  };
  const resetScope = (): void => { invalidateCurrentRequest(); setAcknowledged(false); setProbe(null); setReceipt(null); setError(null); };
  const setScope = (next: string): void => { resetScope(); setConversationTitle(next); };
  const setSelectedApp = (next: AXApp): void => { resetScope(); setApp(next); };
  const setModeAndCancel = (next: Mode): void => { resetScope(); setMode(next); };
  return <section className="content-section hub-panel" aria-labelledby="ax-capture-title">
    <h2 id="ax-capture-title">桌面辅助功能连接器</h2>
    <p className="page-copy">确认目标应用和窗口标题后，点击按钮会立即执行一次读取或探测，无须切换到该应用。辅助程序只查找所选应用中唯一匹配的、未最小化窗口，并在读取前后核对窗口标题；找不到唯一目标时会停止。探测只检查窗口结构，不验证当前会话标题。不会切换会话、读取其他会话正文、持续监听或自动读取。</p>
    <p role="status">辅助程序：{status?.available ? "可用" : "不可用或尚未连接"}；辅助功能权限：未知（不会自动探测或请求）；真实消息列表适配尚未验证。</p>
    {error ? <p role="alert" className="panel-error">{error}</p> : null}
    <div className="panel-card grid gap-3">
      <label>聊天应用<select aria-label="聊天应用" value={app} onChange={event => setSelectedApp(event.target.value as AXApp)}>{Object.entries(appNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>目标窗口的精确标题（需与所选应用窗口标题完全一致）<input aria-label="目标窗口的精确标题" value={conversationTitle} onChange={event => setScope(event.target.value)} maxLength={256} /></label>
      <label>操作<select aria-label="AX 操作" value={mode} onChange={event => setModeAndCancel(event.target.value as Mode)}><option value="selection">读取当前选择的文字</option><option value="probe">只查看当前窗口结构</option></select></label>
      <p>{mode === "selection" ? "读取目标窗口中辅助功能接口报告的焦点控件选择文字；可能来自输入框，不会将其称为聊天消息，也不保证属于某个会话。若应用没有提供该窗口的选择文字，读取会失败。内容只送入待审核区，需人工检查后才可保存。" : "仅检查目标窗口的辅助功能结构样本（最多64个元素），不代表完整窗口树；不会验证当前会话标题或返回消息正文，只返回元素路径、角色及属性名称。"}</p>
      <label><input type="checkbox" checked={acknowledged} onChange={event => { invalidateCurrentRequest(); setProbe(null); setReceipt(null); setError(null); setAcknowledged(event.target.checked); }} />{mode === "selection" ? "我确认读取所选应用中标题完全匹配的目标窗口里的选择文字；我会检查它的上下文后再保存。" : "我确认只探测所选应用中标题完全匹配的目标窗口，并只查看界面元数据。"}</label>
      <Button disabled={!scopeReady || !acknowledged || busy} onClick={() => { if (accountId) void perform({ app, conversationTitle, mode, accountId }); }}>{busy ? "正在执行…" : mode === "selection" ? "读取目标窗口的选择文字" : "探测目标窗口结构（仅元数据）"}</Button>
      {probe ? <div className="panel-card" aria-label="窗口结构元数据"><strong>仅元数据：结构样本共 {probe.elements.length} 个元素（最多64个）；不代表完整窗口树，未读取正文</strong><pre>{JSON.stringify(probe.elements, null, 2)}</pre></div> : null}
      {receipt ? <div role="status"><strong>选择文字已送入待审核区</strong><p>编号：{receipt.id} · 有效至 {receipt.expiresAt}</p><p>内容尚未保存。请到「主动捕获与入箱」中载入、检查上下文并确认。</p></div> : null}
    </div>
  </section>;
};
