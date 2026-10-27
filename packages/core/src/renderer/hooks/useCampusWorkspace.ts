import { startTransition, useMemo, useRef, useState } from "react";
import type { CampusWorkspaceSnapshot } from "@campusos/shared";
import type { CampusWorkspaceHydratedFrom } from "../../shared/campusBridge";
import {
  hydrateCampusWorkspaceRecord,
  syncCampusWorkspaceRecord
} from "../lib/campusBridge";
import { listDownloads } from "../lib/downloadBridge";

interface CampusWorkspaceState {
  ready: boolean;
  loading: boolean;
  error: string | null;
  snapshot: CampusWorkspaceSnapshot | null;
  hydratedFrom: CampusWorkspaceHydratedFrom | null;
  savedAt: string | null;
  storagePath: string | null;
  load: () => Promise<void>;
  sync: () => Promise<void>;
  refreshDownloads: () => Promise<void>;
}

export const useCampusWorkspace = (): CampusWorkspaceState => {
  const [ready, setReady] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<CampusWorkspaceSnapshot | null>(null);
  const [hydratedFrom, setHydratedFrom] =
    useState<CampusWorkspaceHydratedFrom | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [storagePath, setStoragePath] = useState<string | null>(null);
  // Bootstrap, explicit sync and workspace broadcasts can overlap. Only the
  // latest requested workspace may publish state, errors or loading completion.
  const workspaceRequest = useRef(0);

  return useMemo(
    () => ({
      ready,
      loading,
      error,
      snapshot,
      hydratedFrom,
      savedAt,
      storagePath,
      load: async () => {
        const request = ++workspaceRequest.current;
        setLoading(true);
        try {
          const nextRecord = await hydrateCampusWorkspaceRecord();
          if (request !== workspaceRequest.current) return;

          startTransition(() => {
            setSnapshot(nextRecord.snapshot);
            setHydratedFrom(nextRecord.hydratedFrom);
            setSavedAt(nextRecord.savedAt);
            setStoragePath(nextRecord.storagePath);
            setReady(true);
            setError(null);
          });
        } catch (nextError) {
          if (request !== workspaceRequest.current) return;
          setError(
            nextError instanceof Error
              ? nextError.message
              : "工作区加载失败。"
          );
        } finally {
          if (request === workspaceRequest.current) setLoading(false);
        }
      },
      sync: async () => {
        const request = ++workspaceRequest.current;
        setLoading(true);
        try {
          const nextRecord = await syncCampusWorkspaceRecord();
          if (request !== workspaceRequest.current) return;

          startTransition(() => {
            setSnapshot(nextRecord.snapshot);
            setHydratedFrom(nextRecord.hydratedFrom);
            setSavedAt(nextRecord.savedAt);
            setStoragePath(nextRecord.storagePath);
            setReady(true);
            setError(null);
          });
        } catch (nextError) {
          if (request === workspaceRequest.current) setError(
            nextError instanceof Error
              ? nextError.message
              : "工作区刷新失败。"
          );
          throw nextError;
        } finally {
          if (request === workspaceRequest.current) setLoading(false);
        }
      },
      refreshDownloads: async () => {
        try {
          const downloads = await listDownloads();
          startTransition(() => {
            setSnapshot((current) => current
              ? {
                  ...current,
                  downloads,
                  summary: {
                    ...current.summary,
                    downloadsInFlight: downloads.filter(
                      (item) => item.status === "queued" || item.status === "syncing"
                    ).length
                  }
                }
              : current);
          });
        } catch (nextError) {
          setError(
            nextError instanceof Error
              ? nextError.message
              : "Download queue refresh failed."
          );
        }
      }
    }),
    [error, hydratedFrom, loading, ready, savedAt, snapshot, storagePath]
  );
};
