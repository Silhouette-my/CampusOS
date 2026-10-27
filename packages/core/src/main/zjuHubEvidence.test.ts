import { describe, expect, it } from "vitest";
import type { CapabilityPublication, LearningAssignmentsData } from "@campusos/shared";
import { createZjuLearningConnector } from "@campusos/plugin-zju-learning/main";

describe("learning source observation metadata", () => {
  it("retains original submission evidence on a failed assessment query and never declares todo removal", async () => {
    let stamp = "2026-10-14T00:00:00Z";
    let assessmentAvailable = true;
    let cached: LearningAssignmentsData | null = null;
    let publication: CapabilityPublication<LearningAssignmentsData> | null = null;
    let refresh!: () => Promise<unknown>;
    const connector = createZjuLearningConnector({
      loadAcademicProfileProof: async () => ({ studentId: "synthetic-account" }),
      fetchAssignments: async () => ({ ok: true, body: '{"todo_list":[]}' }),
      fetchSemesters: async () => ({ ok: true, body: '{"semesters":[]}' }),
      fetchCoursesPage: async () => ({ ok: true, body: '{"pages":1,"courses":[{"id":1,"name":"合成课程"}]}' }),
      fetchCourseActivities: async () => ({ ok: true, body: '{"activities":[{"id":2,"type":"homework","title":"合成报告","end_time":null}]}' }),
      fetchCourseAssessment: async (_id, kind) => {
        if (kind === "homework-submissions") return assessmentAvailable
          ? { ok: true, body: '{"homework_activities":[{"id":2,"status_code":"submitted"}]}' }
          : { ok: false, message: "synthetic failure" };
        return { ok: true, body: kind === "course-exams" ? '{"exams":[]}' : kind === "submitted-exams" ? '{"exam_ids":[]}' : '{"classrooms":[]}' };
      },
      loadCachedAssignments: async () => cached,
      loadCachedMaterials: async () => null,
      publish: async value => {
        if (value.capability === "learning.assignments@1") {
          publication = value as CapabilityPublication<LearningAssignmentsData>;
          cached = publication.data;
        }
      },
      registerRefreshJob: (_id, job) => { refresh = job; return () => undefined; },
      now: () => new Date(stamp)
    });
    await connector.activate({ pluginId: connector.manifest.id, grantedPermissions: connector.manifest.permissions, bindings: {} });
    expect((cached as LearningAssignmentsData | null)?.assignments[0]).toMatchObject({ submissionStatus: "submitted", submissionRawStatus: "submitted", submissionObservedAt: "2026-10-14T00:00:00.000Z" });
    expect((cached as LearningAssignmentsData | null)?.sync).toMatchObject({ coverage: "unknown", removalSemantics: false });
    stamp = "2026-10-15T00:00:00Z";
    assessmentAvailable = false;
    await refresh();
    expect(publication).toMatchObject({ state: "cache" });
    expect((cached as LearningAssignmentsData | null)?.assignments[0]).toMatchObject({ submissionObservedAt: "2026-10-14T00:00:00.000Z", observedAt: "2026-10-15T00:00:00.000Z" });
    expect((cached as LearningAssignmentsData | null)?.sync).toMatchObject({ coverage: "partial", gapDetected: true, removalSemantics: false });
  });
});
