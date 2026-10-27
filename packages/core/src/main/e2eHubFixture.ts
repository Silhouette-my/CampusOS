import type { LearningAssignmentsData } from "@campusos/shared";

export const HUB_FIXTURE_ACCOUNT_ID = "synthetic-hub-account";
export const useOfflineHubFixture = (): boolean => process.env.CAMPUSOS_E2E_FIXTURE === "1" && process.env.CAMPUSOS_FIXTURE_OFFLINE === "1";

/** Source boundary only; never entered by ordinary desktop startup. */
export const createHubAssignmentFixture = (now: Date): LearningAssignmentsData => ({
  assignments: [
    { sourceId: "synthetic-hub-homework", title: "合成实验报告", courseName: "合成物理课程", dueAt: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + 26 * 3_600_000).toISOString(),
      observedAt: now.toISOString(), submissionObservedAt: now.toISOString(),
      submissionStatus: process.env.CAMPUSOS_HUB_FIXTURE_STAGE === "submitted" ? "submitted" : "pending",
      submissionRawStatus: process.env.CAMPUSOS_HUB_FIXTURE_STAGE === "submitted" ? "submitted" : "absent",
      description: "合成材料：请完成报告并在原平台提交。这里只记录进度和核验事实。" },
    { sourceId: "synthetic-hub-unknown-time", title: "合成无明确截止作业", courseName: "合成物理课程", dueAt: null, observedAt: now.toISOString() }
  ],
  sync: { scope: "visible-courses-and-todos", scopeDescription: "仅合成离线 fixture", observedAt: now.toISOString(), coverage: "complete", gapDetected: false, removalSemantics: true }
});
