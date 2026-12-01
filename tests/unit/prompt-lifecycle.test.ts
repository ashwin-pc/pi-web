import { describe, expect, it } from "vitest";
import { PromptLifecycle, withSettleTimeout } from "../../server/session/promptLifecycle.js";
const failure = (message: string, status: number) => Object.assign(new Error(message), { status });

describe("prompt lifecycle", () => {
  it("cancels late preflight without fencing subsequent invocations", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const epoch = lifecycle.epoch;
    const old = lifecycle.begin();
    lifecycle.stop();
    expect(() => lifecycle.admitted(epoch, false)).toThrow("canceled before admission");
    const next = lifecycle.begin();
    expect(() => lifecycle.admitted(lifecycle.epoch, false)).not.toThrow();
    old.finish(); next.finish();
    await lifecycle.settle();
  });
  it("reports queued cancellation as unknown without a sticky queue lock", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const epoch = lifecycle.epoch;
    const old = lifecycle.begin();
    lifecycle.stop();
    expect(() => lifecycle.admitted(epoch, true)).toThrow("admission unknown");
    old.finish();
    const next = lifecycle.begin();
    lifecycle.admitted(lifecycle.epoch, true);
    next.finish();
    await lifecycle.settle();
  });
  it("waits for owned operations independently of raw SDK idle", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const token = lifecycle.begin();
    let done = false;
    const waiting = lifecycle.settle().then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    token.finish(); await waiting;
    expect(done).toBe(true);
  });
  it("bounds only the caller wait, without fencing or abandoning the operation", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const token = lifecycle.begin();
    await expect(withSettleTimeout(lifecycle.settle(), "Interruption", 5, failure)).rejects.toMatchObject({ status: 503 });
    const next = lifecycle.begin(); next.finish();
    token.finish();
    await withSettleTimeout(lifecycle.settle(), "Interruption", 100, failure);
  });
});
