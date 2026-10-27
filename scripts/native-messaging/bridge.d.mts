export function createBridgeHandler(options: {
  acceptCapture: (capture: Record<string, unknown>) => unknown | Promise<unknown>;
  acceptStage: (capture: Record<string, unknown>) => { staged: true; id: string; expiresAt: string } | Promise<{ staged: true; id: string; expiresAt: string }>;
  isOriginAuthorized: (source: "zdbk" | "pta", origin: string) => boolean | Promise<boolean>;
}): (message: unknown) => Promise<{ schemaVersion: 1; ok: boolean; code?: string; preview?: unknown; staged?: { staged: true; id: string; expiresAt: string } }>;
export function validateCaptureEnvelope(message: unknown): Record<string, unknown>;
