import { realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, relative, sep } from "node:path";

export const resolveOfflineFixtureUserDataPath = (
  value: string | undefined,
  commandLinePath?: string,
  temporaryRoot = tmpdir()
): string => {
  if (!value) {
    throw new Error("CAMPUSOS_FIXTURE_OFFLINE requires an explicit CAMPUSOS_FIXTURE_USER_DATA directory.");
  }
  if (!isAbsolute(value)) {
    throw new Error("CAMPUSOS_FIXTURE_USER_DATA must be an absolute temporary directory path.");
  }

  const target = realpathSync(value);
  const root = realpathSync(temporaryRoot);
  const relativeTarget = relative(root, target);
  if (relativeTarget === "" || relativeTarget === ".." || relativeTarget.startsWith(`..${sep}`) || isAbsolute(relativeTarget)) {
    throw new Error("CAMPUSOS_FIXTURE_USER_DATA must be isolated below the system temporary directory.");
  }
  if (!basename(target).startsWith("campusos-")) {
    throw new Error("CAMPUSOS_FIXTURE_USER_DATA must use a CampusOS fixture directory name.");
  }
  if (!statSync(target).isDirectory()) {
    throw new Error("CAMPUSOS_FIXTURE_USER_DATA must name an existing directory.");
  }
  if (commandLinePath && realpathSync(commandLinePath) !== target) {
    throw new Error("The Electron --user-data-dir must match CAMPUSOS_FIXTURE_USER_DATA.");
  }
  return target;
};
