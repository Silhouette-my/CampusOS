import { readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyHubSync,
  createHubState,
  parseHubState,
  projectHub
} from "../packages/shared/src/hubEngine.ts";
import type { HubSyncInput } from "../packages/shared/src/hub.ts";
import { runExtendedCampusCli, parseCampusOptions } from "./campus-commands.ts";
import { campusWatch, CampusSdkError } from "./campus-sdk.ts";
import { runCampusMcp } from "./campus-mcp.ts";

type JsonRecord = Record<string, unknown>;
type HostResult = { schemaVersion: 1; data: unknown; warnings: string[] };

export class CampusHostError extends Error {
  readonly code = "PERMISSION_DENIED" as const;
}

/** Fixed host operations; implementations must enforce their own authorization scope. */
export type CampusCliHost = {
  tasksList: () => Promise<HostResult>;
  today: () => Promise<HostResult>;
};

export type CliResult = { exitCode: number; stdout: string; stderr: string };

const rootDir = resolve(fileURLToPath(new URL("..", import.meta.url)));
const bundledFixturePath = resolve(rootDir, "scripts/fixtures/campus-hub.json");

const isRecord = (value: unknown): value is JsonRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const errorResult = (code: string, message: string): CliResult => ({
  exitCode: 2,
  stdout: `${JSON.stringify({ schemaVersion: 1, error: { code, message } })}\n`,
  stderr: `${message}\n`
});

const jsonResult = (data: unknown, warnings: string[] = []): CliResult => ({
  exitCode: 0,
  stdout: `${JSON.stringify({ schemaVersion: 1, data, warnings })}\n`,
  stderr: ""
});

const validateFixture = (value: unknown): { accountId: string; input: HubSyncInput } => {
  if (!isRecord(value) || value.version !== 1 || typeof value.accountId !== "string" || value.accountId.trim() === "" || !isRecord(value.sync)) {
    throw new Error("Fixture must be a version 1 object with accountId and sync fields");
  }
  const sync = value.sync;
  if (
    typeof sync.connector !== "string" || typeof sync.scope !== "string" ||
    !["complete", "partial", "unknown"].includes(String(sync.coverage)) ||
    typeof sync.successful !== "boolean" || typeof sync.attemptedAt !== "string" ||
    typeof sync.observedAt !== "string" ||
    !["ok", "cached", "failed", "unknown"].includes(String(sync.sourceStatus)) ||
    !Array.isArray(sync.assignments)
  ) {
    throw new Error("Fixture sync fields are invalid");
  }
  for (const field of ["fromCache", "gapDetected", "removalSemantics"] as const) {
    if (sync[field] !== undefined && typeof sync[field] !== "boolean") throw new Error(`Fixture ${field} must be a boolean`);
  }
  if (sync.warnings !== undefined && (!Array.isArray(sync.warnings) || sync.warnings.some((warning) => typeof warning !== "string"))) {
    throw new Error("Fixture warnings must be an array of strings");
  }
  if (sync.sourceUrls !== undefined && (!isRecord(sync.sourceUrls) || Object.values(sync.sourceUrls).some((url) => typeof url !== "string"))) {
    throw new Error("Fixture sourceUrls must map source IDs to strings");
  }
  for (const assignment of sync.assignments) {
    if (!isRecord(assignment) || typeof assignment.sourceId !== "string" || typeof assignment.title !== "string" ||
      typeof assignment.courseName !== "string" || !(assignment.dueAt === null || typeof assignment.dueAt === "string")) {
      throw new Error("Fixture assignments require sourceId, title, courseName, and nullable dueAt fields");
    }
    if (assignment.submissionStatus !== undefined && !["submitted", "pending", "unknown"].includes(String(assignment.submissionStatus))) {
      throw new Error(`Fixture assignment ${assignment.sourceId} has an invalid submissionStatus`);
    }
  }
  const input = { ...sync, accountId: value.accountId } as unknown as HubSyncInput;
  return { accountId: value.accountId, input };
};

const readFixture = async (path: string): Promise<unknown> => {
  const source = await readFile(path, "utf8");
  return JSON.parse(source) as unknown;
};

const installedPnpmVersion = (): string | null => {
  try {
    const child = process.env.PATH?.split(process.platform === "win32" ? ";" : ":") ?? [];
    const candidates = process.platform === "win32" ? ["pnpm.cmd", "pnpm.exe"] : ["pnpm"];
    for (const directory of child) {
      for (const candidate of candidates) {
        const path = resolve(directory, candidate);
        try {
          const result = spawnSync(path, ["--version"], {
            encoding: "utf8",
            timeout: 3000,
            shell: process.platform === "win32",
            env: {
              ...process.env,
              COREPACK_ENABLE_PROJECT_SPEC: "0",
              COREPACK_ENABLE_NETWORK: "0",
              npm_config_manage_package_manager_versions: "false"
            }
          });
          if (result.status === 0) return result.stdout.trim();
        } catch {
          // Continue searching PATH; doctor reports a missing package manager when none works.
        }
      }
    }
  } catch {
    return null;
  }
  return null;
};

const doctor = async (): Promise<CliResult> => {
  const packageJson = JSON.parse(await readFile(resolve(rootDir, "package.json"), "utf8")) as {
    packageManager?: string;
  };
  const [managerName = "", expectedVersion = ""] = (packageJson.packageManager ?? "").split("@");
  const actualVersion = managerName === "pnpm" ? installedPnpmVersion() : null;
  const matches = actualVersion !== null && expectedVersion !== "" && actualVersion === expectedVersion;
  const nodeVersion = process.versions.node.split(".").map(Number);
  const nodeMatches = nodeVersion[0]! > 22 || (nodeVersion[0] === 22 && nodeVersion[1]! >= 18);
  return jsonResult({
    platform: process.platform,
    architecture: process.arch,
    node: { version: process.version, requirement: ">=22.18.0", matches: nodeMatches },
    packageManager: {
      name: managerName || null,
      expectedVersion: expectedVersion || null,
      actualVersion,
      matches
    },
    host: { requiresDesktopHost: true, available: false }
  }, actualVersion === null ? ["Pinned package manager could not be detected on PATH."] : []);
};

const callHost = async (operation: () => Promise<HostResult>): Promise<CliResult> => {
  try {
    const result = await operation();
    return {
      exitCode: 0,
      stdout: `${JSON.stringify(result)}\n`,
      stderr: ""
    };
  } catch (error) {
    if (error instanceof CampusHostError) return errorResult(error.code, error.message);
    throw error;
  }
};

/** Execute the deliberately small offline CLI contract using only fixed host operations. */
export const runCampusCli = async (argv: string[], host?: CampusCliHost): Promise<CliResult> => {
  if (!host && !["fixture", "doctor"].includes(argv[0] ?? "")) {
    const extended = await runExtendedCampusCli(argv, path => runCampusCli(["fixture", "--file", path]));
    if (extended) return extended;
  }
  const [command, subcommand, ...args] = argv;
  if (command === "doctor" && (subcommand === undefined || subcommand === "--json")) return doctor();

  if (command === "fixture") {
    let fixturePath = bundledFixturePath;
    if (subcommand === "--file") {
      if (!args[0] || args.length !== 1) return errorResult("INVALID_ARGUMENT", "fixture --file requires one path");
      fixturePath = resolve(process.cwd(), args[0]);
    } else if (subcommand !== undefined) {
      return errorResult("INVALID_ARGUMENT", "Usage: campus fixture [--file <path>]");
    }
    try {
      const fixture = validateFixture(await readFixture(fixturePath));
      const initial = parseHubState(createHubState(fixture.accountId));
      const applied = applyHubSync(initial, fixture.input);
      return jsonResult({ state: applied.state, changes: applied.changes, projection: projectHub(applied.state, fixture.input.coverage, fixture.input.observedAt) });
    } catch (error) {
      const message = error instanceof SyntaxError ? "Fixture contains invalid JSON" : error instanceof Error ? error.message : "Fixture could not be read";
      return errorResult("INVALID_FIXTURE", message);
    }
  }

  if (command === "today" && subcommand === undefined) {
    if (!host) return errorResult("HOST_UNAVAILABLE", "A running CampusOS desktop host is required for today.");
    return callHost(host.today);
  }
  if (command === "tasks" && (subcommand === undefined || subcommand === "list")) {
    if (!host) return errorResult("HOST_UNAVAILABLE", "A running CampusOS desktop host is required for tasks.");
    return callHost(host.tasksList);
  }
  return errorResult("INVALID_ARGUMENT", "Usage: campus doctor --json | fixture [--file <path>] | today | tasks [list]");
};

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] === "host" && process.argv[3] === "start") {
    try { const { runCampusReadonlyHost } = await import("./campus-readonly-host.ts"); await runCampusReadonlyHost(process.argv.slice(2)); }
    catch (error) {
      const code = error instanceof Error && /^[A-Z_]+$/.test(error.message) ? error.message : "HOST_START_FAILED";
      const result = errorResult(code, "Read-only host could not start; verify the explicit database, account and runtime directory.");
      process.stdout.write(result.stdout); process.stderr.write(result.stderr); process.exitCode = 2;
    }
  } else if (process.argv[2] === "mcp" && process.argv[3] === "serve") {
    const { options } = parseCampusOptions(process.argv.slice(2));
    await runCampusMcp(options.directory, options.clientId);
  } else if (process.argv[2] === "watch") {
    const { args, options } = parseCampusOptions(process.argv.slice(2));
    const abort = new AbortController(); process.once("SIGINT", () => abort.abort());
    try {
      if (args.length !== 3 || args[1] !== "--after" || !/^\d+$/.test(args[2]!)) throw new CampusSdkError("INVALID_ARGUMENT");
      for await (const event of campusWatch({ after: Number(args[2]) }, { ...options, signal: abort.signal })) process.stdout.write(`${JSON.stringify({ schemaVersion: 1, data: event })}\n`);
    } catch (error) {
      if (!abort.signal.aborted) { const result = errorResult(error instanceof CampusSdkError ? error.code : "INTERNAL_ERROR", "watch failed"); process.stdout.write(result.stdout); process.stderr.write(result.stderr); process.exitCode = 2; }
    }
  } else {
  const result = await runCampusCli(process.argv.slice(2));
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  process.exitCode = result.exitCode;
  }
}
