import type { SiteAuthorization } from "./protocol.js";
import { SiteAuthorizer } from "./authorization.js";
import { CaptureService } from "./serviceWorker.js";
import { captureSelectionFromActiveTab, captureSiteSnapshotFromActiveTab } from "./activeTabCapture.js";
import { readSemanticSiteSnapshot, type SiteDomPageCapture } from "./adapters/domSnapshot.js";

const storageKey = "campusosSiteAuthorizations";
const nativeHostName = "com.harrylinner.campusos";

const readAuthorizations = async (): Promise<SiteAuthorization[]> => {
  const result = await chrome.storage.local.get(storageKey);
  const value = result[storageKey];
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is SiteAuthorization => (
    typeof item === "object" && item !== null &&
    ((item as SiteAuthorization).source === "zdbk" || (item as SiteAuthorization).source === "pta") &&
    typeof (item as SiteAuthorization).origin === "string" &&
    typeof (item as SiteAuthorization).grantedAt === "string"
  ));
};

const authorizer = new SiteAuthorizer(chrome.permissions, {
  getAll: readAuthorizations,
  async replace(items) {
    await chrome.storage.local.set({ [storageKey]: items });
  }
});

const capture = new CaptureService(authorizer, {
  async send(message) {
    const response = await chrome.runtime.sendNativeMessage(nativeHostName, message);
    if (typeof response !== "object" || response === null || typeof (response as { ok?: unknown }).ok !== "boolean") {
      return { ok: false, code: "INVALID_HOST_RESPONSE" };
    }
    return response as { ok: boolean; code?: string; preview?: unknown; staged?: { staged: true; id: string; expiresAt: string } };
  }
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (typeof message !== "object" || message === null || !("type" in message)) return false;
  const value = message as Record<string, unknown>;
  if (value.type === "site.grant" || value.type === "site.revoke") {
    void handleSitePermission(value, sender).then(sendResponse, () => sendResponse({ ok: false, code: "PERMISSION_ERROR" }));
    return true;
  }
  if (value.type === "capture.site-preview" || value.type === "capture.site-stage") {
    const action = value.type === "capture.site-stage" ? "stage" : "preview";
    void captureSite(value, sender, action).then(sendResponse, () => sendResponse({ ok: false, code: "CAPTURE_FAILED" }));
    return true;
  }
  if (value.type !== "capture.selected" && value.type !== "capture.stage-selected") return false;
  const action = value.type === "capture.stage-selected" ? "stage" : "preview";
  void captureSelected(value, sender, action).then(sendResponse, () => sendResponse({ ok: false, code: "CAPTURE_FAILED" }));
  return true;
});

async function handleSitePermission(value: Record<string, unknown>, sender: { id?: string; url?: string }) {
  if (!isOwnPopup(sender) || (value.source !== "zdbk" && value.source !== "pta") || typeof value.origin !== "string") {
    return { ok: false, code: "INVALID_SENDER" };
  }
  const url = new URL(value.origin);
  if (url.protocol !== "https:" || url.origin !== value.origin || url.pathname !== "/" || url.username || url.password || url.port) {
    return { ok: false, code: "INVALID_ORIGIN" };
  }
  try {
    if (value.type === "site.grant") await authorizer.recordGranted(value.source, value.origin);
    else await authorizer.revoke(value.source, value.origin);
    return { ok: true };
  } catch {
    return { ok: false, code: "PERMISSION_ERROR" };
  }
}

async function captureSelected(value: Record<string, unknown>, sender: { id?: string; url?: string }, action: "preview" | "stage") {
  if (!isOwnPopup(sender) || !Number.isInteger(value.tabId) || (value.source !== "zdbk" && value.source !== "pta")) {
    return { ok: false, code: "INVALID_SENDER" };
  }
  try {
    return await captureSelectionFromActiveTab({
      async getActiveTab() {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (active?.id !== value.tabId) throw new Error("INVALID_SENDER");
        const tab = await chrome.tabs.get(value.tabId as number);
        if (!Number.isInteger(tab.id) || typeof tab.url !== "string") throw new Error("INVALID_SENDER");
        return { id: tab.id as number, url: tab.url };
      },
      async readSelection(tabId) {
        const [result] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          func: () => ({
            text: window.getSelection()?.toString() ?? "",
            title: document.title,
            origin: window.location.origin,
            pathname: window.location.pathname
          })
        });
        if (
          result?.frameId !== 0 || typeof result.result?.text !== "string" ||
          typeof result.result.origin !== "string" || typeof result.result.pathname !== "string" ||
          typeof result.result.title !== "string"
        ) throw new Error("INVALID_CAPTURE");
        return { ...result.result, frameId: result.frameId };
      }
    }, capture, value.source, action);
  } catch (error) {
    return { ok: false, code: error instanceof Error ? error.message : "CAPTURE_FAILED" };
  }
}

async function captureSite(value: Record<string, unknown>, sender: { id?: string; url?: string }, action: "preview" | "stage") {
  if (!isOwnPopup(sender) || !Number.isInteger(value.tabId) || (value.source !== "zdbk" && value.source !== "pta")) {
    return { ok: false, code: "INVALID_SENDER" };
  }
  try {
    return await captureSiteSnapshotFromActiveTab({
      async getActiveTab() {
        const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (active?.id !== value.tabId) throw new Error("INVALID_SENDER");
        const tab = await chrome.tabs.get(value.tabId as number);
        if (!Number.isInteger(tab.id) || typeof tab.url !== "string") throw new Error("INVALID_SENDER");
        return { id: tab.id as number, url: tab.url };
      },
      async readSiteSnapshot(tabId, source) {
        const [rawResult] = await chrome.scripting.executeScript({
          target: { tabId, frameIds: [0] },
          func: readSemanticSiteSnapshot as unknown as () => ReturnType<typeof readSemanticSiteSnapshot>,
          args: [source]
        } as unknown as Parameters<typeof chrome.scripting.executeScript>[0]);
        const result = rawResult as { frameId: number; result: SiteDomPageCapture } | undefined;
        if (result?.frameId !== 0 || typeof result.result?.origin !== "string" ||
            typeof result.result?.pathname !== "string" || typeof result.result?.title !== "string" ||
            typeof result.result?.snapshot !== "object" || result.result?.snapshot === null) throw new Error("INVALID_CAPTURE");
        return { ...result.result, frameId: 0 };
      }
    }, capture, value.source, action);
  } catch (error) {
    return { ok: false, code: error instanceof Error ? error.message : "CAPTURE_FAILED" };
  }
}

function isOwnPopup(sender: { id?: string; url?: string }): boolean {
  return sender.id === chrome.runtime.id && sender.url === `chrome-extension://${chrome.runtime.id}/popup.html`;
}
