import type { HubHostOperation } from "../main/hubLocalHost";
export interface HubToolsStatus {
  available: boolean;
  directory: string | null;
  requiresDesktopHost: boolean;
  sourcesRefreshAutomatically?: boolean;
  clients?: { clientId: string; scopes: string[] }[];
  enabled?: boolean;
  error?: string;
}
export interface HubToolsBridge {
  status: () => Promise<HubToolsStatus>;
  setEnabled: (enabled: boolean) => Promise<HubToolsStatus>;
  grant: (input: { clientId: string; operations: HubHostOperation[] }) => Promise<unknown>;
  revoke: (clientId: string) => Promise<void>;
  operation: (operation: HubHostOperation, args: Record<string, unknown>) => Promise<unknown>;
  exportCalendar: (itemIds: string[]) => Promise<{ canceled: boolean; eventCount: number; warnings: string[] }>;
}
