import { validateCapture, type PageCaptureRequest, type SupportedSource } from "./protocol.js";

export interface RuntimeSender {
  readonly tab?: { readonly id?: number; readonly url?: string };
  readonly frameId?: number;
  readonly url?: string;
}

export interface NativeBridge {
  send(message: PageCaptureRequest): Promise<{ readonly ok: boolean; readonly code?: string; readonly preview?: unknown; readonly staged?: { readonly staged: true; readonly id: string; readonly expiresAt: string } }>;
}

export interface AuthorizationChecker {
  isAuthorized(source: SupportedSource, origin: string): Promise<boolean>;
}

export class CaptureService {
  constructor(
    private readonly authorizer: AuthorizationChecker,
    private readonly bridge: NativeBridge
  ) {}

  async captureFromContentScript(raw: unknown, sender: RuntimeSender): Promise<{ ok: true; preview?: unknown; staged?: { readonly staged: true; readonly id: string; readonly expiresAt: string } } | { ok: false; code: string }> {
    try {
      if (!Number.isInteger(sender.tab?.id) || !Number.isInteger(sender.frameId) || sender.frameId !== 0) {
        throw new Error("INVALID_SENDER");
      }
      const actualUrl = sender.url ?? sender.tab?.url;
      if (typeof actualUrl !== "string") throw new Error("INVALID_SENDER");
      const actual = new URL(actualUrl);
      if (actual.protocol !== "https:" || actual.username !== "" || actual.password !== "" || actual.port !== "") {
        throw new Error("INVALID_SENDER");
      }
      const message = validateCapture(raw);
      if (actual.origin !== message.page.origin || actual.pathname !== message.page.pathname) {
        throw new Error("SENDER_MISMATCH");
      }
      if (!(await this.authorizer.isAuthorized(message.source, actual.origin))) {
        throw new Error("PERMISSION_REQUIRED");
      }
      const response = await this.bridge.send(message);
      return response.ok
        ? {
            ok: true,
            ...(response.preview !== undefined ? { preview: response.preview } : {}),
            ...(response.staged !== undefined ? { staged: response.staged } : {})
          }
        : { ok: false, code: response.code ?? "HOST_REJECTED" };
    } catch (error) {
      return { ok: false, code: error instanceof Error ? error.message : "INVALID_MESSAGE" };
    }
  }

  async isAuthorized(source: SupportedSource, origin: string): Promise<boolean> {
    return this.authorizer.isAuthorized(source, origin);
  }
}
