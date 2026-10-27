import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { parseCLI } from "vitest/node";
import { coreTestFiles, selectTestGroups, testGroups } from "./test-groups.mjs";

const require = createRequire(import.meta.url);

// Node 26's WebStorage global prevents Vitest/jsdom from installing its browser
// localStorage. Keep the test environment browser-owned without global settings.
const env = { ...process.env };
if (Number(process.versions.node.split(".")[0]) >= 25) {
  // Vitest worker forks inherit NODE_OPTIONS, rather than the runner's argv.
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --no-experimental-webstorage`.trim();
}
const args = process.argv.slice(2);
const relatedOnly = args.includes("--related");
const groupOnly = args.includes("--groups");
const listGroups = args.includes("--list-groups");
const listTests = args.includes("--list-tests");
let vitestArgs = args.filter((arg) => !["--core", "--related", "--groups", "--list-groups", "--list-tests"].includes(arg));
if (listGroups) {
  if (vitestArgs.length || relatedOnly || listTests || args.includes("--core")) {
    throw new Error("Usage: pnpm test:group --list-groups");
  }
  console.log(JSON.stringify(testGroups, null, 2));
  process.exit(0);
}
if (groupOnly && (relatedOnly || args.includes("--core"))) {
  throw new Error("Choose test groups, related sources, or the core suite, not a combination.");
}
if (relatedOnly && listTests) throw new Error("Use related test output to inspect its selection; --list-tests is for core/groups.");
let selectedGroups;
if (groupOnly) {
  const firstOption = vitestArgs.findIndex((arg) => arg.startsWith("-"));
  const groupNames = firstOption === -1 ? vitestArgs : vitestArgs.slice(0, firstOption);
  vitestArgs = firstOption === -1 ? [] : vitestArgs.slice(firstOption);
  selectedGroups = selectTestGroups(groupNames);
}
const command = relatedOnly ? "related" : listTests ? "list" : "run";
// Use Vitest's own parser so options and option values never get mistaken for
// positional file filters. Explicit files override the default core selection.
const parsed = parseCLI(["vitest", command, ...vitestArgs]);
if (groupOnly && parsed.filter.length > 0) {
  throw new Error("Put group names before Vitest options; use test <file> for explicit file filters.");
}
const hasFileFilters = relatedOnly
  ? Array.isArray(parsed.options.related) && parsed.options.related.length > 0
  : parsed.filter.length > 0;
if (relatedOnly && !hasFileFilters) {
  throw new Error("Usage: pnpm test:related <source-file> [...source-files]");
}
const coreOnly = !relatedOnly && args.includes("--core") && !hasFileFilters;
if (coreOnly) vitestArgs.push(...coreTestFiles);
if (groupOnly) {
  vitestArgs.push(...selectedGroups);
  if (!listTests) console.log(`Test groups: ${selectedGroups.length} unique files (shared base included once)`);
  vitestArgs.push("--no-passWithNoTests");
}
if (relatedOnly && !vitestArgs.includes("--no-passWithNoTests") && !vitestArgs.includes("--passWithNoTests")) {
  vitestArgs.push("--no-passWithNoTests");
}
if (relatedOnly && parsed.options.watch !== true && !vitestArgs.includes("--run")) {
  vitestArgs.push("--run");
}
const result = spawnSync(process.execPath, [require.resolve("vitest/vitest.mjs"), command, ...vitestArgs], { stdio: "inherit", env });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
