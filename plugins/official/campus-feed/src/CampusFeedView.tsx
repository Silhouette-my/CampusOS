import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CalendarClock,
  Check,
  ChevronDown,
  ExternalLink,
  Plus,
  RefreshCw,
  Rss,
  X
} from "lucide-react";
import { toast } from "sonner";
import type { CampusFeedScheduleCandidate, CampusFeedSnapshot, FeedItemRecord, FeedSourceDescriptor, PluginComponentProps } from "@campusos/shared";
import { extractMeetingNumber } from "@campusos/shared";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader, PageTabs } from "@/components/ui/page-header";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { Toaster } from "@/components/ui/sonner";
import { CampusFeedAiSettings } from "./CampusFeedAiSettings";
import { CampusFeedOnboarding } from "./CampusFeedOnboarding";
import { CampusFeedSubscriptions } from "./CampusFeedSubscriptions";

type FeedTab = "feed" | "sources" | "settings";

const formatTime = (value: string | null): string => {
  if (!value) return "时间未知";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间未知";
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff >= 0 && diff < 60 * 60 * 1000) return "刚刚";
  if (diff >= 0 && diff < 24 * 60 * 60 * 1000) return `${Math.max(1, Math.floor(diff / (60 * 60 * 1000)))} 小时前`;
  const parts = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Shanghai" }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value ?? "";
  const month = parts.find((part) => part.type === "month")?.value ?? "";
  const day = parts.find((part) => part.type === "day")?.value ?? "";
  return `${year}年${month}月${day}日`;
};

const formatLastRefresh = (value: string): string =>
  new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Shanghai" }).format(new Date(value));

const formatCandidateTime = (value: string | null): string => {
  if (!value) return "时间待定";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "时间待定";
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: "Asia/Shanghai"
  }).format(date);
};

let globalFeedSnapshotCache: CampusFeedSnapshot | null = null;

export const resetCampusFeedSnapshotCache = (): void => {
  globalFeedSnapshotCache = null;
};

export const CampusFeedView = (props: PluginComponentProps): JSX.Element => {
  const feed = props.campusFeed;
  const [tab, setTab] = useState<FeedTab>("feed");
  const [snapshot, setSnapshot] = useState<CampusFeedSnapshot | null>(() => globalFeedSnapshotCache);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  const [reading, setReading] = useState(() => Boolean(feed) && !globalFeedSnapshotCache);
  const [readError, setReadError] = useState<string | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState<Set<string>>(new Set());
  const [extractingId, setExtractingId] = useState<string | null>(null);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [scheduleCandidates, setScheduleCandidates] = useState<CampusFeedScheduleCandidate[]>([]);
  const [importing, setImporting] = useState(false);
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<FeedSourceDescriptor["category"] | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [viewMode, setViewMode] = useState<"grouped" | "all">("grouped");
  const [collapsedSources, setCollapsedSources] = useState<Set<string>>(new Set());
  const [highlightedItemId, setHighlightedItemId] = useState<string | null>(null);
  const [navigationIds, setNavigationIds] = useState<Set<string> | null>(null);
  const [navigationItems, setNavigationItems] = useState<FeedItemRecord[]>([]);
  const [navigationLoading, setNavigationLoading] = useState(false);
  const [navigationIsBatch, setNavigationIsBatch] = useState(false);
  const [keywordDraft, setKeywordDraft] = useState("");
  const [notificationStatus, setNotificationStatus] = useState<string | null>(null);
  const [savingNotifications, setSavingNotifications] = useState(false);
  const focusedIndexRef = useRef(0);
  const busyRef = useRef(false);
  const handledNavigationRef = useRef<string | null>(null);

  const updateSnapshot = useCallback((next: CampusFeedSnapshot | null): void => {
    globalFeedSnapshotCache = next;
    setSnapshot(next);
  }, []);

  const refreshAll = useCallback(async (): Promise<void> => {
    if (!feed || busyRef.current) return;
    busyRef.current = true;
    setRefreshing((current) => new Set(current).add("*"));
    try {
      await feed.refreshAll();
      updateSnapshot(await feed.getSnapshot());
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "刷新失败。");
    } finally {
      busyRef.current = false;
      setRefreshing(new Set());
    }
  }, [feed, updateSnapshot]);

  const refreshSource = useCallback(async (sourceId: string): Promise<void> => {
    if (!feed) return;
    setRefreshing((current) => new Set(current).add(sourceId));
    try {
      await feed.refreshSource(sourceId);
      updateSnapshot(await feed.getSnapshot());
    } catch (cause) {
      toast.error("刷新失败", { description: cause instanceof Error ? cause.message : "该信息源暂时不可用。" });
    } finally {
      setRefreshing((current) => {
        const next = new Set(current);
        next.delete(sourceId);
        return next;
      });
    }
  }, [feed, updateSnapshot]);

  useEffect(() => {
    if (!feed) return;
    let active = true;
    if (!globalFeedSnapshotCache) {
      setReading(true);
    }
    setReadError(null);
    void feed.getSnapshot().then((next) => {
      if (active) { updateSnapshot(next); setError(null); setReadError(null); }
    }).catch((cause) => {
      if (active) {
        const message = cause instanceof Error ? cause.message : "无法读取校园资讯。";
        setReadError(message);
        setError(message);
      }
    }).finally(() => { if (active) setReading(false); });
    const unsubscribe = feed.subscribe((next) => {
      if (active) { updateSnapshot(next); setReadError(null); setError(null); setReading(false); }
    });
    return () => { active = false; unsubscribe(); };
  }, [feed, readAttempt, updateSnapshot]);

  const openOriginal = useCallback((item: FeedItemRecord): void => {
    if (!feed) return;
    void feed.markRead([item.id])
      .then(() => feed.openExternal(item.url))
      .catch((cause) =>
        toast.error("无法打开原文", { description: cause instanceof Error ? cause.message : "链接未通过本地安全检查。" })
      );
  }, [feed]);

  const markAllRead = useCallback(async (): Promise<void> => {
    if (!feed || !snapshot) return;
    const activeIds = new Set(snapshot.sources.filter((source) => source.enabled).map((source) => source.id));
    const unread = snapshot.items
      .filter((item) => activeIds.has(item.sourceId) && item.state === "new")
      .map((item) => item.id);
    if (unread.length === 0) return;
    try { await feed.markRead(unread); } catch (cause) {
      toast.error("操作失败", { description: cause instanceof Error ? cause.message : "无法更新已读状态。" });
    }
  }, [feed, snapshot]);

  const markSourceRead = async (source: FeedSourceDescriptor): Promise<void> => {
    if (!feed || !snapshot) return;
    const unread = snapshot.items
      .filter((item) => item.sourceId === source.id && item.state === "new")
      .map((item) => item.id);
    if (unread.length === 0) return;
    try { await feed.markRead(unread); } catch (cause) {
      toast.error("操作失败", { description: cause instanceof Error ? cause.message : "无法更新已读状态。" });
    }
  };

  const toggleSourceCollapse = (sourceId: string): void => {
    setCollapsedSources((current) => {
      const next = new Set(current);
      if (next.has(sourceId)) next.delete(sourceId); else next.add(sourceId);
      return next;
    });
  };

  const sourceNameOf = (sourceId: string): string =>
    sources.find((source) => source.id === sourceId)?.name ?? sourceId;

  const saveKeywords = async (keywords: string[]): Promise<void> => {
    if (!feed || savingNotifications) return;
    setSavingNotifications(true);
    setNotificationStatus("保存中…");
    try {
      const saved = await feed.saveNotificationSettings({ keywords });
      setSnapshot((current) => current ? { ...current, notificationSettings: saved } : current);
      setNotificationStatus("已保存");
    } catch (cause) {
      setNotificationStatus("保存失败");
      toast.error("保存失败", { description: cause instanceof Error ? cause.message : "无法保存通知关键词。" });
    } finally {
      setSavingNotifications(false);
    }
  };

  const addKeyword = (): void => {
    const keyword = keywordDraft.trim();
    if (!keyword) return;
    const keywords = snapshot?.notificationSettings?.keywords ?? [];
    if (keywords.some((entry) => entry.toLocaleLowerCase("en-US") === keyword.toLocaleLowerCase("en-US"))) {
      setKeywordDraft("");
      setNotificationStatus("关键词已存在");
      return;
    }
    setKeywordDraft("");
    void saveKeywords([...keywords, keyword]);
  };

  const extractItem = async (item: FeedItemRecord): Promise<void> => {
    if (!feed || extractingId) return;
    setExtractingId(item.id);
    try {
      const candidates = await feed.extractScheduleCandidates([item.id]);
      setScheduleCandidates(candidates);
      setScheduleOpen(true);
    } catch (cause) {
      toast.error("AI 处理失败", { description: cause instanceof Error ? cause.message : "请先在「设置」中配置校园资讯的 AI 连接。" });
    } finally {
      setExtractingId(null);
    }
  };

  const importCandidates = async (): Promise<void> => {
    if (!feed || importing) return;
    setImporting(true);
    try {
      const result = await feed.createScheduleTasks(scheduleCandidates);
      const parts = [`已加入日程 ${result.created} 条`];
      if (result.deduplicated > 0) parts.push(`${result.deduplicated} 条已存在`);
      toast.success(parts.join("，"), { description: "可以在「日程」中查看和编辑。" });
      setScheduleOpen(false);
    } catch (cause) {
      toast.error("加入日程失败", { description: cause instanceof Error ? cause.message : "无法保存日程条目。" });
    } finally {
      setImporting(false);
    }
  };

  const sources = snapshot?.sources ?? [];
  const enabledSources = sources.filter((source) => source.enabled);
  const enabledSourceIds = new Set(enabledSources.map((source) => source.id));
  // Paused subscriptions retain their local history for lossless restore, but
  // hidden rows must not affect visible unread counts or bulk read actions.
  const items = (snapshot?.items ?? []).filter((item) => enabledSourceIds.has(item.sourceId));
  const notificationKeywords = snapshot?.notificationSettings?.keywords ?? [];
  const unreadCount = items.filter((item) => item.state === "new").length;
  const loading = refreshing.has("*");

  const unreadOfSource = (sourceId: string): number =>
    items.filter((item) => item.sourceId === sourceId && item.state === "new").length;
  const unreadSources = enabledSources.filter((source) => unreadOfSource(source.id) > 0);
  const orderedSources = unreadSources.concat(enabledSources.filter((source) => unreadOfSource(source.id) === 0));
  const allTags = [...new Set(enabledSources.flatMap((source) => source.tags))];

  const matchesSource = (source: FeedSourceDescriptor): boolean =>
    (selectedSourceId === null || source.id === selectedSourceId) &&
    (selectedCategory === null || source.category === selectedCategory) &&
    (selectedTag === null || source.tags.includes(selectedTag));
  const navigationSourceIds = new Set(navigationItems.map(item => item.sourceId));
  const visibleSources = navigationIds
    ? (snapshot?.catalog ?? sources).filter(source => navigationSourceIds.has(source.id)).map(source => sources.find(s=>s.id===source.id) ?? source)
    : enabledSources.filter(matchesSource);
  const visibleSourceIds = new Set(visibleSources.map((source) => source.id));
  const sourceFilteredItems = onlyUnread
    ? items.filter((item) => item.state === "new" && visibleSourceIds.has(item.sourceId))
    : items.filter((item) => visibleSourceIds.has(item.sourceId));
  const visibleItems = navigationIds
    ? navigationItems
    : sourceFilteredItems;
  const hasDisplayFilter = selectedSourceId !== null || selectedCategory !== null || selectedTag !== null || onlyUnread;
  const hasFilter = hasDisplayFilter || navigationIds !== null;
  const hasFilters = enabledSources.length > 1 || allTags.length > 0;
  // Display order (and keyboard navigation order): globally-sorted in "all" mode, source-by-source in "grouped".
  const orderedItems = viewMode === "all"
    ? visibleItems
    : visibleSources.flatMap((source) => visibleItems.filter((item) => item.sourceId === source.id));

  useEffect(() => {
    const target = props.navigationTarget;
    if (
      !feed || target?.viewId !== "campus-feed" || (!target.entityId && !target.entityIds?.length) ||
      handledNavigationRef.current === target.requestId
    ) return;
    const targetIds = target.entityId ? [target.entityId] : target.entityIds ?? [];
    handledNavigationRef.current = target.requestId;
    let active = true;
    setNavigationIds(null);
    setNavigationItems([]);
    setNavigationIsBatch(false);
    setHighlightedItemId(null);
    setNavigationLoading(true);
    void feed.getItems(targetIds).then(matched => {
      if (!active) return;
      if (!matched.length) {
        toast.error("这条历史资讯已不存在。");
        return;
      }
      const item = matched[0];
    setTab("feed");
    setSelectedSourceId(null);
    setSelectedCategory(null);
    setSelectedTag(null);
    setOnlyUnread(false);
    setViewMode("grouped");
    setNavigationIds(new Set(matched.map(entry=>entry.id)));
    setNavigationItems(matched.map(entry=>target.entityId ? { ...entry, state: "read" } : entry));
    setCollapsedSources(current => new Set([...current].filter(id=>!matched.some(entry=>entry.sourceId===id))));
    setNavigationIsBatch(!target.entityId);
    setHighlightedItemId(item.id);
    if (target.entityId) void feed.markRead([item.id]).catch(() => toast.error("未能保存已读状态。"));
    requestAnimationFrame(() => {
      document.querySelector(`[data-feed-item-id="${item.id}"]`)?.scrollIntoView({ block: "center" });
    });
    }).catch(() => { if (active) toast.error("无法读取历史资讯，请重新搜索后打开。"); })
      .finally(() => { if (active) setNavigationLoading(false); });
    return () => {
      active = false;
      handledNavigationRef.current = null;
    };
  }, [feed, props.navigationTarget]);
  const resetFilters = (): void => {
    setNavigationItems([]); setHighlightedItemId(null);
    setSelectedSourceId(null); setSelectedCategory(null); setSelectedTag(null); setOnlyUnread(false); setNavigationIds(null); setNavigationIsBatch(false);
  };

  const scrollToFocused = (): void => {
    const el = document.querySelector(`[data-feed-index="${focusedIndexRef.current}"]`);
    el?.scrollIntoView({ block: "center" });
  };

  useEffect(() => {
    if (tab !== "feed" || !feed || preferencesOpen || scheduleOpen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.isContentEditable || target?.closest("input, textarea, select, button, a, [role='combobox'], [role='switch'], [role='tab'], [contenteditable='true'], [role='dialog']")) return;
      if (document.querySelector("[role='dialog']")) return;
      if (orderedItems.length === 0) return;
      if (event.key === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        focusedIndexRef.current = Math.min(focusedIndexRef.current + 1, orderedItems.length - 1);
        scrollToFocused();
      } else if (event.key === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        focusedIndexRef.current = Math.max(focusedIndexRef.current - 1, 0);
        scrollToFocused();
      } else if (event.key === "o") {
        event.preventDefault();
        const item = orderedItems[focusedIndexRef.current];
        if (item) openOriginal(item);
      } else if (event.key === "m") {
        event.preventDefault();
        const item = orderedItems[focusedIndexRef.current];
        if (item && item.state === "new") void feed.markRead([item.id]);
      } else if (event.key.toLowerCase() === "a") {
        event.preventDefault();
        void markAllRead();
      } else if (event.key === "Enter") {
        const item = orderedItems[focusedIndexRef.current];
        if (item) openOriginal(item);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab, feed, orderedItems, markAllRead, openOriginal, preferencesOpen, scheduleOpen]);

  if (feed && snapshot && preferencesOpen) {
    return <CampusFeedOnboarding catalog={snapshot.catalog ?? snapshot.sources} initialProfile={snapshot.preferences?.profile}
      initialSelected={snapshot.preferences?.onboarding === "pending" ? undefined : snapshot.sources.map((source) => source.id)}
      initialDisabled={snapshot.preferences?.onboarding === "pending" ? undefined : snapshot.sources.filter((source) => !source.enabled).map((source) => source.id)}
      onCancel={() => setPreferencesOpen(false)}
      onSave={async (input) => { updateSnapshot(await feed.savePreferences(input)); setPreferencesOpen(false); }} />;
  }

  const failedSources = Object.entries(snapshot?.health ?? {}).filter(([id, health]) => enabledSources.some((source) => source.id === id) && !["ok", "empty"].includes(health.status));

  return (
    <section className="page-shell campus-feed-page pb-10">
      <PageHeader
        title="校园资讯"
        tabs={
          <PageTabs
            label="校园资讯视图"
            value={tab}
            onChange={setTab}
            items={[{ id: "feed", label: "资讯" }, { id: "sources", label: "订阅" }, { id: "settings", label: "设置" }]}
          />
        }
      />

      {tab === "feed" && snapshot?.preferences?.onboarding === "pending" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-primary/5 px-4 py-2.5">
          <p className="text-sm text-foreground">按学院和兴趣挑选信息源，推送会更准。</p>
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => setPreferencesOpen(true)}>选择学院与兴趣</Button>
            <Button size="sm" variant="ghost" onClick={async () => {
              if (feed) {
                const next = await feed.savePreferences({
                  profile: snapshot?.preferences?.profile ?? { identity: null, college: null, interests: [] },
                  selectedSourceIds: snapshot?.sources.map((source) => source.id) ?? [],
                  skip: true
                });
                updateSnapshot(next);
              }
            }}>关闭</Button>
          </div>
        </div>
      )}
      {tab === "feed" && snapshot?.preferences?.onboarding === "existing" && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4"><p className="text-sm text-muted-foreground">已有订阅已保留。选择身份和兴趣，可以找到更多相关官网。</p><Button size="sm" variant="outline" onClick={() => setPreferencesOpen(true)}>完善偏好</Button></div>}
      {failedSources.length > 0 && <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3" role="status"><p className="text-sm text-muted-foreground">{failedSources.length} 个来源暂未更新，仍可阅读缓存。</p><Button variant="ghost" size="sm" onClick={() => setTab("sources")}>管理订阅</Button></div>}

      {!feed ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertTitle>桥接不可用</AlertTitle>
          <AlertDescription>校园资讯桥接不可用，请重启 CampusOS。</AlertDescription>
        </Alert>
      ) : !snapshot && reading ? (
        <div className="space-y-5" role="status" aria-live="polite">
          <p className="text-sm text-muted-foreground">正在读取校园资讯…</p>
          {[0, 1, 2].map((index) => <div key={index} className="space-y-2" aria-hidden="true"><Skeleton className="h-5 w-2/3" /><Skeleton className="h-4 w-1/3" /></div>)}
        </div>
      ) : !snapshot && readError ? (
        <Alert variant="destructive">
          <AlertCircle className="size-4" aria-hidden="true" />
          <AlertTitle>资讯读取失败</AlertTitle>
          <AlertDescription className="flex flex-wrap items-center gap-3">
            <span>{readError}</span>
            <Button size="sm" variant="outline" onClick={() => setReadAttempt((attempt) => attempt + 1)}>重试读取</Button>
          </AlertDescription>
        </Alert>
      ) : tab === "settings" ? (
        <div className="settings-panel">
          <section className="settings-section" aria-labelledby="feed-notification-heading">
            <header className="settings-section-heading">
              <div>
                <h2 id="feed-notification-heading">资讯通知</h2>
                <p className="mt-1 text-xs leading-5 text-muted-foreground">关键词匹配标题和摘要；留空时提醒所有新资讯。</p>
              </div>
              <span className="text-xs text-muted-foreground" role="status" aria-live="polite">{notificationStatus}</span>
            </header>
            <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(event) => { event.preventDefault(); addKeyword(); }}>
              <label htmlFor="feed-notification-keyword" className="sr-only">通知关键词</label>
              <input
                id="feed-notification-keyword"
                value={keywordDraft}
                onChange={(event) => setKeywordDraft(event.target.value)}
                maxLength={40}
                placeholder="例如：奖学金、交换、讲座"
                className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Button type="submit" variant="outline" disabled={savingNotifications || !keywordDraft.trim()}><Plus className="size-4" aria-hidden="true" />添加关键词</Button>
            </form>
            {notificationKeywords.length > 0 ? (
              <div className="flex flex-wrap gap-2" aria-label="已设置的通知关键词">
                {notificationKeywords.map((keyword) => (
                  <Badge key={keyword.toLocaleLowerCase("en-US")} variant="secondary" className="gap-1 py-1 pl-2.5 pr-1">
                    {keyword}
                    <button type="button" className="rounded-sm p-1 hover:bg-background/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => void saveKeywords(notificationKeywords.filter((entry) => entry !== keyword))} disabled={savingNotifications} aria-label={`移除关键词 ${keyword}`}>
                      <X className="size-3" aria-hidden="true" />
                    </button>
                  </Badge>
                ))}
              </div>
            ) : <p className="text-xs leading-5 text-muted-foreground">当前未筛选关键词，所有开启通知的来源都会提醒。</p>}
          </section>
          <section className="settings-section" aria-labelledby="feed-interval-heading">
            <header className="settings-section-heading"><h2 id="feed-interval-heading">刷新频率</h2></header>
            {sources.length === 0 ? <p className="text-sm text-muted-foreground">还没有订阅任何信息源。</p> : (
              <div className="divide-y divide-border/60">
                {sources.map((source) => (
                  <div key={source.id} className="flex items-center justify-between gap-4 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium leading-6">{source.name}</p>
                      <p className="text-xs leading-5 text-muted-foreground">间隔 {source.intervalMinutes} 分钟</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {[30, 60, 180, 720].map((minutes) => (
                        <Button
                          key={minutes}
                          size="sm"
                          variant={source.intervalMinutes === minutes ? "default" : "outline"}
                          onClick={() => void feed.updateSource(source.id, { intervalMinutes: minutes }).catch((cause) => toast.error("操作失败", { description: cause instanceof Error ? cause.message : "无法更新间隔。" }))}
                        >
                          {minutes < 60 ? `${minutes}分` : `${minutes / 60}时`}
                        </Button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>
          <section className="settings-section" aria-labelledby="feed-ai-heading">
            <header className="settings-section-heading"><h2 id="feed-ai-heading">AI 处理</h2></header>
            <CampusFeedAiSettings feed={feed} />
          </section>
        </div>
      ) : tab === "sources" ? (
        <div className="settings-panel">{snapshot && <CampusFeedSubscriptions snapshot={snapshot} feed={feed} onPreferences={() => setPreferencesOpen(true)} />}</div>
      ) : (
        <div className="space-y-6">
          <div className="flex flex-col gap-3 pb-1 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-semibold leading-8">最新通知</h2>
                {unreadCount > 0 ? <Badge variant="secondary">{unreadCount} 条未读</Badge> : null}
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {sources.length === 0 ? "尚未配置订阅源" : Object.keys(snapshot?.lastRefresh ?? {}).length > 0 ? `上次更新 ${formatLastRefresh(Object.values(snapshot!.lastRefresh).sort().at(-1)!)}` : "尚未抓取，点击刷新开始"}
              </p>
            </div>
            <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto">
              <div className="flex gap-1 rounded-lg border border-border bg-muted/60 p-1" role="group" aria-label="视图方式">
                <Button size="sm" variant={viewMode === "grouped" ? "default" : "ghost"} onClick={() => setViewMode("grouped")}>按源</Button>
                <Button size="sm" variant={viewMode === "all" ? "default" : "ghost"} onClick={() => setViewMode("all")}>时间流</Button>
              </div>
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                <Switch checked={onlyUnread} onCheckedChange={setOnlyUnread} aria-label="只看未读" />
                只看未读
              </label>
              {unreadCount > 0 ? <Button variant="outline" onClick={() => void markAllRead()} className="w-full sm:w-auto"><Check className="size-4" aria-hidden="true" />全部已读</Button> : null}
              <Button onClick={() => void refreshAll()} disabled={loading} className="w-full sm:w-auto"><RefreshCw className={loading ? "animate-spin" : undefined} aria-hidden="true" />{loading ? "刷新中" : "刷新全部"}</Button>
            </div>
          </div>

          {hasFilters ? (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" role="group" aria-label="资讯筛选">
              <div className="col-span-2 min-w-0 space-y-1.5 sm:col-span-1">
                <label htmlFor="feed-source-filter" className="text-sm text-muted-foreground">来源</label>
                <select id="feed-source-filter" className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={selectedSourceId ?? ""} onChange={(event) => setSelectedSourceId(event.target.value || null)}>
                  <option value="">全部来源</option>
                  {orderedSources.map((source) => <option key={source.id} value={source.id}>{source.name}{unreadOfSource(source.id) > 0 ? ` · ${unreadOfSource(source.id)} 条未读` : ""}</option>)}
                </select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <label htmlFor="feed-category-filter" className="text-sm text-muted-foreground">分类</label>
                <select id="feed-category-filter" className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={selectedCategory ?? ""} onChange={(event) => { setSelectedCategory(event.target.value as FeedSourceDescriptor["category"] || null); setSelectedTag(null); }}>
                  <option value="">全部分类</option><option value="general">全校</option><option value="college">学院</option>
                </select>
              </div>
              <div className="min-w-0 space-y-1.5">
                <label htmlFor="feed-tag-filter" className="text-sm text-muted-foreground">标签</label>
                <select id="feed-tag-filter" className="h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" value={selectedTag ?? ""} onChange={(event) => { setSelectedTag(event.target.value || null); setSelectedCategory(null); }}>
                  <option value="">全部标签</option>{allTags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
                </select>
              </div>
              {hasDisplayFilter ? <Button size="sm" variant="ghost" className="col-span-2 justify-self-start sm:col-span-3" onClick={resetFilters}>清除筛选</Button> : null}
            </div>
          ) : null}

          {navigationIds ? (
            <Alert>
              <AlertTitle>{navigationIsBatch ? "本次提醒的资讯" : "已定位历史资讯"}</AlertTitle>
              <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
                <span>{navigationIsBatch ? `正在查看本次批量提醒中的 ${visibleItems.length} 条资讯。` : "来源下仅展示此次定位的条目。"}</span>
                <Button size="sm" variant="outline" onClick={resetFilters}>返回每源最近 50 条</Button>
              </AlertDescription>
            </Alert>
          ) : null}

          {error ? <Alert variant="destructive"><AlertCircle className="size-4" aria-hidden="true" /><AlertTitle>部分信息源没有更新</AlertTitle><AlertDescription className="flex flex-wrap items-center gap-3"><span>{error}</span><Button size="sm" variant="outline" onClick={() => { setError(null); void refreshAll(); }}>重试</Button></AlertDescription></Alert> : null}

          {navigationLoading ? <p role="status">正在读取历史资讯…</p> : null}
          {sources.length === 0 && !navigationIds ? (
            <div className="flex flex-col items-center gap-4 px-6 py-16 text-center">
              <div className="flex size-12 items-center justify-center rounded-full bg-primary/10 text-primary"><Rss className="size-5" aria-hidden="true" /></div>
              <div>
                <h2 className="font-semibold leading-7">还没有订阅信息源</h2>
                <p className="mt-1 max-w-md text-sm leading-6 text-muted-foreground">选择你关心的官网和栏目，资讯就会出现在这里。</p>
              </div>
              <Button onClick={() => setTab("sources")}>发现信息源</Button>
            </div>
          ) : loading && visibleItems.length === 0 ? (
            <div className="space-y-4" role="status" aria-live="polite">
              {[0, 1, 2].map((index) => <div key={index} className="space-y-2"><Skeleton className="h-5 w-2/3" /><Skeleton className="h-4 w-1/3" /></div>)}
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-14 text-center text-sm text-muted-foreground">
              <p>{hasFilter ? "没有符合当前筛选项的内容。" : "该订阅源暂无新内容。"}</p>
              {hasFilter ? <Button size="sm" variant="outline" onClick={resetFilters}>清除筛选</Button> : null}
            </div>
          ) : (
            <div>
              {viewMode === "all" ? (
                <div className="divide-y divide-border/60">
                  {orderedItems.map((item, index) => (
                    <article key={item.id} data-feed-index={index} data-feed-item-id={item.id} className={`py-4 ${item.state === "new" ? "bg-primary/[0.03]" : ""} ${highlightedItemId === item.id ? "ring-2 ring-primary/40 ring-offset-4" : ""}`}>
                      <div className="flex flex-col items-start gap-3 lg:flex-row lg:justify-between">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2 text-xs leading-5 text-muted-foreground">
                            <span className="font-medium text-foreground/70">{sourceNameOf(item.sourceId)}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatTime(item.publishedAt)}</span>
                            {item.state === "new" ? <Badge variant="default" className="px-1.5 py-0 text-[10px]">新</Badge> : null}
                          </div>
                          <h3 className="mt-1 text-base font-semibold leading-7 text-foreground">{item.title}</h3>
                          {item.summary ? <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">{item.summary}</p> : null}
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                          <Button size="sm" variant="outline" onClick={() => void extractItem(item)} disabled={extractingId !== null} title="AI 提取时间信息后加入日程"><CalendarClock className={extractingId === item.id ? "animate-pulse" : undefined} aria-hidden="true" />转为日程</Button>
                          <Button size="sm" variant="outline" onClick={() => openOriginal(item)}><ExternalLink className="size-3.5" aria-hidden="true" />阅读原文</Button>
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                visibleSources.map((source) => {
                  const sourceItems = orderedItems.filter((item) => item.sourceId === source.id);
                  if (sourceItems.length === 0) return null;
                  const sourceUnread = unreadOfSource(source.id);
                  const collapsed = collapsedSources.has(source.id);
                  return (
                    <section key={source.id} aria-labelledby={`feed-source-${source.id}-heading`} className="pt-5 pb-2">
                      <div className="flex items-center justify-between gap-3">
                        <button type="button" onClick={() => toggleSourceCollapse(source.id)} className="flex min-w-0 items-center gap-2 text-left" aria-expanded={!collapsed}>
                          <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform ${collapsed ? "-rotate-90" : ""}`} aria-hidden="true" />
                          <span className="min-w-0">
                            <span id={`feed-source-${source.id}-heading`} className="block text-lg font-semibold leading-7">{source.name}</span>
                            <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{sourceItems.length} 条通知{sourceUnread > 0 ? ` · ${sourceUnread} 条未读` : ""}</span>
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-2">
                          {sourceUnread > 0 ? <Button size="sm" variant="outline" onClick={() => void markSourceRead(source)}><Check className="size-3.5" aria-hidden="true" />全部已读</Button> : null}
                          <Button size="sm" variant="ghost" onClick={() => void refreshSource(source.id)} disabled={refreshing.has(source.id)} aria-label={`刷新 ${source.name}`}><RefreshCw className={refreshing.has(source.id) ? "animate-spin" : undefined} aria-hidden="true" /></Button>
                        </div>
                      </div>
                      {!collapsed ? (
                        <div className="divide-y divide-border/60">
                          {sourceItems.map((item) => (
                            <article key={item.id} data-feed-index={orderedItems.indexOf(item)} data-feed-item-id={item.id} className={`py-4 ${item.state === "new" ? "bg-primary/[0.03]" : ""} ${highlightedItemId === item.id ? "ring-2 ring-primary/40 ring-offset-4" : ""}`}>
                              <div className="flex flex-col items-start gap-3 lg:flex-row lg:justify-between">
                                <div className="min-w-0">
                                  <h3 className="text-base font-semibold leading-7 text-foreground">{item.title}</h3>
                                  <div className="mt-1 flex flex-wrap items-center gap-2 text-xs leading-5 text-muted-foreground">
                                    <span>{formatTime(item.publishedAt)}</span>
                                    {item.state === "new" ? <Badge variant="default" className="px-1.5 py-0 text-[10px]">新</Badge> : null}
                                  </div>
                                  {item.summary ? <p className="mt-2 max-w-3xl text-sm leading-6 text-muted-foreground">{item.summary}</p> : null}
                                </div>
                                <div className="flex shrink-0 items-center gap-2">
                                  <Button size="sm" variant="outline" onClick={() => void extractItem(item)} disabled={extractingId !== null} title="AI 提取时间信息后加入日程"><CalendarClock className={extractingId === item.id ? "animate-pulse" : undefined} aria-hidden="true" />转为日程</Button>
                                  <Button size="sm" variant="outline" onClick={() => openOriginal(item)}><ExternalLink className="size-3.5" aria-hidden="true" />阅读原文</Button>
                                </div>
                              </div>
                            </article>
                          ))}
                        </div>
                      ) : null}
                    </section>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      <Dialog open={scheduleOpen} onOpenChange={setScheduleOpen}>
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><CalendarClock className="size-4" aria-hidden="true" />AI 提取的日程</DialogTitle>
            <DialogDescription>以下事件由 AI 从通知中提取，确认后加入「日程」。</DialogDescription>
          </DialogHeader>
          {scheduleCandidates.length === 0 ? (
            <p className="py-6 text-center text-sm leading-6 text-muted-foreground">这条通知里没有识别到明确时间的事件，没有可加入的日程。</p>
          ) : (
            <div className="divide-y divide-border/60">
              {scheduleCandidates.map((candidate, index) => (
                <div key={`${candidate.itemId}-${index}`} className="flex items-start justify-between gap-3 py-3"><div>
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-medium leading-6">{candidate.title}</p>
                    <Badge variant="secondary">{candidate.type === "deadline" ? "截止" : "活动"}</Badge>
                  </div>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {formatCandidateTime(candidate.startAt)}{candidate.endAt ? ` → ${formatCandidateTime(candidate.endAt)}` : ""}
                    {candidate.location ? ` · ${candidate.location}` : ""}
                  </p>
                  {candidate.note ? <p className="mt-1 text-xs leading-5 text-muted-foreground">{candidate.note}</p> : null}
                  {(() => {
                    const meetingNumber = extractMeetingNumber(`${candidate.location ?? ""} ${candidate.note ?? ""} ${candidate.evidence ?? ""}`);
                    return meetingNumber ? (
                      <div className="mt-1.5">
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-6 px-2 text-xs"
                          onClick={() => {
                            void navigator.clipboard.writeText(meetingNumber);
                            toast.success(`已复制会议号：${meetingNumber}`);
                          }}
                        >
                          复制会议号 ({meetingNumber})
                        </Button>
                      </div>
                    ) : null;
                  })()}
                  {candidate.evidence && <blockquote className="mt-2 border-l-2 border-primary pl-3 text-xs leading-6 text-muted-foreground">原文依据：{candidate.evidence}</blockquote>}
                </div><Button size="icon" variant="ghost" aria-label={`移除 ${candidate.title}`} onClick={() => setScheduleCandidates((current) => current.filter((_entry, candidateIndex) => candidateIndex !== index))}><X className="size-4" aria-hidden="true" /></Button></div>
              ))}
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setScheduleOpen(false)}>取消</Button>
            <Button onClick={() => void importCandidates()} disabled={importing || scheduleCandidates.length === 0}><CalendarClock className="size-4" aria-hidden="true" />{importing ? "正在加入" : "加入日程"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Toaster position="top-right" />
    </section>
  );
};
