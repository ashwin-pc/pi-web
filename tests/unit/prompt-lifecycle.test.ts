import { describe, expect, it } from "vitest";
import { PromptLifecycle, withSettleTimeout } from "../../server/session/promptLifecycle.js";
const failure = (message: string, status: number) => Object.assign(new Error(message), { status });

describe("prompt admission tracking", () => {
  it("confirms true preflight before SDK invocation settlement", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const tracking = lifecycle.track({ waitForAdmission: true });
    tracking.preflightResult(true, false);
    await expect(tracking.admission).resolves.toBe("confirmed");
    tracking.finish(new Error("later provider error"));
    await expect(tracking.admission).resolves.toBe("confirmed");
    expect(tracking.queuedCancellation).toBe(false);
  });
  it("rejects definitive false preflight with the actual SDK error", async () => {
    const tracking = new PromptLifecycle(failure).track({ waitForAdmission: true });
    const error = new Error("no model");
    tracking.preflightResult(false, false);
    const rejected = expect(tracking.admission).rejects.toBe(error);
    tracking.finish(error);
    await rejected;
  });
  it("rejects a handled false callback even if the SDK returns normally", async () => {
    const tracking = new PromptLifecycle(failure).track({ waitForAdmission: true });
    tracking.preflightResult(false, false);
    const rejected = expect(tracking.admission).rejects.toMatchObject({ status: 409 });
    tracking.finish();
    await rejected;
  });
  it("rejects Stop before queue mutation", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const tracking = lifecycle.track({ waitForAdmission: true });
    const rejected = expect(tracking.admission).rejects.toMatchObject({ status: 409 });
    lifecycle.stop();
    expect(() => tracking.preflightResult(true, false)).toThrow("canceled before admission");
    tracking.finish();
    await rejected;
    expect(tracking.queuedCancellation).toBe(false);
  });
  it("keeps queued Stop unknown despite false-callback unwind", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const tracking = lifecycle.track({ waitForAdmission: true });
    lifecycle.stop();
    expect(() => tracking.preflightResult(true, true)).toThrow("admission unknown");
    tracking.preflightResult(false, true);
    tracking.finish(new Error("callback unwind"));
    await expect(tracking.admission).resolves.toBe("unknown");
    expect(tracking.queuedCancellation).toBe(true);
  });
  it("returns unknown on early SDK return but keeps late callback epoch checks", async () => {
    const lifecycle = new PromptLifecycle(failure);
    const tracking = lifecycle.track({ waitForAdmission: true });
    tracking.finish();
    await expect(tracking.admission).resolves.toBe("unknown");
    lifecycle.stop();
    expect(() => tracking.preflightResult(true, false)).toThrow("canceled before admission");
    await expect(tracking.admission).resolves.toBe("unknown");
  });
  it("keeps ambiguous errors unknown and finish idempotent", async () => {
    const tracking = new PromptLifecycle(failure).track({ waitForAdmission: true });
    tracking.finish(new Error("SDK outcome uncertain"));
    tracking.preflightResult(false, false);
    tracking.finish(new Error("must not replace first outcome"));
    await expect(tracking.admission).resolves.toBe("unknown");
  });
  it("does not allocate a receipt or fence future calls in non-wait mode", () => {
    const lifecycle = new PromptLifecycle(failure);
    const tracking = lifecycle.track({ waitForAdmission: false });
    lifecycle.stop();
    expect(() => tracking.preflightResult(true, true)).toThrow("admission unknown");
    tracking.preflightResult(false, true);
    tracking.finish(); tracking.finish();
    expect(tracking.admission).toBeUndefined();
    const next = lifecycle.track({ waitForAdmission: false });
    expect(() => next.preflightResult(true, false)).not.toThrow();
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
