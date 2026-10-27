import type { HubToolsStatus } from "../shared/hubToolsBridge";

export type ManagedHubHost = {
  listClients: () => { clientId: string; scopes: string[] }[];
  close: () => Promise<void>;
};

export type HubHostPreferenceStore = { read: () => Promise<boolean | null>; write: (enabled: boolean) => Promise<void> };

export const createHubHostController = <THost extends ManagedHubHost>(options: {
  store: HubHostPreferenceStore;
  envEnabled: boolean;
  directory: string;
  start: () => Promise<THost | null>;
}) => {
  let host: THost | null = null;
  let error: string | undefined;
  let closing = false;
  let queue = Promise.resolve();
  const status = (): HubToolsStatus => ({
    available: host !== null,
    directory: host === null ? null : options.directory,
    requiresDesktopHost: true,
    sourcesRefreshAutomatically: false,
    clients: host?.listClients() ?? [],
    enabled: host !== null,
    ...(error ? { error } : {})
  });
  const serialized = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = queue.then(operation, operation);
    queue = result.then(() => undefined, () => undefined);
    return result;
  };
  const change = (enabled: boolean): Promise<HubToolsStatus> => serialized(async () => {
    if (closing) throw new Error("HOST_SHUTTING_DOWN");
    error = undefined;
    if (!enabled) {
      const current = host;
      host = null;
      try {
        if (current) await current.close();
        await options.store.write(false);
      } catch (cause) {
        error = safeError(cause);
        throw cause;
      }
      return status();
    }
    if (host) {
      await options.store.write(true);
      return status();
    }
    let started: THost | null = null;
    try {
      started = await options.start();
      if (!started) throw new Error("HOST_START_FAILED");
      await options.store.write(true);
      host = started;
      return status();
    } catch (cause) {
      if (started) await started.close().catch(() => undefined);
      host = null;
      error = safeError(cause);
      try { await options.store.write(false); } catch { /* Keep the accurate disabled state in memory. */ }
      throw cause;
    }
  });
  const initialize = (): Promise<HubToolsStatus> => serialized(async () => {
    try {
      const saved = await options.store.read();
      if (saved ?? options.envEnabled) {
        try {
          host = await options.start();
          if (!host) throw new Error("HOST_START_FAILED");
        } catch (cause) {
          host = null;
          error = safeError(cause);
          await options.store.write(false);
        }
      }
    } catch (cause) {
      host = null;
      error = safeError(cause);
    }
    return status();
  });
  const close = (): Promise<void> => {
    closing = true;
    return serialized(async () => {
    const current = host;
    host = null;
    if (current) await current.close();
    });
  };
  const currentHost = (): THost | null => host;
  return { initialize, setEnabled: change, status, close, currentHost };
};

const safeError = (cause: unknown): string => {
  const message = cause instanceof Error ? cause.message : "HOST_UNAVAILABLE";
  return /^[A-Z0-9_]{1,64}$/.test(message) ? message : "HOST_UNAVAILABLE";
};
