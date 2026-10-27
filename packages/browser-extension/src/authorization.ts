import { parseHttpsOrigin, type SiteAuthorization, type SupportedSource } from "./protocol.js";

export interface PermissionApi {
  request(details: { origins: string[] }): Promise<boolean>;
  remove(details: { origins: string[] }): Promise<boolean>;
  contains(details: { origins: string[] }): Promise<boolean>;
}

export interface AuthorizationStore {
  getAll(): Promise<SiteAuthorization[]>;
  replace(items: SiteAuthorization[]): Promise<void>;
}

export class SiteAuthorizer {
  private mutationTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly permissions: PermissionApi,
    private readonly store: AuthorizationStore
  ) {}

  async authorize(source: SupportedSource, requestedOrigin: string): Promise<SiteAuthorization> {
    const origin = parseHttpsOrigin(requestedOrigin);
    const approved = await this.permissions.request({ origins: [`${origin}/*`] });
    if (!approved) throw new Error("PERMISSION_DENIED");
    return this.recordGranted(source, origin);
  }

  async recordGranted(source: SupportedSource, requestedOrigin: string): Promise<SiteAuthorization> {
    const origin = parseHttpsOrigin(requestedOrigin);
    return this.mutate(async () => {
      if (!(await this.permissions.contains({ origins: [`${origin}/*`] }))) throw new Error("PERMISSION_REQUIRED");
      const item: SiteAuthorization = { source, origin, grantedAt: new Date().toISOString() };
      const existing = await this.store.getAll();
      await this.store.replace([
        ...existing.filter((entry) => !(entry.source === source && entry.origin === origin)),
        item
      ]);
      return item;
    });
  }

  async revoke(source: SupportedSource, requestedOrigin: string): Promise<void> {
    const origin = parseHttpsOrigin(requestedOrigin);
    return this.mutate(async () => {
      const existing = await this.store.getAll();
      const remaining = existing.filter((entry) => !(entry.source === source && entry.origin === origin));
      await this.store.replace(remaining);
      if (!remaining.some((entry) => entry.origin === origin)) {
        await this.permissions.remove({ origins: [`${origin}/*`] });
      }
    });
  }

  private mutate<T>(operation: () => Promise<T>): Promise<T> {
    // Browser storage has no atomic read-modify-write. Serialize mutations from
    // overlapping popup messages so a stale snapshot cannot restore a revocation.
    const result = this.mutationTail.then(operation);
    this.mutationTail = result.then(() => undefined, () => undefined);
    return result;
  }

  async isAuthorized(source: SupportedSource, originValue: string): Promise<boolean> {
    const origin = parseHttpsOrigin(originValue);
    const stored = (await this.store.getAll()).some(
      (entry) => entry.source === source && entry.origin === origin
    );
    return stored && (await this.permissions.contains({ origins: [`${origin}/*`] }));
  }
}
