import { describe, expect, it } from "vitest";
import { validateManifestV2 } from "@campusos/shared";
import { parseManifest } from "../main/campusmodManifest";
import { defaultLimits } from "../main/campusmodPackageLimits";

const manifest = {
  id: "example.notes", name: "notes", displayName: "Notes", version: "1.0.0",
  apiVersion: 2, kind: "feature", description: "Fixture", icon: "book",
  permissions: ["storage:local"], sourceScope: [], releaseStage: "ready",
  provides: [], requires: [], optionalRequires: []
};
const view = { id: "notes", title: "Notes", icon: "book", location: "activity", activityTarget: "mod-example-notes" };

describe("manifest contribution boundary", () => {
  it.each([[], { views: "invalid" }, { views: {} }, { views: [null] }, { views: [42] }])(
    "reports malformed contributions rather than throwing: %j", (contributes) => {
      expect(validateManifestV2({ ...manifest, contributes }).ok).toBe(false);
    }
  );

  it("resolves parent targets declared later, but reports missing targets", () => {
    const child = { ...view, id: "child", activityTarget: "notes-child", parentActivityTarget: view.activityTarget };
    expect(validateManifestV2({ ...manifest, contributes: { views: [child, view] } })).toEqual({ ok: true, issues: [] });
    expect(validateManifestV2({ ...manifest, contributes: { views: [child] } }).issues)
      .toContain(`Manifest v2 parentActivityTarget ${view.activityTarget} 未指向任何 activityTarget`);
  });

  it("preserves a useful package inspection error for an invalid view", () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ ...manifest, contributes: { views: [null] } }));
    expect(() => parseManifest(bytes, new Map(), defaultLimits)).toThrow("插件 manifest 无效：Manifest v2 view 必须是对象");
  });
});
