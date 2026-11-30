import { describe, expect, it } from "vitest";
import { PromptLifecycle } from "../../server/session/promptLifecycle.js";
const gate = () => new PromptLifecycle((message, status, recoveryRequired) => Object.assign(new Error(message), { status, recoveryRequired }));

describe("prompt lifecycle ownership", () => {
  it("distinguishes admitted prompts from canceled preflight and rejects old epochs", () => {
    const f = gate();
    const admitted = f.begin(); f.admitted(admitted, f.epoch, false);
    const epoch = f.epoch; const preflight = f.begin(); f.stop();
    expect(f.requiresRecovery({ isIdle: true, pendingMessageCount: 0 })).toBe(true);
    expect(() => f.admitted(preflight, epoch, false)).toThrow("canceled");
    preflight.finish();
    expect(f.requiresRecovery({})).toBe(false);
    expect(f.hasWork).toBe(true); // admitted invocation is still owned
    admitted.finish(); expect(f.hasWork).toBe(false);
  });

  it("reconciles user queue ambiguity only after canceled preflight settles and known idle/zero", () => {
    const f = gate(); const token = f.begin(); const epoch = f.epoch;
    f.stop(); expect(() => f.admitted(token, epoch, true)).toThrow("canceled");
    expect(f.requiresRecovery({ isIdle: true, pendingMessageCount: 0 })).toBe(true);
    token.finish();
    for (const state of [{}, { isIdle: true }, { pendingMessageCount: 0 }, { isIdle: false, pendingMessageCount: 0 }, { isIdle: true, pendingMessageCount: 1 }]) {
      expect(f.requiresRecovery(state)).toBe(true);
    }
    expect(f.requiresRecovery({ isIdle: true, pendingMessageCount: 0 })).toBe(false);
  });

  it("keeps one retirement owner through timeout and late settlement", async () => {
    const f = gate(); const token = f.begin();
    const retirement = f.retire(() => f.settle());
    expect(f.retire(async () => { throw new Error("must not replace owner"); })).toBe(retirement);
    await expect(f.wait(retirement, "Disposal", 5)).rejects.toMatchObject({ status: 503, recoveryRequired: true });
    expect(() => f.begin()).toThrow("closing");
    expect(f.retirement).toBe(retirement);
    token.finish(); await retirement;
  });

  it("permits another retirement attempt on the same runtime after settled rejection", async () => {
    const f = gate();
    await expect(f.retire(async () => { throw new Error("abort rejected"); })).rejects.toThrow("abort rejected");
    expect(() => f.begin()).toThrow("closing");
    await f.retire(async () => {});
  });
});
