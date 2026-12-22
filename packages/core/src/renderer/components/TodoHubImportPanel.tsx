import { useEffect, useMemo, useRef, useState } from "react";
import type { HubInboxState } from "../../../../shared/src/hubInbox";
import type { TodoHubBridge, TodoHubConnectionState, TodoHubPreview, TodoHubPreviewRow } from "../../shared/hubTodoHubBridge";
import { Button } from "./ui/button";

type Props = { bridge?: TodoHubBridge; accountId: string | null; disabled?: boolean; onImported: (state: HubInboxState) => void };
type Filter = "open" | "all" | "done" | "ignored" | "imported";
type RequestKind = "configure" | "preview" | "import" | "disconnect" | "disconnect-preview" | null;
const PAGE_SIZE = 20;
const sourceNames: Record<string, string> = { dingtalk: "钉钉", wechat: "微信", qq: "QQ", fixture: "合成数据" };
const sourceStatus = (status: TodoHubPreviewRow["status"]): string => ({ open: "待确认", done: "todohub已标完成", ignored: "todohub已忽略" })[status];

/** Explicit, one-way, account-bound import from the existing local TodoHub candidate store. */
export const TodoHubImportPanel = ({ bridge, accountId, disabled = false, onImported }: Props): JSX.Element | null => {
  const epoch = useRef(0);
  const busyRef = useRef(false);
  const requestKind = useRef<RequestKind>(null);
  const currentAccount = useRef(accountId);
  currentAccount.current = accountId;
  const [connection, setConnection] = useState<TodoHubConnectionState | null>(null);
  const [executablePath, setExecutablePath] = useState("");
  const [databasePath, setDatabasePath] = useState("");
  const [preview, setPreview] = useState<TodoHubPreview | null>(null);
  const [filter, setFilter] = useState<Filter>("open");
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const request = ++epoch.current;
    busyRef.current = false;
    requestKind.current = null;
    setBusy(false);
    setConnection(null);
    setPreview(null);
    setSelected(new Set());
    setFilter("open");
    setPage(0);
    setError(null);
    setNotice(null);
    setExecutablePath("");
    setDatabasePath("");
    if (!bridge || !accountId) return;

    let active = true;
    setBusy(true);
    void bridge.load().then(value => {
      if (!active || epoch.current !== request || currentAccount.current !== accountId) return;
      if (value.accountId !== accountId) throw new Error("ACCOUNT_CHANGED");
      setConnection(value);
      setExecutablePath(value.connection?.executablePath ?? value.suggestedPaths.executablePath);
      setDatabasePath(value.connection?.databasePath ?? value.suggestedPaths.databasePath);
    }).catch(cause => {
      if (active && epoch.current === request) setError(cause instanceof Error ? cause.message : "无法读取本地 TodoHub 配置。");
    }).finally(() => {
      if (active && epoch.current === request) { busyRef.current = false; setBusy(false); }
    });
    return () => { active = false; };
  }, [bridge, accountId]);

  const configuredPaths = !!connection
    && connection.accountId === accountId
    && executablePath === connection.connection?.executablePath
    && databasePath === connection.connection?.databasePath;
  const visibleRows = useMemo(() => (preview?.rows ?? []).filter(row => {
    if (filter === "all") return true;
    if (filter === "imported") return row.imported;
    if (filter === "open") return row.status === "open" && !row.imported;
    return row.status === filter;
  }), [filter, preview]);
  const pageCount = Math.max(1, Math.ceil(visibleRows.length / PAGE_SIZE));
  const visiblePage = Math.min(page, pageCount - 1);
  const pageRows = visibleRows.slice(visiblePage * PAGE_SIZE, (visiblePage + 1) * PAGE_SIZE);
  const selectedKeys = [...selected].filter(key => visibleRows.some(row => row.key === key && row.canImport && !row.imported && row.status === "open"));
  const saveConnection = async (expectedAccountId: string, request: number): Promise<void> => {
    const value = await bridge!.configure({ executablePath: executablePath.trim(), databasePath: databasePath.trim(), expectedAccountId });
    if (currentAccount.current !== expectedAccountId || epoch.current !== request) return;
    if (value.accountId !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
    setConnection(value); setExecutablePath(value.connection?.executablePath ?? executablePath.trim());
    setDatabasePath(value.connection?.databasePath ?? databasePath.trim()); setPreview(null); setSelected(new Set());
    setNotice("连接已保存，点击读取候选预览查看本地消息。");
  };

  const run = async (kind: Exclude<RequestKind, "disconnect-preview" | null>, action: (expectedAccountId: string, request: number) => Promise<void>): Promise<void> => {
    if (busyRef.current || disabled || !bridge || !accountId) return;
    busyRef.current = true;
    requestKind.current = kind;
    setBusy(true);
    setError(null);
    setNotice(null);
    const request = epoch.current;
    const expectedAccountId = accountId;
    try {
      await action(expectedAccountId, request);
    } catch (cause) {
      if (request === epoch.current && currentAccount.current === expectedAccountId) setError(cause instanceof Error ? cause.message : "本地 TodoHub 操作失败。");
    } finally {
      if (request === epoch.current && currentAccount.current === expectedAccountId) { busyRef.current = false; requestKind.current = null; setBusy(false); }
    }
  };

  const disconnectDuringPreview = async (): Promise<void> => {
    if (!bridge || !accountId || disabled || !busyRef.current || requestKind.current !== "preview") return;
    const expectedAccountId = accountId;
    const request = ++epoch.current;
    requestKind.current = "disconnect-preview";
    setError(null);
    setNotice(null);
    try {
      const value = await bridge.disconnect({ expectedAccountId });
      if (epoch.current !== request || currentAccount.current !== expectedAccountId) return;
      if (value.accountId !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
      setConnection(value);
      setExecutablePath(value.suggestedPaths.executablePath);
      setDatabasePath(value.suggestedPaths.databasePath);
      setPreview(null); setSelected(new Set()); setFilter("open"); setPage(0);
      setNotice("连接已断开；已导入入箱记录保留，之后不会自动重新出现为新候选。");
    } catch (cause) {
      if (epoch.current === request && currentAccount.current === expectedAccountId) setError(cause instanceof Error ? cause.message : "断开本地 TodoHub 连接失败。");
    } finally {
      if (epoch.current === request && currentAccount.current === expectedAccountId) {
        busyRef.current = false; requestKind.current = null; setBusy(false);
      }
    }
  };

  if (!bridge) return null;

  return <section className="panel-card grid gap-3" aria-labelledby="todohub-import-title">
    <div>
      <h3 id="todohub-import-title">本地聊天候选（TodoHub）</h3>
      <p className="muted">钉钉、微信、QQ 的本地候选。读取预览后选择导入，不启动消息扫描。</p>
    </div>
    {!accountId ? <p role="status" className="muted">等待当前 CampusOS 账号。</p> : null}
    {error ? <p role="alert" className="panel-error">{error}</p> : null}
    {notice ? <p role="status" className="muted">{notice}</p> : null}
    {connection ? <div className="todohub-connection-summary grid gap-2">
      <strong>{connection.connection ? "本地候选库已连接" : connection.suggestedAvailable ? "已找到本地 TodoHub" : "连接已有的 TodoHub 候选库"}</strong>
      <span className="meta-line" style={{ overflowWrap: "anywhere" }}>{connection.connection?.databasePath ?? connection.suggestedPaths.databasePath}</span>
      {!connection.connection && connection.suggestedAvailable && executablePath === connection.suggestedPaths.executablePath && databasePath === connection.suggestedPaths.databasePath ? <Button className="justify-self-start" disabled={busy || disabled || !accountId} onClick={() => void run("configure", saveConnection)}>连接本地 TodoHub</Button> : null}
      {!connection.connection && !connection.suggestedAvailable ? <p className="muted">在连接设置中核对命令和数据库路径。</p> : null}
    </div> : null}

    <details>
      <summary>本地连接设置{!connection?.connection ? " · 未配置" : configuredPaths ? " · 已配置" : " · 修改未保存"}</summary>
      <div className="grid gap-3" style={{ marginTop: 12 }}>
        <label>todohub 命令路径<input aria-label="todohub 命令路径" value={executablePath} disabled={busy || disabled} onChange={event => {
          setExecutablePath(event.target.value); setPreview(null); setSelected(new Set());
        }} placeholder={connection?.suggestedPaths.executablePath ?? "todohub 命令的绝对路径"} /></label>
        <label>todohub 候选库路径<input aria-label="todohub 候选库路径" value={databasePath} disabled={busy || disabled} onChange={event => {
          setDatabasePath(event.target.value); setPreview(null); setSelected(new Set());
        }} placeholder={connection?.suggestedPaths.databasePath ?? "todohub.db 的绝对路径"} /></label>
        <div className="settings-actions">
          <Button disabled={busy || disabled || !accountId || !executablePath.trim() || !databasePath.trim()} onClick={() => void run("configure", saveConnection)}>保存连接</Button>
          <Button variant="outline" disabled={disabled || !accountId || !connection?.connection || (busy && requestKind.current !== "preview")} onClick={() => { if (busy) void disconnectDuringPreview(); else void run("disconnect", async (expectedAccountId, request) => {
            const value = await bridge.disconnect({ expectedAccountId });
            if (currentAccount.current !== expectedAccountId || epoch.current !== request) return;
            if (value.accountId !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
            setConnection(value);
            setExecutablePath(value.suggestedPaths.executablePath); setDatabasePath(value.suggestedPaths.databasePath);
            setPreview(null); setSelected(new Set()); setFilter("open"); setPage(0);
            setNotice("连接已断开；已导入入箱记录保留，之后不会自动重新出现为新候选。");
          }); }}>断开连接</Button>
        </div>
      </div>
    </details>

    {connection?.connection ? <div className="flex flex-wrap items-center gap-3">
      <Button disabled={busy || disabled || !accountId || !configuredPaths} onClick={() => void run("preview", async (expectedAccountId, request) => {
        setPreview(null); setSelected(new Set()); setPage(0);
        const value = await bridge.preview({ expectedAccountId });
        if (currentAccount.current !== expectedAccountId || epoch.current !== request) return;
        if (value.accountId !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
        setPreview(value);
      })}>读取候选预览</Button>
      {preview ? <label>显示<select aria-label="TodoHub来源状态筛选" value={filter} disabled={busy || disabled} onChange={event => { setFilter(event.target.value as Filter); setPage(0); setSelected(new Set()); }}><option value="open">待导入</option><option value="imported">已导入</option><option value="all">全部来源状态</option><option value="done">上游已完成</option><option value="ignored">上游已忽略</option></select></label> : null}
    </div> : null}

    {preview ? <>
      <p className="meta-line">{visibleRows.length} 项 · 共 {preview.rows.length} 项 · 读取于 {new Date(preview.generatedAt).toLocaleString("zh-CN")}</p>
      {pageRows.length === 0 ? <p className="muted">此筛选下没有来源条目。</p> : <ul className="data-list" aria-label="TodoHub候选列表" style={{ maxHeight: 480, overflowY: "auto" }}>
        {pageRows.map(row => {
          const selectable = row.canImport && !row.imported && row.status === "open";
          return <li key={row.key} className="data-row" style={{ alignItems: "flex-start" }}>
            <div style={{ minWidth: 0, flex: 1, overflowWrap: "anywhere" }}>
              <label style={{ display: "flex", gap: 8, alignItems: "flex-start" }}>
                <input type="checkbox" aria-label={`选择候选：${row.summary}`} disabled={busy || disabled || !selectable}
                  checked={selected.has(row.key)} onChange={event => setSelected(current => {
                    const next = new Set(current);
                    if (event.target.checked) next.add(row.key); else next.delete(row.key);
                    return next;
                  })} />
                <span><strong>{row.summary}</strong><br />{sourceNames[row.source] ?? `其他来源（${row.source}）`} · {row.chatName || "未命名会话"}{row.sender ? ` · ${row.sender}` : ""}</span>
              </label>
              {row.excerpt ? <p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{row.excerpt}</p> : <p className="muted">上游没有保存原文片段，本条不能直接导入。</p>}
              <span className="meta-line">{row.status === "open" && row.needsConfirm ? "来源仍需确认" : sourceStatus(row.status)} · 消息时间 {row.messageAt}</span>
              {row.rawDeadline ? <p className="muted">todohub 推测时间：{row.rawDeadline} · 精度/时区未验证，不会设成 CampusOS 提醒</p> : null}
              {row.media ? <p className="muted">附件：{row.media.fileName || row.media.kind}</p> : null}
              {row.media?.localPath || row.reasons.length ? <details>
                <summary>来源详情</summary>
                {row.media?.localPath ? <p className="muted" style={{ overflowWrap: "anywhere" }}>本地附件路径（不打开文件）：{row.media.localPath}</p> : null}
                <p className="meta-line">规则分 {row.score}{row.reasons.length ? ` · 匹配依据：${row.reasons.join("、")}` : ""}</p>
              </details> : null}
              {row.imported ? <p className="muted">已导入入箱{row.changedSinceImport ? " · 来源有新版本，请核对；不会覆盖你的编辑" : ""}</p> : null}
              {!row.imported && row.blockedReason ? <p className="muted">暂不能导入：{row.blockedReason}</p> : null}
            </div>
          </li>;
        })}
      </ul>}
      <div className="settings-actions">
        <Button variant="outline" disabled={busy || page <= 0} onClick={() => setPage(value => Math.max(0, value - 1))}>上一页</Button>
        <span className="meta-line">第 {visiblePage + 1} / {pageCount} 页</span>
        <Button variant="outline" disabled={busy || visiblePage + 1 >= pageCount} onClick={() => setPage(value => Math.min(pageCount - 1, value + 1))}>下一页</Button>
        <Button disabled={busy || disabled || !selectedKeys.length} onClick={() => void run("import", async (expectedAccountId, request) => {
          const currentPreview = preview;
          if (!currentPreview || currentPreview.accountId !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
          const result = await bridge.importSelected({ expectedAccountId, previewId: currentPreview.id, keys: selectedKeys });
          if (currentAccount.current !== expectedAccountId || epoch.current !== request) return;
          if (result.state.accountId !== expectedAccountId) throw new Error("ACCOUNT_CHANGED");
          onImported(result.state);
          setPreview(null); setSelected(new Set()); setFilter("open"); setPage(0);
          setNotice(`已导入 ${result.imported} 条候选；已存在或不可导入 ${result.skipped} 条。请在下方入箱记录中核对，再逐项确认加入正式待办。`);
        })}>确认导入入箱（{selectedKeys.length}）</Button>
      </div>
    </> : null}
  </section>;
};
