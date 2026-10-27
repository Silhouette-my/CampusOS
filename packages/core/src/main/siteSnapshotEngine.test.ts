import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyPtaObservation,
  applyZdbkObservation,
  createPtaSnapshotState,
  createZdbkSnapshotState,
  parsePtaObservation,
  runSiteFixture
} from "../../../shared/src/siteSnapshotEngine";

const zdbkObservation = (observedAt: string, status: "submitted" | "processing", outcome: "success" | "failed" = "success") => ({
  outcome,
  attemptedAt: observedAt,
  observedAt,
  applications: outcome === "success" ? [{
    applicationId: "synthetic-app-1",
    title: "Synthetic application",
    rawStatus: status === "submitted" ? "已提交" : "审核中",
    status
  }] : [],
  ...(outcome === "failed" ? { failureCode: "FIXTURE_PAGE_UNAVAILABLE" } : {})
});

const ptaObservation = (observedAt: string, outcome: "success" | "failed" = "success") => ({
  outcome,
  attemptedAt: observedAt,
  observedAt,
  assignments: outcome === "success" ? [{
    sourceId: "problem-set-1",
    title: "Synthetic problem set",
    courseName: "Synthetic course",
    dueAt: null,
    submissionStatus: "unknown",
    rawSubmissionStatus: "等待评分",
    rawScore: "--"
  }] : [],
  ...(outcome === "failed" ? { failureCode: "FIXTURE_PAGE_UNAVAILABLE" } : {})
});

describe("synthetic site snapshots", () => {
  it("emits a zdbk status change only after a later successful observation, and replays idempotently", () => {
    let state = createZdbkSnapshotState();
    const baseline = zdbkObservation("2026-10-14T09:00:00.000Z", "submitted");
    const first = applyZdbkObservation(state, baseline);
    state = first.state;
    expect(first.changes).toEqual([]);

    const changedObservation = zdbkObservation("2026-10-14T10:00:00.000Z", "processing");
    const second = applyZdbkObservation(state, changedObservation);
    state = second.state;
    expect(second.changes).toEqual([{
      kind: "status_changed",
      applicationId: "synthetic-app-1",
      before: "submitted",
      after: "processing",
      observedAt: "2026-10-14T10:00:00.000Z"
    }]);

    const replay = applyZdbkObservation(state, changedObservation);
    expect(replay.changes).toEqual([]);
    expect(replay.state.revision).toBe(state.revision);
  });

  it("keeps the last zdbk application status after a failed page observation and ignores stale replay", () => {
    const baseline = applyZdbkObservation(createZdbkSnapshotState(), zdbkObservation("2026-10-14T09:00:00.000Z", "submitted"));
    const current = applyZdbkObservation(baseline.state, zdbkObservation("2026-10-14T10:00:00.000Z", "processing"));
    const failed = applyZdbkObservation(current.state, zdbkObservation("2026-10-14T11:00:00.000Z", "processing", "failed"));
    expect(failed.changes).toEqual([]);
    expect(failed.state.applications[0]?.status).toBe("processing");
    expect(failed.state.source.lastSuccessAt).toBe("2026-10-14T10:00:00.000Z");
    expect(failed.state.source.status).toBe("failed");
    expect(failed.state.source.warning).toBe("FIXTURE_PAGE_UNAVAILABLE");

    const stale = applyZdbkObservation(failed.state, zdbkObservation("2026-10-14T09:30:00.000Z", "submitted"));
    expect(stale.changes).toEqual([]);
    expect(stale.state.applications[0]?.status).toBe("processing");
    expect(stale.state.source.warning).toBe("STALE_OBSERVATION");
  });

  it("deduplicates a replayed PTA set through Hub and preserves score/submission ambiguity separately", () => {
    let state = createPtaSnapshotState("synthetic-account");
    const baseline = ptaObservation("2026-10-14T09:00:00.000Z");
    const first = applyPtaObservation(state, baseline);
    state = first.state;
    expect(state.hub.items).toHaveLength(1);
    expect(state.hub.items[0]?.sourceObservation).toMatchObject({
      submissionStatus: "unknown",
      rawStatus: "等待评分"
    });
    expect(state.hub.items[0]?.assignment.dueAt).toBeNull();
    expect("score" in state.hub.items[0]!.assignment).toBe(false);
    expect(state.rawScores).toEqual([{ sourceId: "problem-set-1", rawScore: "--", interpretation: "unknown" }]);

    const replay = applyPtaObservation(state, baseline);
    state = replay.state;
    expect(replay.changes).toEqual([]);
    expect(state.hub.items).toHaveLength(1);

    const failed = applyPtaObservation(state, ptaObservation("2026-10-14T10:00:00.000Z", "failed"));
    expect(failed.state.hub.items).toHaveLength(1);
    expect(failed.state.hub.items[0]?.sourceObservation.rawStatus).toBe("等待评分");
    expect(failed.state.hub.sources[0]?.status).toBe("failed");
    expect(failed.state.rawScores).toEqual(state.rawScores);
  });

  it("rejects answer/code fields and does not interpret raw score as a submission state", () => {
    const raw = ptaObservation("2026-10-14T09:00:00.000Z");
    const withAnswer = structuredClone(raw) as typeof raw & { assignments: Array<typeof raw.assignments[number] & { answer?: string }> };
    withAnswer.assignments[0]!.answer = "must never enter this adapter";
    expect(() => parsePtaObservation(withAnswer)).toThrow("INVALID_PTA_ASSIGNMENT");
    const withCode = structuredClone(raw) as typeof raw & { assignments: Array<typeof raw.assignments[number] & { code?: string }> };
    withCode.assignments[0]!.code = "must never enter this adapter";
    expect(() => parsePtaObservation(withCode)).toThrow("INVALID_PTA_ASSIGNMENT");
    const state = applyPtaObservation(createPtaSnapshotState("synthetic-account"), raw);
    expect(state.state.hub.items[0]?.sourceObservation.submissionStatus).toBe("unknown");
  });

  it("replays the checked-in fixture with only synthetic source labels", () => {
    const fixture = JSON.parse(readFileSync(new URL("../../../../scripts/fixtures/campus-site-snapshots.json", import.meta.url), "utf8")) as unknown;
    const result = runSiteFixture(fixture);
    expect(result.source).toBe("synthetic_fixture");
    expect(result.liveValidation).toBe(false);
    expect(result.zdbk.changes.map((change) => change.kind)).toEqual(["status_changed"]);
    expect(result.zdbk.state.applications[0]?.status).toBe("processing");
    expect(result.zdbk.state.source.status).toBe("failed");
    expect(result.pta.state.items).toHaveLength(1);
    expect(result.pta.changes.map((change) => change.kind)).toEqual(["added"]);
    expect(result.pta.rawScores[0]?.interpretation).toBe("unknown");
  });
});
