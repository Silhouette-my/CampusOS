import type { CampusHubStateV1, CampusWorkspaceSnapshot, LearningAssignmentsData, CapabilityRecord } from "@campusos/shared";
import { copyAcademicTermMetadata } from "@campusos/shared";
import { deriveDeadlineEvents } from "@campusos/plugin-deadline-assistant/main";
import { manifest as deadlineManifest } from "@campusos/plugin-deadline-assistant/manifest";
import { mergeCalendarEventsIntoWorkspace } from "./campusWorkspaceCapabilities";

/** Reuse the canonical calendar projector for retained observations, including gaps. */
export const projectHubWorkspace = (snapshot: CampusWorkspaceSnapshot, state: CampusHubStateV1, leadMinutes: number[]): CampusWorkspaceSnapshot => {
  const record: CapabilityRecord<LearningAssignmentsData> = {
    capability: "learning.assignments@1", providerId: "org.campusos.zju-learning", accountId: state.accountId,
    state: "cache", updatedAt: snapshot.generatedAt,
    data: { assignments: state.items.filter(item => !item.removedAt && item.source.connector === "org.campusos.zju-learning").map(item => {
      const evidence = item.submissionEvidence;
      const submitted = evidence?.kind === "source_observed" && evidence.observedAt === item.sourceObservation.observedAt &&
        evidence.status === item.sourceObservation.submissionStatus && (evidence.status === "submitted" || evidence.status === "accepted");
      return { sourceId: item.source.sourceId, title: item.assignment.title, courseName: item.assignment.courseName,
        ...copyAcademicTermMetadata(item.assignment),
        dueAt: item.assignment.dueAt, submissionStatus: submitted ? "submitted" : "unknown",
        activityType: item.assignment.activityType, startAt: item.assignment.startAt,
        description: item.assignment.description, attachments: item.assignment.attachments };
    }) }
  };
  return mergeCalendarEventsIntoWorkspace(snapshot, [{
    capability: "calendar.events@1", providerId: deadlineManifest.id, accountId: state.accountId,
    state: "cache", updatedAt: snapshot.generatedAt, data: deriveDeadlineEvents(record, snapshot.generatedAt)
  }], leadMinutes);
};
