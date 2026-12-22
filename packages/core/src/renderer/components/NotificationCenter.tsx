import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ExternalLink } from "lucide-react";
import type { NotificationActionTarget, NotificationRecord } from "../../shared/notificationBridge";
import { Button } from "../components/ui/button";

type NotificationFilter = "all" | "unread" | "read" | "feed" | "handled";
const INITIAL_NOTIFICATION_LIMIT = 12;

const relativeTime = (value: string): string => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const minutes = Math.floor((Date.now() - date.getTime()) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "昨天";
  if (days < 7) return `${days} 天前`;
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
};

const exactTime = (value: string): string => {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false
  }).format(date);
};

const dispatchNavigation = (target: string | NotificationActionTarget): void => {
  window.dispatchEvent(new CustomEvent("campusos:navigate", { detail: target }));
};

interface NotificationGroup {
  id: string;
  label: string | null;
  records: NotificationRecord[];
}

export const NotificationCenter = (): JSX.Element | null => {
  const bridge = window.campusos?.notifications;
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState<NotificationRecord[]>([]);
  const [filter, setFilter] = useState<NotificationFilter>("unread");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [previewedFeed, setPreviewedFeed] = useState<NotificationRecord | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_NOTIFICATION_LIMIT);
  const [announcement, setAnnouncement] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const openChanged = useCallback((next: boolean): void => {
    setOpen(next);
    if (!next) {
      setFilter("unread");
      setSelecting(false);
      setSelected(new Set());
      setPreviewedFeed(null);
      setExpandedGroups(new Set());
      setVisibleLimit(INITIAL_NOTIFICATION_LIMIT);
    }
  }, []);

  const load = async (): Promise<void> => {
    if (bridge) setRecords(await bridge.load());
  };

  useEffect(() => {
    if (!bridge) return undefined;
    void load();
    return bridge.subscribe(() => void load());
  }, [bridge]);

  useEffect(() => {
    if (!open) return undefined;
    const close = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      openChanged(false);
      requestAnimationFrame(() => triggerRef.current?.focus());
    };
    const outside = (event: PointerEvent): void => {
      if (rootRef.current?.contains(event.target as Node)) return;
      openChanged(false);
    };
    window.addEventListener("keydown", close);
    window.addEventListener("pointerdown", outside);
    return () => {
      window.removeEventListener("keydown", close);
      window.removeEventListener("pointerdown", outside);
    };
  }, [open, openChanged]);

  const unreadCount = useMemo(() => records.filter((record) => record.state === "unread").length, [records]);
  const visible = useMemo(() => records.filter((record) => {
    if (record.state === "expired") return false;
    if (filter === "all") return record.state === "unread" || record.state === "read";
    if (filter === "unread") return record.state === "unread";
    if (filter === "read") return record.state === "read";
    if (filter === "handled") return record.state === "handled";
    return record.source === "campus-feed" && (record.state === "unread" || record.state === "read");
  }).sort((left, right) => {
    const byState = Number(right.state === "unread") - Number(left.state === "unread");
    return byState || Date.parse(right.createdAt) - Date.parse(left.createdAt) || right.id.localeCompare(left.id);
  }), [filter, records]);
  const displayed = useMemo(() => visible.slice(0, visibleLimit), [visible, visibleLimit]);

  const groups = useMemo(() => {
    const result: NotificationGroup[] = [];
    const byId = new Map<string, NotificationGroup>();
    for (const record of displayed) {
      const grouped = record.source === "campus-feed" && record.groupId;
      const id = grouped ? record.groupId! : `single:${record.id}`;
      let group = byId.get(id);
      if (!group) {
        group = { id, label: grouped ? record.sourceLabel ?? "校园资讯" : null, records: [] };
        byId.set(id, group);
        result.push(group);
      }
      group.records.push(record);
    }
    return result;
  }, [displayed]);

  const toggleSelection = (id: string): void => setSelected((current) => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const previewFeed = async (record: NotificationRecord): Promise<void> => {
    if (!bridge) return;
    if (record.state === "unread") {
      const updated = await bridge.markRead(record.id);
      setRecords(updated);
      setPreviewedFeed(updated.find((candidate) => candidate.id === record.id) ?? { ...record, state: "read" });
      setAnnouncement(`已读：${record.title}`);
    } else {
      setPreviewedFeed(record);
    }
  };

  const handleClick = async (record: NotificationRecord): Promise<void> => {
    if (!bridge) return;
    if (selecting) return toggleSelection(record.id);
    if (record.source === "campus-feed") return previewFeed(record);
    if (record.actionTarget) {
      dispatchNavigation(record.actionTarget);
      openChanged(false);
    }
    if (record.state === "unread") setRecords(await bridge.markRead(record.id));
  };

  const openDetail = async (record: NotificationRecord): Promise<void> => {
    if (!bridge || !record.actionTarget) return;
    dispatchNavigation(record.actionTarget);
    setRecords(await bridge.markHandled(record.id));
    setAnnouncement(`已处理：${record.title}`);
    openChanged(false);
  };

  const ignore = async (record: NotificationRecord): Promise<void> => {
    if (!bridge) return;
    setRecords(await bridge.markHandled(record.id));
    setPreviewedFeed(null);
    setAnnouncement(`已忽略：${record.title}`);
  };

  const batch = async (state: "read" | "unread" | "handled"): Promise<void> => {
    const ids = [...selected].filter((id) => visible.some((record) => record.id === id));
    if (!bridge || ids.length === 0) return;
    setRecords(await bridge.batchMark(ids, state));
    setSelected(new Set());
  };

  const renderItem = (record: NotificationRecord): JSX.Element => {
    const feed = record.source === "campus-feed";
    return (
      <article className={`notification-item is-${record.state}${selecting && selected.has(record.id) ? " is-selected" : ""}`}>
        {selecting ? (
          <label className="notification-check">
            <input type="checkbox" checked={selected.has(record.id)} onChange={() => toggleSelection(record.id)} aria-label={`选择通知：${record.title}`} />
          </label>
        ) : null}
        <div className="notification-content">
          <button
            type="button"
            className="notification-summary"
            onClick={() => void handleClick(record)}
          >
            <strong>{record.title}</strong>
            <time title={exactTime(record.publishedAt ?? record.createdAt)}>{relativeTime(record.publishedAt ?? record.createdAt)}</time>
            <span className={feed ? "is-clamped" : undefined}>{record.body}</span>
          </button>
        </div>
      </article>
    );
  };

  if (!bridge) return null;

  return (
    <div className="notification-center" ref={rootRef}>
      <button
        ref={triggerRef}
        className="notification-trigger"
        type="button"
        aria-label="通知中心"
        aria-controls="notification-center-popover"
        aria-expanded={open}
        onClick={() => openChanged(!open)}
      >
        通知{unreadCount > 0 ? <span className="notification-badge">{unreadCount > 99 ? "99+" : unreadCount}</span> : null}
      </button>
      {open ? (
        <section id="notification-center-popover" className="notification-popover" role="dialog" aria-modal="false" aria-labelledby="notification-center-title">
          <header>
            <strong id="notification-center-title">通知中心</strong>
            <div className="notification-header-actions">
              {selecting ? (
                <>
                  <Button variant="ghost" type="button" disabled={selected.size === 0} onClick={() => void batch("read")}>批量已读</Button>
                  <Button variant="ghost" type="button" disabled={selected.size === 0} onClick={() => void batch("unread")}>批量未读</Button>
                  <Button variant="ghost" type="button" disabled={selected.size === 0} onClick={() => void batch("handled")}>批量处理</Button>
                  <Button variant="ghost" type="button" onClick={() => { setSelecting(false); setSelected(new Set()); }}>完成</Button>
                </>
              ) : (
                <>
                  <Button variant="ghost" type="button" onClick={() => void bridge.markAllRead().then(setRecords)}>全部已读</Button>
                  <Button variant="ghost" type="button" onClick={() => setSelecting(true)}>多选</Button>
                  <Button variant="ghost" type="button" onClick={() => void bridge.clearAll().then(setRecords)}>全部处理</Button>
                </>
              )}
            </div>
          </header>
          <nav className="notification-filters" aria-label="通知筛选">
            {(["all", "unread", "read", "feed", "handled"] as const).map((option) => (
              <button key={option} type="button" className={filter === option ? "is-active" : undefined} aria-pressed={filter === option} onClick={() => {
                setFilter(option);
                setSelected(new Set());
                setSelecting(false);
                setPreviewedFeed(null);
                setVisibleLimit(INITIAL_NOTIFICATION_LIMIT);
              }}>
                {option === "all" ? "全部" : option === "unread" ? "未读" : option === "read" ? "已读" : option === "feed" ? "校园资讯" : "已处理"}
              </button>
            ))}
          </nav>
          {previewedFeed ? (
            <section className="notification-preview" id="notification-detail-preview" aria-label={`资讯详情：${previewedFeed.title}`}>
              <header><strong>{previewedFeed.title}</strong><time title={exactTime(previewedFeed.publishedAt ?? previewedFeed.createdAt)}>{relativeTime(previewedFeed.publishedAt ?? previewedFeed.createdAt)}</time></header>
              <p>{previewedFeed.body}</p>
              <div className="notification-detail">
                <span className="notification-source">{previewedFeed.sourceLabel ?? "校园资讯"}</span>
                <div className="notification-detail-actions">
                  {previewedFeed.actionTarget ? <Button size="sm" type="button" onClick={() => void openDetail(previewedFeed)}><ExternalLink aria-hidden="true" />查看详情</Button> : null}
                  <Button size="sm" variant="ghost" type="button" onClick={() => void ignore(previewedFeed)}>忽略</Button>
                  <Button size="sm" variant="ghost" type="button" onClick={() => setPreviewedFeed(null)}>收起</Button>
                </div>
              </div>
            </section>
          ) : null}
          {groups.length === 0 ? (
            <p className="quiet-empty-state">{filter === "unread" ? "没有未读通知" : filter === "handled" ? "没有已处理通知" : "暂无通知"}</p>
          ) : (
            <ul className="notification-list">
              {groups.map((group) => {
                const belongsToGroup = (record: NotificationRecord): boolean =>
                  group.label !== null
                    ? record.source === "campus-feed" && record.groupId === group.id
                    : record.id === group.id.slice("single:".length);
                const completeGroup = visible.filter(belongsToGroup);
                const grouped = group.label !== null && completeGroup.length > 1;
                const groupOpen = expandedGroups.has(group.id);
                const unread = completeGroup.filter((record) => record.state === "unread").length;
                const read = completeGroup.filter((record) => record.state === "read").length;
                return (
                  <li key={group.id}>
                    {grouped ? (
                      <section className="notification-group">
                        <button type="button" className="notification-group-toggle" aria-expanded={groupOpen} aria-controls={`notification-group-${group.id}`} onClick={() => setExpandedGroups((current) => {
                          const next = new Set(current);
                          if (next.has(group.id)) next.delete(group.id); else next.add(group.id);
                          return next;
                        })}>
                          <span><strong>{group.label}</strong><small>{[
                            unread > 0 ? `未读 ${unread} 条` : "",
                            read > 0 ? `已读 ${read} 条` : ""
                          ].filter(Boolean).join(" · ")}</small></span>
                          <ChevronDown className={groupOpen ? "is-open" : undefined} aria-hidden="true" />
                        </button>
                        {groupOpen ? <ul id={`notification-group-${group.id}`}>{group.records.map((record) => <li key={record.id}>{renderItem(record)}</li>)}</ul> : null}
                      </section>
                    ) : renderItem(group.records[0])}
                  </li>
                );
              })}
            </ul>
          )}
          {visible.length > displayed.length ? (
            <Button type="button" variant="ghost" onClick={() => setVisibleLimit((limit) => limit + INITIAL_NOTIFICATION_LIMIT)}>
              加载更多（还有 {visible.length - displayed.length} 条）
            </Button>
          ) : null}
          <p className="sr-only" aria-live="polite">{announcement}</p>
        </section>
      ) : null}
    </div>
  );
};
