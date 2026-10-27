import type {
  PluginCapability,
  PluginManifestV2,
  PluginRuntimeSnapshot
} from "@campusos/shared";
import { resolvePluginRuntime } from "./pluginRuntime";

const PENDING_PACKAGE_VALIDATION_ISSUE = "第三方插件正在后台重新校验。";

export const preparePluginRuntimeStartupCache = (
  snapshot: PluginRuntimeSnapshot,
  trustedPluginIds: ReadonlySet<string>
): PluginRuntimeSnapshot => ({
  ...snapshot,
  plugins: snapshot.plugins.map((plugin) => {
    if (plugin.status !== "active" || trustedPluginIds.has(plugin.id)) {
      return plugin;
    }
    return {
      ...plugin,
      status: "blocked",
      issues: [...new Set([...plugin.issues, PENDING_PACKAGE_VALIDATION_ISSUE])]
    };
  })
});

/**
 * Append missing official plugins without discarding cached user choices.
 * Only ready, trusted additions start enabled. Resolve the combined graph,
 * keeping third-party execution blocked until fresh package validation.
 */
export const augmentStartupCacheWithOfficialPlugins = (
  snapshot: PluginRuntimeSnapshot,
  trustedPluginIds: ReadonlySet<string>,
  officialManifests: readonly PluginManifestV2[],
  coreCapabilities: readonly PluginCapability[]
): PluginRuntimeSnapshot => {
  const cachedIds = new Set(snapshot.plugins.map((plugin) => plugin.id));
  const missingOfficial = officialManifests.filter(
    (manifest) => !cachedIds.has(manifest.id)
  );
  if (missingOfficial.length === 0) {
    return preparePluginRuntimeStartupCache(snapshot, trustedPluginIds);
  }
  const augmented = resolvePluginRuntime({
    coreCapabilities: [...coreCapabilities],
    registrations: [
      ...snapshot.plugins.map((plugin) => ({
        manifest: plugin.manifest,
        enabled: plugin.enabled,
        grantedPermissions: plugin.grantedPermissions
      })),
      ...missingOfficial.map((manifest) => ({
        manifest,
        enabled: manifest.releaseStage === "ready" && trustedPluginIds.has(manifest.id),
        grantedPermissions: [...manifest.permissions]
      }))
    ]
  });
  return preparePluginRuntimeStartupCache(augmented, trustedPluginIds);
};

/**
 * Restores the user-facing startup cache without briefly exposing Core-owned
 * adapters that may remain in a cache written by an older build.
 */
export const restoreUserPluginRuntimeStartupCache = (
  snapshot: PluginRuntimeSnapshot,
  trustedUserPluginIds: ReadonlySet<string>,
  hiddenCorePluginIds: ReadonlySet<string>,
  officialUserManifests: readonly PluginManifestV2[],
  coreCapabilities: readonly PluginCapability[]
): PluginRuntimeSnapshot =>
  augmentStartupCacheWithOfficialPlugins(
    {
      ...snapshot,
      plugins: snapshot.plugins.filter(
        (plugin) => !hiddenCorePluginIds.has(plugin.id)
      )
    },
    trustedUserPluginIds,
    officialUserManifests,
    coreCapabilities
  );
