#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const entry = resolve(scriptDir, "campus.ts");
const result = spawnSync(
  process.execPath,
  ["--experimental-strip-types", "--experimental-specifier-resolution=node", entry, ...process.argv.slice(2)],
  { stdio: "inherit" }
);

if (result.error) {
  process.stderr.write(`${result.error.message}\n`);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
