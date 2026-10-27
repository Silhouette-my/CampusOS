import { ZjuUnifiedAuthError } from "./zjuAuthContracts";

/** Invalidates asynchronous work as well as the cached sessions cleared by logout. */
export class ZjuSessionEpoch {
  #value = 0;

  capture(): number { return this.#value; }
  invalidate(): void { this.#value++; }
  assertCurrent(value: number): void {
    if (value !== this.#value) {
      throw new ZjuUnifiedAuthError("service-verification-failed", "账号连接已变更，请重新刷新。");
    }
  }
}
