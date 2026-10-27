/** Compatibility entry for the maintained, isolated Electron E2E suite. */
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

export function runVerification(run = spawnSync) {
  // Reuse the repository's build/native-binding/test sequence and Playwright
  // assertions, reports and screenshots instead of driving a real user profile.
  const result = run("pnpm", ["--filter", "@campusos/core", "test:e2e"], {
    cwd: root,
    stdio: "inherit",
    shell: process.platform === "win32"
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = runVerification();
}
