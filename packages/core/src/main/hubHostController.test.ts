import { describe, expect, it, vi } from "vitest";
import { createHubHostController, type ManagedHubHost } from "./hubHostController";

const hostFixture = () => {
  let closed = false;
  const host: ManagedHubHost = {
    listClients: () => [{ clientId: "local-cli", scopes: ["today"] }],
    close: vi.fn(async () => { closed = true; })
  };
  return { host, isClosed: () => closed };
};

describe("Hub local host controller", () => {
  it("uses a saved preference before the legacy environment opt-in", async () => {
    const start = vi.fn(async () => hostFixture().host);
    const store = { read: vi.fn(async () => false as boolean | null), write: vi.fn(async () => undefined) };
    const controller = createHubHostController({ store, envEnabled: true, directory: "/private/hub", start });
    expect(await controller.initialize()).toMatchObject({ enabled: false, available: false, directory: null });
    expect(start).not.toHaveBeenCalled();

    store.read.mockResolvedValue(null);
    const legacy = createHubHostController({ store, envEnabled: true, directory: "/private/hub", start });
    expect(await legacy.initialize()).toMatchObject({ enabled: true, available: true, directory: "/private/hub" });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("serializes toggles, avoids duplicate hosts, closes credentials on disable and starts fresh on re-enable", async () => {
    const first = hostFixture();
    const second = hostFixture();
    let releaseStart!: (value: ManagedHubHost) => void;
    let signalStarted!: () => void;
    const started = new Promise<void>(resolve => { signalStarted = resolve; });
    const start = vi.fn()
      .mockImplementationOnce(() => new Promise<ManagedHubHost>(resolve => { releaseStart = resolve; signalStarted(); }))
      .mockResolvedValueOnce(second.host);
    const writes: boolean[] = [];
    const controller = createHubHostController({
      store: { read: async () => false, write: async enabled => { writes.push(enabled); } },
      envEnabled: false, directory: "/private/hub", start
    });
    await controller.initialize();
    const enabling = controller.setEnabled(true);
    await started;
    const disabling = controller.setEnabled(false);
    releaseStart(first.host);
    await expect(enabling).resolves.toMatchObject({ enabled: true });
    await expect(disabling).resolves.toMatchObject({ enabled: false });
    expect(first.isClosed()).toBe(true);
    expect(start).toHaveBeenCalledTimes(1);

    await controller.setEnabled(true);
    expect(start).toHaveBeenCalledTimes(2);
    expect(writes).toEqual([true, false, true]);
    await controller.close();
    expect(second.isClosed()).toBe(true);
  });

  it("keeps failed startup disabled and exposes a bounded error code", async () => {
    const writes: boolean[] = [];
    const controller = createHubHostController({
      store: { read: async () => false, write: async enabled => { writes.push(enabled); } },
      envEnabled: false, directory: "/private/hub", start: async () => { throw new Error("UNSAFE_RUNTIME_DIRECTORY"); }
    });
    await controller.initialize();
    await expect(controller.setEnabled(true)).rejects.toThrow("UNSAFE_RUNTIME_DIRECTORY");
    expect(controller.status()).toMatchObject({ enabled: false, available: false, directory: null, error: "UNSAFE_RUNTIME_DIRECTORY" });
    expect(writes).toEqual([false]);
  });
});
