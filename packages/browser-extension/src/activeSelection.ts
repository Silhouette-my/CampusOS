import type { PageCaptureRequest, SupportedSource } from "./protocol.js";

export interface SelectionDocument {
  readonly location: { readonly origin: string; readonly pathname: string };
  readonly title: string;
  getSelection(): { toString(): string } | null;
}

/** Call only from an explicit browser action; reads the selected text and page identity only. */
export function captureActiveSelection(
  document: SelectionDocument,
  source: SupportedSource,
  observedAt = new Date().toISOString(),
  action?: "preview" | "stage"
): PageCaptureRequest {
  const text = document.getSelection()?.toString().trim() ?? "";
  if (text.length === 0) throw new Error("NO_SELECTION");
  if (text.length > 8192) throw new Error("SELECTION_TOO_LARGE");
  return {
    schemaVersion: 1,
    type: "page.capture",
    source,
    observedAt,
    page: {
      origin: document.location.origin,
      pathname: document.location.pathname,
      title: document.title.slice(0, 256)
    },
    records: [{ kind: "selection", text }],
    ...(action !== undefined ? { action } : {})
  };
}
