import { describe, expect, it, vi } from "vitest";
import { PromptLifecycle, withSettleTimeout } from "../../server/session/promptLifecycle.js";
const failure = (message: string, status: number) => Object.assign(new Error(message), { status });

describe("prompt admission tracking", () => {
  const track = (lifecycle: PromptLifecycle, waitForAdmission = true) => {
    const cancelStarted = vi.fn();
    return { tracking: lifecycle.track({ waitForAdmission, cancelStarted }), cancelStarted };
  };
  it.each(["started", "handled"] as const)("confirms a %s prompt before SDK invocation settlement", async disposition => {
    const { tracking, cancelStarted } = track(new PromptLifecycle(failure));
    tracking.preflightResult(disposition, false);
    await expect(tracking.admission).resolves.toBe("confirmed");
    tracking.finish(new Error("later provider error"));
    await expect(tracking.admission).resolves.toBe("confirmed");
    expect(tracking.queuedCancellation).toBe(false);
    expect(cancelStarted).not.toHaveBeenCalled();
  });
  it("rejects with the actual SDK error when the SDK reports no disposition", async () => {
    const { tracking } = track(new PromptLifecycle(failure));
    const error = new Error("no model");
    const rejected = expect(tracking.admission).rejects.toBe(error);
    tracking.finish(error);
    await rejected;
  });
  it("rejects Stop before a handled prompt", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const { tracking, cancelStarted } = track(lifecycle);
    const rejected = expect(tracking.admission).rejects.toMatchObject({ status: 409 });
    lifecycle.stop();
    expect(() => tracking.preflightResult("handled", false)).toThrow("canceled before admission");
    tracking.finish();
    await rejected;
    expect(tracking.queuedCancellation).toBe(false);
    expect(cancelStarted).not.toHaveBeenCalled();
  });
  it("stops a run the SDK started after Stop, without throwing into the SDK", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const { tracking, cancelStarted } = track(lifecycle);
    lifecycle.stop();
    expect(() => tracking.preflightResult("started", false)).not.toThrow();
    expect(cancelStarted).toHaveBeenCalledOnce();
    tracking.finish();
    await expect(tracking.admission).resolves.toBe("confirmed");
    expect(tracking.queuedCancellation).toBe(false);
  });
  it("keeps queued Stop unknown", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const { tracking, cancelStarted } = track(lifecycle);
    lifecycle.stop();
    expect(() => tracking.preflightResult("queued", true)).toThrow("admission unknown");
    tracking.finish(new Error("callback unwind"));
    await expect(tracking.admission).resolves.toBe("unknown");
    expect(tracking.queuedCancellation).toBe(true);
    expect(cancelStarted).not.toHaveBeenCalled();
  });
  it("returns unknown on early SDK return but keeps late callback epoch checks", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const { tracking, cancelStarted } = track(lifecycle);
    tracking.finish();
    await expect(tracking.admission).resolves.toBe("unknown");
    lifecycle.stop();
    expect(() => tracking.preflightResult("started", false)).not.toThrow();
    expect(cancelStarted).toHaveBeenCalledOnce();
    await expect(tracking.admission).resolves.toBe("unknown");
  });
  it("keeps the first outcome: finish is idempotent", async () => {
    const { tracking } = track(new PromptLifecycle(failure));
    const first = new Error("SDK rejected the prompt");
    const rejected = expect(tracking.admission).rejects.toBe(first);
    tracking.finish(first);
    tracking.finish(new Error("must not replace first outcome"));
    await rejected;
  });
  it("does not allocate a receipt or fence future calls in non-wait mode", () => {
    const lifecycle = new PromptLifecycle(failure);
    const { tracking } = track(lifecycle, false);
    lifecycle.stop();
    expect(() => tracking.preflightResult("queued", true)).toThrow("admission unknown");
    tracking.finish(); tracking.finish();
    expect(tracking.admission).toBeUndefined();
    const next = track(lifecycle, false).tracking;
    expect(() => next.preflightResult("handled", false)).not.toThrow();
    next.finish();
  });
});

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
