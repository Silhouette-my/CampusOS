import { describe, expect, it } from "vitest";
import { createHubDeliveryGate } from "./hubDeliveryGate";

describe("Hub delivery lifecycle gate", () => {
  it("serializes dispatch, suppresses work while suspended, and summarizes before normal wake delivery", async () => {
    const gate = createHubDeliveryGate();
    const modes: boolean[] = [];
    let active = 0;
    let maximumActive = 0;
    const deliver = async (resume: boolean) => {
      active += 1;
      maximumActive = Math.max(maximumActive, active);
      modes.push(resume);
      await Promise.resolve();
      active -= 1;
    };

    gate.suspend();
    await gate.deliver(deliver);
    expect(modes).toEqual([]);

    gate.resume(deliver);
    const normalAfterWake = gate.deliver(deliver);
    await normalAfterWake;
    expect(modes).toEqual([true, false]);
    expect(maximumActive).toBe(1);
  });

  it("keeps the wake summary pending after dispatch failure", async () => {
    const gate = createHubDeliveryGate();
    const modes: boolean[] = [];
    await expect(gate.resume(async resume => {
      modes.push(resume);
      throw new Error("notification persistence failed");
    })).rejects.toThrow("notification persistence failed");
    await gate.deliver(async resume => { modes.push(resume); });
    expect(modes).toEqual([true, true]);
  });

  it("retains a second wake that arrives while the first summary is in flight", async () => {
    const gate = createHubDeliveryGate();
    const modes: boolean[] = [];
    let release!: () => void;
    let started!: () => void;
    const inFlight = new Promise<void>(resolve => { release = resolve; });
    const firstStarted = new Promise<void>(resolve => { started = resolve; });
    const first = gate.resume(async resume => {
      modes.push(resume);
      started();
      await inFlight;
    });
    await firstStarted;
    const second = gate.resume(async resume => { modes.push(resume); });
    release();
    await Promise.all([first, second]);
    expect(modes).toEqual([true, true]);
  });

  it("does not treat an already-consumed wake as a resume failure", async () => {
    const gate = createHubDeliveryGate();
    const modes: boolean[] = [];
    const normal = gate.deliver(async resume => { modes.push(resume); });
    const wake = gate.resume(async resume => {
      if (!resume) return;
      modes.push(resume);
    });
    await Promise.all([normal, wake]);
    expect(modes).toEqual([true]);
  });
});
