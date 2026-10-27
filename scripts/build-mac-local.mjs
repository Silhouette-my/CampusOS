#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { error as logError } from "node:console";
import { fileURLToPath } from "node:url";
import path from "node:path";
import process from "node:process";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (process.platform !== "darwin") {
  logError("Local macOS packaging must run on macOS.");
  process.exit(2);
}
if (process.arch !== "arm64") {
  logError(`This local packaging target is arm64; current architecture is ${process.arch}.`);
  process.exit(2);
}

const run = (command, args, cwd = repoRoot) => {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
};

// This deliberately does not rebuild better-sqlite3. The caller must first
// ensure the installed binding matches Electron's ABI, without concurrent Node tests.
run(process.execPath, [path.join(repoRoot, "scripts", "build-ax-local.mjs")]);
run(path.join(repoRoot, "packages", "core", "node_modules", ".bin", "electron-vite"), ["build"], path.join(repoRoot, "packages", "core"));
run(process.execPath, [path.join(repoRoot, "scripts", "verify-bundled-workspace.mjs")]);
run(path.join(repoRoot, "node_modules", ".bin", "electron-builder"), [
  "--mac",
  "--arm64",
  "--projectDir",
  path.join(repoRoot, "packages", "core"),
  "--config",
  path.join(repoRoot, "packages", "core", "electron-builder.mac.yml"),
  "--publish",
  "never",
]);
