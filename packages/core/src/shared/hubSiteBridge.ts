import type { SiteCapture } from "../../../shared/src/siteCapture";

export type SitePending = { id: string; accountId: string; source: "zdbk" | "pta"; recordCount: number; expiresAt: string };
export type SiteReview = SitePending & { capture: SiteCapture };
export type SavedSiteCapture = { scope: string; capture: SiteCapture };
export interface HubSiteBridge {
  pending: () => Promise<SitePending | null>;
  review: (input: { id: string; expectedAccountId: string }) => Promise<SiteReview>;
  confirm: (input: { id: string; expectedAccountId: string }) => Promise<{ confirmed: true; recordCount: number }>;
  discard: (input: { id: string; expectedAccountId: string }) => Promise<void>;
  saved: (input: { expectedAccountId: string }) => Promise<SavedSiteCapture[]>;
  onChanged: (listener: () => void) => () => void;
}
