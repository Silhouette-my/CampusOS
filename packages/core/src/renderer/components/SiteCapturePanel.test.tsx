// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SiteCapturePanel } from "./SiteCapturePanel";
import type { HubSiteBridge, SiteReview } from "../../shared/hubSiteBridge";

afterEach(cleanup);
it("shows metadata first and requires an explicit review before confirmation", async () => {
  const review: SiteReview = { id: "draft", accountId: "account-a", source: "pta", recordCount: 1, expiresAt: "2026-10-15T12:05:00Z", capture: { source: "pta", page: { origin: "https://synthetic.example", path: "/sets/1" }, observedAt: "2026-10-15T12:00:00Z", siteSnapshot: { kind: "pta.assignments.v1", attemptedAt: "2026-10-15T12:00:00Z", observedAt: "2026-10-15T12:00:00Z", assignments: [{ sourceId: "one", title: "PRIVATE_SYNTHETIC_TITLE", courseName: "Physics", dueAt: null, submissionStatus: "unknown", rawSubmissionStatus: null, rawScore: "0" }] } } };
  let pending: typeof review | null = review;
  const bridge: HubSiteBridge = { pending: vi.fn(async () => pending), review: vi.fn(async () => review), confirm: vi.fn(async () => { pending = null; return { confirmed: true as const, recordCount: 1 }; }), discard: vi.fn(async () => undefined), saved: vi.fn(async () => []), onChanged: () => () => undefined };
  render(<SiteCapturePanel bridge={bridge} accountId="account-a" />);
  await screen.findByText(/pta · 1 条/);
  expect(screen.queryByText("PRIVATE_SYNTHETIC_TITLE")).toBeNull();
  expect(screen.queryByRole("button", { name: "确认同步这些网页记录" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "审核网页元数据" }));
  await screen.findByText("PRIVATE_SYNTHETIC_TITLE");
  expect(bridge.confirm).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "确认同步这些网页记录" }));
  await waitFor(() => expect(bridge.confirm).toHaveBeenCalledWith({ id: "draft", expectedAccountId: "account-a" }));
});

it("does not reveal saved results that arrive after the active account changes", async () => {
  let resolve!: (value: Awaited<ReturnType<HubSiteBridge["saved"]>>) => void;
  const bridge: HubSiteBridge = { pending: async () => null, review: vi.fn(), confirm: vi.fn(), discard: vi.fn(), saved: vi.fn(() => new Promise<Awaited<ReturnType<HubSiteBridge["saved"]>>>(accept => { resolve = accept; })), onChanged: () => () => undefined };
  const { rerender } = render(<SiteCapturePanel bridge={bridge} accountId="account-a" />);
  fireEvent.click(screen.getByRole("button", { name: "查看已确认的页面记录" }));
  rerender(<SiteCapturePanel bridge={bridge} accountId="account-b" />);
  resolve([{ scope: "old", capture: { source: "zdbk", observedAt: "2026-10-15T12:00:00Z", page: { origin: "https://synthetic.example", path: "/one" }, siteSnapshot: { kind: "zdbk.applications.v1", attemptedAt: "2026-10-15T12:00:00Z", observedAt: "2026-10-15T12:00:00Z", applications: [{ applicationId: "one", title: "OLD_ACCOUNT_SECRET", rawStatus: null, status: "unknown" }] } } }]);
  await waitFor(() => expect((screen.getByRole("button", { name: "查看已确认的页面记录" }) as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByText("OLD_ACCOUNT_SECRET")).toBeNull();
});
