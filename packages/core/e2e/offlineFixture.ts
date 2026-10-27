/**
 * Launch an Electron fixture with network and system integration constrained to
 * its disposable profile. The profile path must also be passed as --user-data-dir.
 */
export const offlineFixtureEnvironment = (
  userDataPath: string,
  overrides: NodeJS.ProcessEnv = {}
): Record<string, string> => Object.fromEntries(Object.entries({
  ...process.env,
  ...overrides,
  CAMPUSOS_E2E_FIXTURE: "1",
  CAMPUSOS_FIXTURE_OFFLINE: "1",
  CAMPUSOS_FIXTURE_USER_DATA: userDataPath
}).filter((entry): entry is [string, string] => entry[1] !== undefined));
