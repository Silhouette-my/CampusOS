import { captureActiveSelection } from "./activeSelection.js";
import type { CaptureService } from "./serviceWorker.js";
import { validateCapture, type SiteSnapshot, type SupportedSource } from "./protocol.js";
import type { SiteDomSnapshot } from "./adapters/domSnapshot.js";

export interface ActiveTabApi {
  getActiveTab(): Promise<{ readonly id: number; readonly url: string }>;
  readSelection(tabId: number): Promise<{
    readonly text: string;
    readonly origin: string;
    readonly pathname: string;
    readonly title: string;
    readonly frameId: number;
  }>;
}

export interface ActiveSiteTabApi {
  getActiveTab(): Promise<{ readonly id: number; readonly url: string }>;
  readSiteSnapshot(tabId: number, source: SupportedSource): Promise<{
    readonly origin: string;
    readonly pathname: string;
    readonly title: string;
    readonly frameId: number;
    readonly snapshot: SiteDomSnapshot;
  }>;
}

/** Invoke only from a browser action click. `activeTab` limits access to the user-selected tab. */
export async function captureSelectionFromActiveTab(
  api: ActiveTabApi,
  service: CaptureService,
  source: SupportedSource,
  action: "preview" | "stage" = "preview"
): Promise<{ ok: true; preview?: unknown; staged?: { readonly staged: true; readonly id: string; readonly expiresAt: string } } | { ok: false; code: string }> {
  const tab = await api.getActiveTab();
  const pageUrl = new URL(tab.url);
  if (!(await service.isAuthorized(source, pageUrl.origin))) {
    return { ok: false, code: "PERMISSION_REQUIRED" };
  }
  const selected = await api.readSelection(tab.id);
  if (selected.frameId !== 0 || selected.origin !== pageUrl.origin || selected.pathname !== pageUrl.pathname) {
    return { ok: false, code: "SENDER_MISMATCH" };
  }
  const currentTab = await api.getActiveTab();
  const currentPageUrl = new URL(currentTab.url);
  if (currentTab.id !== tab.id || currentPageUrl.href !== pageUrl.href || currentPageUrl.origin !== selected.origin || currentPageUrl.pathname !== selected.pathname) {
    return { ok: false, code: "SENDER_MISMATCH" };
  }
  const request = captureActiveSelection({
    location: { origin: selected.origin, pathname: selected.pathname },
    title: selected.title,
    getSelection: () => ({ toString: () => selected.text })
  }, source, new Date().toISOString(), action === "stage" ? "stage" : undefined);
  return service.captureFromContentScript(request, {
    tab: { id: currentTab.id, url: currentTab.url },
    frameId: 0,
    url: currentTab.url
  });
}

/** Reads only recognized visible metadata from the explicitly selected active page. */
export async function captureSiteSnapshotFromActiveTab(
  api: ActiveSiteTabApi,
  service: CaptureService,
  source: SupportedSource,
  action: "preview" | "stage" = "preview"
): Promise<{ ok: true; preview?: unknown; staged?: { readonly staged: true; readonly id: string; readonly expiresAt: string } } | { ok: false; code: string }> {
  const tab = await api.getActiveTab();
  const pageUrl = new URL(tab.url);
  if (pageUrl.protocol !== "https:" || pageUrl.username || pageUrl.password || pageUrl.port) return { ok: false, code: "UNSUPPORTED_PAGE" };
  if (!(await service.isAuthorized(source, pageUrl.origin))) return { ok: false, code: "PERMISSION_REQUIRED" };
  const selected = await api.readSiteSnapshot(tab.id, source);
  if (selected.frameId !== 0 || selected.origin !== pageUrl.origin || selected.pathname !== pageUrl.pathname) return { ok: false, code: "SENDER_MISMATCH" };
  const currentTab = await api.getActiveTab();
  const currentUrl = new URL(currentTab.url);
  if (currentTab.id !== tab.id || currentUrl.href !== pageUrl.href || currentUrl.origin !== selected.origin || currentUrl.pathname !== selected.pathname) return { ok: false, code: "SENDER_MISMATCH" };
  if ((source === "zdbk" && selected.snapshot.kind !== "zdbk.applications.v1") ||
      (source === "pta" && selected.snapshot.kind !== "pta.assignments.v1")) return { ok: false, code: "SITE_SOURCE_MISMATCH" };
  const snapshot = selected.snapshot as SiteSnapshot;
  const summary = source === "zdbk"
    ? `zdbk 当前页申请状态（${snapshot.kind}）：${"applications" in snapshot ? snapshot.applications.length : 0} 条；仅含页面可见字段。`
    : `PTA 当前页作业元数据（${snapshot.kind}）：${"assignments" in snapshot ? snapshot.assignments.length : 0} 条；不含答案或代码。`;
  try {
    const request = validateCapture({
      schemaVersion: 1,
      type: "page.capture",
      source,
      observedAt: snapshot.observedAt,
      page: { origin: selected.origin, pathname: selected.pathname, title: selected.title.slice(0, 256) },
      records: [{ kind: "selection", text: summary }],
      siteSnapshot: snapshot,
      action: action === "stage" ? "stage" : "preview"
    });
    const response = await service.captureFromContentScript(request, {
      tab: { id: currentTab.id, url: currentTab.url }, frameId: 0, url: currentTab.url
    });
    return response;
  } catch (error) {
    return { ok: false, code: error instanceof Error ? error.message : "INVALID_SITE_SNAPSHOT" };
  }
}
