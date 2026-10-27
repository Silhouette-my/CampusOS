import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runSiteFixture } from "../packages/shared/src/siteSnapshotEngine.ts";

const defaultFixture = resolve(fileURLToPath(new URL("./fixtures/campus-site-snapshots.json", import.meta.url)));
declare const __CAMPUS_SITE_FIXTURE_DEFAULT__: string | undefined;
declare const __CAMPUS_SITE_FIXTURE_RUNNER__: boolean;

export async function runCampusSiteFixture(args: string[]) {
  let fixturePath = typeof __CAMPUS_SITE_FIXTURE_DEFAULT__ === "string" ? __CAMPUS_SITE_FIXTURE_DEFAULT__ : defaultFixture;
  if (args.length === 2 && args[0] === "--file") fixturePath = resolve(process.cwd(), args[1]!);
  else if (args.length !== 0) throw new Error("Usage: campus-site-fixture [--file <path>]");
  const file = await stat(fixturePath);
  if (!file.isFile() || file.size > 1024 * 1024) throw new Error("INVALID_SITE_FIXTURE_FILE");
  const value: unknown = JSON.parse(await readFile(fixturePath, "utf8"));
  return runSiteFixture(value);
}

if (typeof __CAMPUS_SITE_FIXTURE_RUNNER__ === "boolean" && __CAMPUS_SITE_FIXTURE_RUNNER__) {
  try {
    process.stdout.write(`${JSON.stringify({ schemaVersion: 1, data: await runCampusSiteFixture(process.argv.slice(2)) }, null, 2)}\n`);
  } catch (error) {
    const code = error instanceof Error ? error.message : "INVALID_SITE_FIXTURE";
    process.stderr.write(`${JSON.stringify({ schemaVersion: 1, error: { code } })}\n`);
    process.exitCode = 2;
  }
}
