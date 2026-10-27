type SupportedSource = "zdbk" | "pta";
type PopupResponse = { ok: boolean; code?: string; preview?: unknown; staged?: { staged: true; id: string; expiresAt: string } };
type Tab = { id?: number; url?: string };
type ExtensionApi = {
  runtime: { sendMessage(message: unknown): Promise<PopupResponse> };
  tabs: { query(query: { active: true; currentWindow: true }): Promise<Tab[]> };
  permissions: {
    request(details: { origins: string[] }): Promise<boolean>;
    remove(details: { origins: string[] }): Promise<boolean>;
  };
};
declare const chrome: ExtensionApi;
export {};

const statusNode = document.querySelector<HTMLParagraphElement>("#status")!;
const sourceControl = document.querySelector<HTMLSelectElement>("#source")!;
const source = (): SupportedSource => sourceControl.value as SupportedSource;

async function activeTab(): Promise<{ tabId: number; origin: string }> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!Number.isInteger(tab?.id) || typeof tab.url !== "string") throw new Error("NO_ACTIVE_TAB");
  const page = new URL(tab.url);
  if (page.protocol !== "https:" || page.username || page.password || page.port) throw new Error("UNSUPPORTED_PAGE");
  return { tabId: tab.id as number, origin: page.origin };
}

document.querySelector<HTMLButtonElement>("#authorize")!.addEventListener("click", async () => {
  try {
    const { origin } = await activeTab();
    const granted = await chrome.permissions.request({ origins: [`${origin}/*`] });
    if (!granted) throw new Error("PERMISSION_DENIED");
    const response = await chrome.runtime.sendMessage({ type: "site.grant", source: source(), origin });
    if (!response.ok) throw new Error(response.code ?? "PERMISSION_ERROR");
    statusNode.textContent = `Authorized ${source()} at ${origin}`;
  } catch (error) {
    statusNode.textContent = error instanceof Error ? error.message : "PERMISSION_ERROR";
  }
});

document.querySelector<HTMLButtonElement>("#revoke")!.addEventListener("click", async () => {
  try {
    const { origin } = await activeTab();
    const response = await chrome.runtime.sendMessage({ type: "site.revoke", source: source(), origin });
    if (!response.ok) throw new Error(response.code ?? "PERMISSION_ERROR");
    statusNode.textContent = `Revoked ${source()} at ${origin}`;
  } catch (error) {
    statusNode.textContent = error instanceof Error ? error.message : "PERMISSION_ERROR";
  }
});

document.querySelector<HTMLButtonElement>("#capture")!.addEventListener("click", async () => {
  try {
    const { tabId } = await activeTab();
    const response = await chrome.runtime.sendMessage({ type: "capture.selected", source: source(), tabId });
    if (!response.ok) throw new Error(response.code ?? "CAPTURE_FAILED");
    statusNode.textContent = "Preview only; nothing was committed.";
    const previewNode = document.querySelector<HTMLPreElement>("#preview")!;
    const previewText = JSON.stringify(response.preview ?? null, null, 2);
    previewNode.textContent = previewText.length > 8000 ? `${previewText.slice(0, 8000)}…` : previewText;
  } catch (error) {
    statusNode.textContent = error instanceof Error ? error.message : "CAPTURE_FAILED";
  }
});

document.querySelector<HTMLButtonElement>("#stage")!.addEventListener("click", async () => {
  try {
    const { tabId } = await activeTab();
    const response = await chrome.runtime.sendMessage({ type: "capture.stage-selected", source: source(), tabId });
    if (!response.ok) throw new Error(response.code ?? "CAPTURE_FAILED");
    if (!response.staged || response.staged.staged !== true || typeof response.staged.id !== "string" ||
        typeof response.staged.expiresAt !== "string") throw new Error("INVALID_STAGE_RESPONSE");
    statusNode.textContent = `已发送到桌面待审核，有效期至 ${response.staged.expiresAt}`;
    document.querySelector<HTMLPreElement>("#preview")!.textContent = JSON.stringify({ id: response.staged.id, expiresAt: response.staged.expiresAt }, null, 2);
  } catch (error) {
    statusNode.textContent = error instanceof Error && error.message === "PENDING_CAPTURE_EXISTS"
      ? "桌面已有待审核内容，请先载入或忽略，再发送下一段。"
      : error instanceof Error ? error.message : "CAPTURE_FAILED";
  }
});

document.querySelector<HTMLButtonElement>("#inspect-site")!.addEventListener("click", async () => {
  await captureSite("capture.site-preview");
});

document.querySelector<HTMLButtonElement>("#stage-site")!.addEventListener("click", async () => {
  await captureSite("capture.site-stage");
});

async function captureSite(type: "capture.site-preview" | "capture.site-stage") {
  try {
    const { tabId } = await activeTab();
    const response = await chrome.runtime.sendMessage({ type, source: source(), tabId });
    if (!response.ok) throw new Error(response.code ?? "CAPTURE_FAILED");
    const previewNode = document.querySelector<HTMLPreElement>("#preview")!;
    if (type === "capture.site-preview") {
      statusNode.textContent = "当前页元数据预览完成；尚未保存。";
      const previewText = JSON.stringify(response.preview ?? null, null, 2);
      previewNode.textContent = previewText.length > 8000 ? `${previewText.slice(0, 8000)}…` : previewText;
      return;
    }
    if (!response.staged || response.staged.staged !== true || typeof response.staged.id !== "string" ||
        typeof response.staged.expiresAt !== "string") throw new Error("INVALID_STAGE_RESPONSE");
    statusNode.textContent = `页面元数据已发送到桌面待审核，有效期至 ${response.staged.expiresAt}`;
    previewNode.textContent = JSON.stringify({ id: response.staged.id, expiresAt: response.staged.expiresAt }, null, 2);
  } catch (error) {
    statusNode.textContent = error instanceof Error && error.message === "PENDING_CAPTURE_EXISTS"
      ? "桌面已有待审核内容，请先载入或忽略，再发送页面元数据。"
      : error instanceof Error ? error.message : "CAPTURE_FAILED";
  }
}
