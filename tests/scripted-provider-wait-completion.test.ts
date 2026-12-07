import { describe, expect, it, vi } from "vitest";
import { createScriptedWaitCompletion, createScriptedPredicateWait, scriptedWaitFailureContext, type ScriptedWaitFailureContext, scriptedWaitObservation as observation, type ScriptedWaitCompletion } from "./fixtures/scriptedProviderControl.js";

type Cleanup = { clearTimer: () => void; closeWatcher: () => void; removeAbortListener: () => void };
function completion(overrides: Partial<Cleanup> = {}, withSignal = true, settle?: { resolve: () => void; reject: (error: unknown) => void }) {
  const order: string[] = [];
  const clearTimer = vi.fn(() => { order.push("timer"); overrides.clearTimer?.(); });
  const closeWatcher = vi.fn(() => { order.push("watcher"); overrides.closeWatcher?.(); });
  const removeAbortListener = vi.fn(() => { order.push("signal"); overrides.removeAbortListener?.(); });
  const resolve = vi.fn(() => { order.push("resolve"); settle?.resolve(); });
  const reject = vi.fn((error: unknown) => { order.push("reject"); settle?.reject(error); });
  const finish = createScriptedWaitCompletion({ clearTimer, closeWatcher, removeAbortListener: withSignal ? removeAbortListener : undefined, resolve, reject });
  return { finish, order, clearTimer, closeWatcher, removeAbortListener, resolve, reject };
}
function expectCleanupOnce(observed: ReturnType<typeof completion>, withSignal = true): void {
  expect(observed.clearTimer).toHaveBeenCalledTimes(1); expect(observed.closeWatcher).toHaveBeenCalledTimes(1);
  expect(observed.removeAbortListener).toHaveBeenCalledTimes(withSignal ? 1 : 0);
}
function expectCauses(actual: unknown, expected: readonly unknown[]): void {
  expect(actual).toBeInstanceOf(AggregateError);
  if (!(actual instanceof AggregateError)) throw new Error("Missing aggregate");
  expect(actual.errors).toHaveLength(expected.length);
  expected.forEach((cause, index) => expect(actual.errors[index]).toBe(cause));
}

describe("wait failure context — explicit synthetic values, not SDK/native timing evidence", () => {
  const context: ScriptedWaitFailureContext = Object.freeze({ sessionId: "11111111-1111-4111-8111-111111111111", request: 4, marker: "done", allocationMode: "standard-min15000-global",
    capturedR: 15_000, initialGlobalRemaining: 29_000, controlDeadline: 35_000, initialWall: 6_000, initialMonotonic: 1_250.5, failureWall: 21_003, failureMonotonic: 16_253.75 });
  it("retains supplied tuple and captured clocks/R in bounded ASCII and keeps the original failure", () => {
    const primary = new Error("original"); const wrapped = scriptedWaitFailureContext(primary, context);
    expect(wrapped).toBeInstanceOf(AggregateError);
    if (!(wrapped instanceof AggregateError)) throw new Error("Missing diagnostic wrapper");
    expectCauses(wrapped, [primary]); expect(wrapped.cause).toBe(primary);
    expect(wrapped.message.length).toBeLessThan(4096); expect(/[^\x20-\x7e]/.test(wrapped.message)).toBe(false);
    const decoded = JSON.parse(wrapped.message.slice("[scripted-wait-failure-context] ".length)); expect(decoded).toEqual(context);
  });
  it("preserves recursive first cause and EVERY original ordered cleanup/secondary failure", () => {
    const root = new Error("first cause"); const primary = new Error("primary", { cause: root }); const timer = new Error("timer"); const listener = new Error("listener");
    const original = new AggregateError([primary, timer, listener], "original aggregate");
    const wrapped = scriptedWaitFailureContext(original, context);
    expectCauses(wrapped, [original]); expectCauses(original, [primary, timer, listener]);
    if (!(wrapped instanceof AggregateError)) throw new Error("Missing diagnostic wrapper");
    expect(wrapped.cause).toBe(root); expect(primary.cause).toBe(root); expect(Object.hasOwn(original, "cause")).toBe(false);
  });
  it("falls back to the identical original on invalid context, injection, overflow or diagnostic lookup failure", () => {
    const primary = new Error("original");
    for (const invalid of [{ ...context, sessionId: "bad\nsecret" }, { ...context, sessionId: "x".repeat(5000) }, { ...context, request: 2 }, { ...context, marker: "input" }, { ...context, allocationMode: "extend" },
      { ...context, capturedR: 15_001 }, { ...context, capturedR: NaN }, { ...context, initialGlobalRemaining: 14_999 }, { ...context, failureWall: Infinity }, { ...context, initialWall: Number.MAX_VALUE }]) {
      expect(scriptedWaitFailureContext(primary, invalid as ScriptedWaitFailureContext)).toBe(primary);
    }
    const bad = Object.defineProperty({ ...context }, "failureWall", { get() { throw new Error("synthetic diagnostic getter"); } });
    expect(scriptedWaitFailureContext(primary, bad)).toBe(primary);
    const causeGetter = Object.defineProperty(new Error("original getter"), "cause", { get() { throw new Error("must not invoke"); } });
    expect(scriptedWaitFailureContext(causeGetter, context)).toBe(causeGetter);
  });
  it("zero remaining expires before any predicate and diagnostic formatting cannot extend it", () => {
    const predicate = vi.fn(() => true); const resolve = vi.fn(); const reject = vi.fn();
    const progress = createScriptedPredicateWait({ remaining: 0, controlDeadline: 1_000, initialMonotonic: 10, predicate, resolve, reject });
    progress.inspect("initial", { monotonic: 10, wall: 1_000 });
    expect(predicate).not.toHaveBeenCalled(); expect(resolve).not.toHaveBeenCalled(); expect(reject).toHaveBeenCalledTimes(1);
    const primary = reject.mock.calls[0]?.[0]; const wrapped = scriptedWaitFailureContext(primary, { ...context, capturedR: 0, initialGlobalRemaining: 0, controlDeadline: 1_000, initialWall: 1_000, initialMonotonic: 10, failureWall: 1_001, failureMonotonic: 11 });
    expectCauses(wrapped, [primary]); progress.inspect("poll", { monotonic: 20, wall: 1_010 });
    expect(predicate).not.toHaveBeenCalled(); expect(reject).toHaveBeenCalledTimes(1);
  });
});

describe("canonical scripted wait completion — pure synthetic cleanup faults, not native failure evidence", () => {
  it("cleans in order before resolving exactly once", async () => {
    let resolve!: () => void; let reject!: (error: unknown) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    const observed = completion({}, true, { resolve, reject });
    observed.finish({ ok: true }); observed.finish({ ok: true }); observed.finish({ ok: false, error: new Error("late") });
    expectCleanupOnce(observed); expect(observed.order).toEqual(["timer", "watcher", "signal", "resolve"]);
    expect(observed.resolve).toHaveBeenCalledTimes(1); expect(observed.reject).not.toHaveBeenCalled();
    await expect(promise).resolves.toBeUndefined(); // synchronous assertions above fail promptly if completion was skipped
  });
  it("rejects with identical primary after clean cleanup", () => {
    const primary = new Error("primary"); const observed = completion();
    observed.finish({ ok: false, error: primary });
    expectCleanupOnce(observed); expect(observed.order).toEqual(["timer", "watcher", "signal", "reject"]);
    expect(observed.resolve).not.toHaveBeenCalled(); expect(observed.reject).toHaveBeenCalledTimes(1);
    expect(observed.reject.mock.calls[0]?.[0]).toBe(primary);
  });
  it("readiness plus watcher-close throw still attempts listener cleanup and rejects, not hangs", async () => {
    const cause = new Error("synthetic close");
    let resolve!: () => void; let reject!: (error: unknown) => void;
    const promise = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
    const observed = completion({ closeWatcher: () => { throw cause; } }, true, { resolve, reject });
    expect(() => observed.finish({ ok: true })).not.toThrow();
    expectCleanupOnce(observed); expect(observed.order).toEqual(["timer", "watcher", "signal", "reject"]);
    expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toBe(cause);
    expect(observed.resolve).not.toHaveBeenCalled();
    await expect(promise).rejects.toBe(cause);
  });
  it("timer-clear throw cannot skip watcher or listener cleanup", () => {
    const cause = new Error("synthetic timer"); const observed = completion({ clearTimer: () => { throw cause; } });
    expect(() => observed.finish({ ok: true })).not.toThrow();
    expectCleanupOnce(observed); expect(observed.order).toEqual(["timer", "watcher", "signal", "reject"]);
    expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toBe(cause); expect(observed.resolve).not.toHaveBeenCalled();
  });
  it("signal-removal throw preserves its exact sole cause", () => {
    const cause = new Error("synthetic listener"); const observed = completion({ removeAbortListener: () => { throw cause; } });
    expect(() => observed.finish({ ok: true })).not.toThrow();
    expectCleanupOnce(observed); expect(observed.order).toEqual(["timer", "watcher", "signal", "reject"]);
    expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toBe(cause); expect(observed.resolve).not.toHaveBeenCalled();
  });
  it("no-signal wait does not invent listener removal", () => {
    const observed = completion({ removeAbortListener: () => { throw new Error("must not run"); } }, false);
    observed.finish({ ok: true }); expectCleanupOnce(observed, false);
    expect(observed.order).toEqual(["timer", "watcher", "resolve"]); expect(observed.resolve).toHaveBeenCalledTimes(1); expect(observed.reject).not.toHaveBeenCalled();
  });
  it("aggregates all cleanup-only failures in timer/watcher/signal order", () => {
    const timer = new Error("timer"); const watcher = new Error("watcher"); const signal = new Error("signal");
    const observed = completion({ clearTimer: () => { throw timer; }, closeWatcher: () => { throw watcher; }, removeAbortListener: () => { throw signal; } });
    expect(() => observed.finish({ ok: true })).not.toThrow();
    expectCleanupOnce(observed); expect(observed.order).toEqual(["timer", "watcher", "signal", "reject"]);
    expect(observed.reject).toHaveBeenCalledTimes(1); expectCauses(observed.reject.mock.calls[0]?.[0], [timer, watcher, signal]); expect(observed.resolve).not.toHaveBeenCalled();
  });
  it("retains primary first and every cleanup failure afterward without callback escape", () => {
    const primary = new Error("primary"); const timer = new Error("timer"); const watcher = new Error("watcher"); const signal = new Error("signal");
    const observed = completion({ clearTimer: () => { throw timer; }, closeWatcher: () => { throw watcher; }, removeAbortListener: () => { throw signal; } });
    expect(() => observed.finish({ ok: false, error: primary })).not.toThrow();
    expectCleanupOnce(observed); expect(observed.order).toEqual(["timer", "watcher", "signal", "reject"]);
    expect(observed.reject).toHaveBeenCalledTimes(1); expectCauses(observed.reject.mock.calls[0]?.[0], [primary, timer, watcher, signal]); expect(observed.resolve).not.toHaveBeenCalled();
  });
  it.each([undefined, null, false, 0, ""])("explicit falsy primary %j is rejection, never success", primary => {
    const observed = completion(); observed.finish({ ok: false, error: primary });
    expectCleanupOnce(observed); expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toBe(primary); expect(observed.resolve).not.toHaveBeenCalled();
  });
  it.each([undefined, null, false, 0, ""])("falsy cleanup throw %j retains exact sole cause", cause => {
    const observed = completion({ closeWatcher: () => { throw cause; } });
    expect(() => observed.finish({ ok: true })).not.toThrow();
    expectCleanupOnce(observed); expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toBe(cause); expect(observed.resolve).not.toHaveBeenCalled();
  });
  it.each([true, false])("reentrant and duplicate callbacks cannot resettle/reclose initial success=%j", ok => {
    const primary = new Error("original"); const late = new Error("late"); let finish!: (outcome: ScriptedWaitCompletion) => void;
    const observed = completion({ closeWatcher: () => { finish({ ok: true }); finish({ ok: false, error: late }); } }); finish = observed.finish;
    observed.finish(ok ? { ok: true } : { ok: false, error: primary });
    observed.finish({ ok: true }); observed.finish({ ok: false, error: late });
    expectCleanupOnce(observed); expect(observed.order).toEqual(["timer", "watcher", "signal", ok ? "resolve" : "reject"]);
    expect(observed.resolve).toHaveBeenCalledTimes(ok ? 1 : 0); expect(observed.reject).toHaveBeenCalledTimes(ok ? 0 : 1);
    if (!ok) expect(observed.reject.mock.calls[0]?.[0]).toBe(primary);
  });
});

// Opaque diagnostic keys only: no Control/waiter/SDK simulation and no filesystem allocation.
const observationMetadata = Object.freeze({ root: "/synthetic/control", nonce: "00000000-0000-0000-0000-000000000000", dev: 1, ino: 2, uid: 3 });
const observationSession = "00000000-0000-0000-0000-000000000001";
function observationOwner(metadata: { root: string; nonce: string; dev: number; ino: number; uid: number } = observationMetadata): object {
  return Object.freeze({ root: metadata.root, nonce: metadata.nonce, identity: Object.freeze({ dev: metadata.dev, ino: metadata.ino, uid: metadata.uid }) });
}
function observedRoot(index = 1, stage = observation.createStage()) {
  const key = observation.register(stage, `${index.toString(16).padStart(64, "0")}-1`, observationMetadata);
  const owner = observationOwner(); expect(key).toBeDefined(); expect(observation.bind(key, owner)).toBe(true);
  return { key, owner, stage };
}
function observedWait(owner: object, kind: "marker" | "model" | "tool" = "marker", request = 1, sessionId = observationSession) {
  return observation.begin(owner, { kind, label: kind === "marker" ? "prefix" : kind, request, sessionId, listener: kind !== "marker" });
}

describe("same canonical wait observer — explicit finite pure memory binding", () => {
  it("disabled observation has no rows and does not change canonical completion", () => {
    const owner = observationOwner(); const keys = Reflect.ownKeys(owner);
    expect(observedWait(owner)).toBeUndefined();
    const resolve = vi.fn(); const reject = vi.fn();
    createScriptedWaitCompletion({ clearTimer() {}, closeWatcher() {}, resolve, reject })({ ok: true });
    expect(resolve).toHaveBeenCalledTimes(1); expect(reject).not.toHaveBeenCalled(); expect(Reflect.ownKeys(owner)).toEqual(keys);
  });
  it("records initial false then poll true/check/claim/cleanup/resolve invocation", () => {
    const root = observedRoot(); const wait = observedWait(root.owner);
    for (const stage of ["prechecked", "progress", "timed", "listening"]) observation.record(wait, { point: "setup", stage });
    observation.record(wait, { point: "inspect", origin: "initial" }); observation.record(wait, { point: "check" });
    observation.record(wait, { point: "predicate", origin: "initial", outcome: "false" });
    observation.record(wait, { point: "inspect", origin: "poll" }); observation.record(wait, { point: "check" });
    observation.record(wait, { point: "predicate", origin: "poll", outcome: "true" });
    const resolve = vi.fn(); const reject = vi.fn();
    createScriptedWaitCompletion({ clearTimer() {}, closeWatcher() {}, resolve, reject, observation: wait })({ ok: true }, "poll");
    const row = observation.snapshot(root.key)?.waits[0];
    expect(row).toMatchObject({ initial: "false", poll: "true", polls: 1, checks: 2, cleanup: ["returned", "returned", "na"], settlement: "resolve-invoked", saturated: false });
    expect(row?.claim?.slice(0, 2)).toEqual(["poll", true]); expect(resolve).toHaveBeenCalledTimes(1); expect(reject).not.toHaveBeenCalled();
  });
  it("records initial true and first claim without losing reentrant duplicates or exact cleanup cause", () => {
    const root = observedRoot(); const wait = observedWait(root.owner); const cause = new Error("synthetic close");
    observation.record(wait, { point: "inspect", origin: "initial" }); observation.record(wait, { point: "check" });
    observation.record(wait, { point: "predicate", origin: "initial", outcome: "true" });
    const reject = vi.fn(); const resolve = vi.fn(); const removed = vi.fn(); let finish!: ReturnType<typeof createScriptedWaitCompletion>;
    finish = createScriptedWaitCompletion({ clearTimer() {}, closeWatcher() { finish({ ok: false, error: "late" }, "abort"); throw cause; }, removeAbortListener: removed, resolve, reject, observation: wait });
    expect(() => finish({ ok: true }, "initial")).not.toThrow(); finish({ ok: false, error: "later" }, "deadline");
    const row = observation.snapshot(root.key)?.waits[0];
    expect(row).toMatchObject({ initial: "true", duplicates: 2, cleanup: ["returned", "threw", "returned"], settlement: "reject-invoked" });
    expect(row?.claim?.slice(0, 2)).toEqual(["initial", true]); expect(reject.mock.calls[0]?.[0]).toBe(cause); expect(reject).toHaveBeenCalledTimes(1); expect(removed).toHaveBeenCalledTimes(1); expect(resolve).not.toHaveBeenCalled();
  });
  it("distinguishes original signal-check failure from predicate-check failure", () => {
    const root = observedRoot(); const first = observedWait(root.owner); const second = observedWait(root.owner, "model");
    observation.record(first, { point: "inspect", origin: "initial" }); observation.record(first, { point: "predicate", origin: "initial", outcome: "signal-threw" });
    observation.record(second, { point: "inspect", origin: "poll" }); observation.record(second, { point: "check" }); observation.record(second, { point: "predicate", origin: "poll", outcome: "predicate-threw" });
    expect(observation.snapshot(root.key)?.waits).toMatchObject([{ initial: "signal-threw", checks: 0 }, { poll: "predicate-threw", checks: 1 }]);
  });
  it("keeps root, explicit owner, session, gate and request tokens separate without auto-adoption", () => {
    const first = observedRoot(1); const second = observedRoot(2); const registryOwner = observationOwner(); const cold = observationOwner();
    expect(observedWait(cold)).toBeUndefined(); expect(observation.bind(first.key, registryOwner)).toBe(true); expect(observation.bind(first.key, registryOwner)).toBe(true);
    observedWait(first.owner, "marker", 1); observedWait(registryOwner, "model", 2, "00000000-0000-0000-0000-000000000002"); observedWait(second.owner, "tool", 1);
    expect(observation.snapshot(first.key)).toMatchObject({ owners: 2, sessions: 2, waits: [{ owner: 1, session: 1, request: 1, kind: "marker" }, { owner: 2, session: 2, request: 2, kind: "model" }] });
    expect(observation.snapshot(second.key)?.waits).toMatchObject([{ owner: 1, session: 1, kind: "tool" }]);
    const wrong = observationOwner({ ...observationMetadata, ino: 999 }); expect(observation.bind(second.key, wrong)).toBe(false); expect(observedWait(wrong)).toBeUndefined();
  });
  it("freeze prevents late appends and reassociation while original completion still executes", () => {
    const root = observedRoot(); const wait = observedWait(root.owner); observation.record(wait, { point: "inspect", origin: "initial" });
    observation.freeze(root.key); const before = observation.snapshot(root.key);
    observation.record(wait, { point: "inspect", origin: "poll" }); expect(observedWait(root.owner)).toBeUndefined();
    const resolve = vi.fn(); createScriptedWaitCompletion({ clearTimer() {}, closeWatcher() {}, resolve, reject() {}, observation: wait })({ ok: true }, "initial");
    expect(resolve).toHaveBeenCalledTimes(1); expect(observation.snapshot(root.key)).toEqual(before);
    const next = observedRoot(2); expect(observation.bind(next.key, root.owner)).toBe(false); expect(observation.snapshot(root.key)).toEqual(before);
    observation.release(root.key); expect(observedWait(root.owner)).toBeUndefined();
  });
  it("saturates poll counters and wait/owner caps honestly without changing completion", () => {
    const root = observedRoot(); const wait = observedWait(root.owner);
    for (let count = 0; count < 260; count++) observation.record(wait, { point: "inspect", origin: "poll" });
    for (let count = 1; count < 8; count++) expect(observedWait(root.owner)).toBeDefined();
    expect(observedWait(root.owner)).toBeUndefined(); expect(observation.bind(root.key, observationOwner())).toBe(true); expect(observation.bind(root.key, observationOwner())).toBe(false);
    expect(observation.snapshot(root.key)?.overflow).toBe(true); expect(observation.snapshot(root.key)?.waits[0]).toMatchObject({ polls: 255, saturated: true });
    const reject = vi.fn(); const primary = new Error("original"); createScriptedWaitCompletion({ clearTimer() {}, closeWatcher() {}, resolve() {}, reject, observation: wait })({ ok: false, error: primary }, "deadline");
    expect(reject).toHaveBeenCalledTimes(1); expect(reject.mock.calls[0]?.[0]).toBe(primary);
  });
  it("caps stage registrations and rejects duplicate allocation IDs", () => {
    const stage = observation.createStage();
    for (let index = 0; index < 96; index++) expect(observation.register(stage, `${index.toString(16).padStart(64, "0")}-1`, observationMetadata)).toBeDefined();
    expect(observation.register(stage, `${"f".repeat(64)}-1`, observationMetadata)).toBeUndefined();
    const root = observedRoot(); expect(observation.register(root.stage, `${"1".padStart(64, "0")}-1`, observationMetadata)).toBeUndefined();
  });
  it("malformed recording becomes unavailable, not a changed runtime failure", () => {
    const root = observedRoot(); const wait = observedWait(root.owner); observation.record(wait, { point: "cleanup", slot: 99, state: "entered" });
    const primary = new Error("primary"); const reject = vi.fn();
    expect(() => createScriptedWaitCompletion({ clearTimer() {}, closeWatcher() {}, resolve() {}, reject, observation: wait })({ ok: false, error: primary }, "deadline")).not.toThrow();
    expect(observation.snapshot(root.key)?.unavailable).toBe(true); expect(reject.mock.calls[0]?.[0]).toBe(primary);
  });
  it("PASS is silent and failed combined encoding preserves quiet data without paths/nonces", () => {
    const root = observedRoot(); observedWait(root.owner); observation.freeze(root.key);
    const payload = { taskHash: "a".repeat(64), cutoff: "2026-01-01T00:00:00.000Z", roots: [observation.snapshot(root.key)], quiet: { events: [], complete: true, unavailable: false, overflow: false } };
    expect(observation.encode(false, payload, 4096)).toBeUndefined(); const text = observation.encode(true, payload, 4096); expect(text).toBeDefined();
    expect(Buffer.byteLength(text!) + 1).toBeLessThanOrEqual(4096); const decoded: unknown = JSON.parse(text!.slice("[scripted-control-wait-progress] ".length));
    expect(decoded).toMatchObject({ complete: true, omitted: 0, quiet: { events: [] } }); expect(text).not.toContain(observationMetadata.root); expect(text).not.toContain(observationMetadata.nonce); expect(text).not.toContain(observationSession);
  });
  it("trims whole rows with explicit omissions and suppresses output with no valid budget", () => {
    const first = observedRoot(1); const second = observedRoot(2);
    for (const root of [first, second]) for (let index = 0; index < 8; index++) observedWait(root.owner);
    const roots = [observation.snapshot(first.key), observation.snapshot(second.key)];
    const payload = { taskHash: "a".repeat(64), cutoff: "2026-01-01T00:00:00.000Z", roots, quiet: { events: [], unavailable: false, overflow: false } };
    const text = observation.encode(true, payload, 1800); expect(text).toBeDefined(); expect(Buffer.byteLength(text!) + 1).toBeLessThanOrEqual(1800);
    const decoded: unknown = JSON.parse(text!.slice("[scripted-control-wait-progress] ".length)); expect(decoded).toMatchObject({ partial: true, complete: false });
    expect(roots.map(root => root?.waits.length)).toEqual([8, 8]); expect(observation.encode(true, payload, 1)).toBeUndefined();
    const missing = observation.encode(true, { ...payload, roots: [undefined] }, 4096); expect(missing).toContain('"unavailable":true');
  });
  it("binding refuses accessor metadata without invoking it or auto-adopting its owner", () => {
    const root = observedRoot(); const getter = vi.fn(() => { throw new Error("must not run"); });
    const foreign = Object.create(null) as object;
    Object.defineProperties(foreign, { root: { get: getter }, nonce: { value: observationMetadata.nonce }, identity: { value: { dev: 1, ino: 2, uid: 3 } } });
    expect(observation.bind(root.key, foreign)).toBe(false); expect(getter).not.toHaveBeenCalled(); expect(observedWait(foreign)).toBeUndefined();
    expect(observation.snapshot(root.key)?.unavailable).toBe(true);
  });
  it("setup failure retains the last allocated progress stage rather than inventing completion", () => {
    const root = observedRoot(); const wait = observedWait(root.owner);
    observation.record(wait, { point: "setup", stage: "prechecked" }); observation.record(wait, { point: "setup", stage: "progress" });
    observation.record(wait, { point: "setup", stage: "failed" });
    expect(observation.snapshot(root.key)?.waits[0]).toMatchObject({ setup: "progress", setupFailed: true, initial: "none", checks: 0, claim: null, settlement: "none" });
  });
});

function polling(predicate: () => boolean, options: Partial<Pick<Parameters<typeof createScriptedPredicateWait>[0], "remaining" | "controlDeadline" | "initialMonotonic" | "signal" | "observation">> = {}) {
  const resolve = vi.fn(); const reject = vi.fn(); const deadline = vi.fn(); const progress = vi.fn(); const listener = vi.fn();
  const wait = createScriptedPredicateWait({ remaining: 15_000, controlDeadline: 56_000, initialMonotonic: 100, ...options, predicate, resolve, reject });
  wait.allocated(0, deadline); wait.allocated(1, progress); if (options.signal) wait.allocated(2, listener);
  return { wait, resolve, reject, deadline, progress, listener };
}
describe("same canonical polling decisions — explicit tick inputs, no timer/fs/clock mocks", () => {
  it("initial readiness cancels both allocated timers and resolves immediately", () => {
    const predicate = vi.fn(() => true); const observed = polling(predicate);
    observed.wait.inspect("initial", { monotonic: 100, wall: 1000 });
    expect(predicate).toHaveBeenCalledTimes(1); expect(observed.resolve).toHaveBeenCalledTimes(1); expect(observed.reject).not.toHaveBeenCalled();
    expect(observed.deadline).toHaveBeenCalledTimes(1); expect(observed.progress).toHaveBeenCalledTimes(1); expect(observed.listener).not.toHaveBeenCalled();
  });
  it("initial false then poll true uses the same predicate without any notification", () => {
    let ready = false; const predicate = vi.fn(() => ready); const observed = polling(predicate);
    observed.wait.inspect("initial", { monotonic: 100, wall: 1000 }); expect(observed.resolve).not.toHaveBeenCalled();
    ready = true; observed.wait.inspect("poll", { monotonic: 120, wall: 1020 });
    expect(predicate).toHaveBeenCalledTimes(2); expect(observed.resolve).toHaveBeenCalledTimes(1); expect(observed.reject).not.toHaveBeenCalled();
    expect(observed.deadline).toHaveBeenCalledTimes(1); expect(observed.progress).toHaveBeenCalledTimes(1);
  });
  it("false stays pending without cleanup or settlement", () => {
    const predicate = vi.fn(() => false); const observed = polling(predicate);
    observed.wait.inspect("initial", { monotonic: 100, wall: 1000 }); observed.wait.inspect("poll", { monotonic: 120, wall: 1020 });
    expect(predicate).toHaveBeenCalledTimes(2); expect(observed.wait.isClaimed()).toBe(false); expect(observed.resolve).not.toHaveBeenCalled(); expect(observed.reject).not.toHaveBeenCalled();
    expect(observed.deadline).not.toHaveBeenCalled(); expect(observed.progress).not.toHaveBeenCalled();
  });
  it("predicate/guard error is terminal with identical primary, not false or try-later", () => {
    const primary = new Error("guard failed"); const predicate = vi.fn(() => { throw primary; }); const observed = polling(predicate);
    expect(() => observed.wait.inspect("initial", { monotonic: 100, wall: 1000 })).not.toThrow();
    observed.wait.inspect("poll", { monotonic: 120, wall: 1020 });
    expect(predicate).toHaveBeenCalledTimes(1); expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toBe(primary); expect(observed.resolve).not.toHaveBeenCalled();
  });
  it("real aborted signal prevents predicate and abort route settles once", () => {
    const controller = new AbortController(); const predicate = vi.fn(() => true); const observed = polling(predicate, { signal: controller.signal });
    controller.abort(); observed.wait.inspect("initial", { monotonic: 100, wall: 1000 });
    const primary: unknown = observed.reject.mock.calls[0]?.[0]; expect(primary).toBeInstanceOf(Error); expect((primary as Error).message).toBe("fixture aborted");
    observed.wait.abort(); observed.wait.expire(); expect(predicate).not.toHaveBeenCalled(); expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toBe(primary);
    expect(observed.deadline).toHaveBeenCalledTimes(1); expect(observed.progress).toHaveBeenCalledTimes(1); expect(observed.listener).toHaveBeenCalledTimes(1);
  });
  it("original15s R expires at/past its monotonic boundary while55s wall deadline is still future", () => {
    for (const monotonic of [15_100, 15_101]) {
      const predicate = vi.fn(() => true); const observed = polling(predicate);
      observed.wait.inspect("poll", { monotonic, wall: 16_000 });
      expect(predicate).not.toHaveBeenCalled(); expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toMatchObject({ message: "Fixture control deadline exceeded" });
    }
  });
  it("absolute Control deadline independently expires before the monotonic R", () => {
    for (const wall of [56_000, 56_001]) {
      const predicate = vi.fn(() => true); const observed = polling(predicate);
      observed.wait.inspect("poll", { monotonic: 120, wall });
      expect(predicate).not.toHaveBeenCalled(); expect(observed.reject.mock.calls[0]?.[0]).toMatchObject({ message: "Fixture control deadline exceeded" });
    }
  });
  it("false polls never refresh original R even if wall time moves backward", () => {
    const predicate = vi.fn(() => false); const observed = polling(predicate);
    observed.wait.inspect("initial", { monotonic: 100, wall: 1000 }); observed.wait.inspect("poll", { monotonic: 15_090, wall: 900 });
    observed.wait.inspect("poll", { monotonic: 15_100, wall: 800 });
    expect(predicate).toHaveBeenCalledTimes(2); expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toMatchObject({ message: "Fixture control deadline exceeded" });
  });
  it("both timer cancellations and listener cleanup run independently with primary-first exact causes", () => {
    const controller = new AbortController(); const primary = new Error("predicate"); const timer = new Error("deadline cleanup"); const progress = new Error("progress cleanup"); const listener = new Error("listener cleanup");
    const order: string[] = []; const reject = vi.fn();
    const wait = createScriptedPredicateWait({ remaining: 15_000, controlDeadline: 56_000, initialMonotonic: 100, signal: controller.signal,
      predicate() { throw primary; }, resolve() {}, reject });
    wait.allocated(0, () => { order.push("deadline"); throw timer; }); wait.allocated(1, () => { order.push("progress"); throw progress; }); wait.allocated(2, () => { order.push("listener"); throw listener; });
    expect(() => wait.inspect("initial", { monotonic: 100, wall: 1000 })).not.toThrow();
    expect(order).toEqual(["deadline", "progress", "listener"]); expectCauses(reject.mock.calls[0]?.[0], [primary, timer, progress, listener]); expect(reject).toHaveBeenCalledTimes(1);
  });
  it("partial setup failure cleans every allocated slot, including uncertain listener attachment", () => {
    for (const slots of [[1], [0, 1, 2]] as const) {
      const primary = new Error("setup"); const reject = vi.fn(); const cleanups = [vi.fn(), vi.fn(), vi.fn()] as const;
      const wait = createScriptedPredicateWait({ remaining: 15_000, controlDeadline: 56_000, initialMonotonic: 100, predicate: vi.fn(() => false), resolve() {}, reject });
      for (const slot of slots) wait.allocated(slot, cleanups[slot]);
      wait.setupFailed(primary); wait.setupFailed(new Error("late"));
      for (const slot of [0, 1, 2] as const) expect(cleanups[slot]).toHaveBeenCalledTimes(slots.some(value => value === slot) ? 1 : 0);
      expect(reject).toHaveBeenCalledTimes(1); expect(reject.mock.calls[0]?.[0]).toBe(primary);
    }
  });
  it("late queued/reentrant ticks and deadline/abort callbacks are inert before predicate work", () => {
    const predicate = vi.fn(() => true); const resolve = vi.fn(); const reject = vi.fn();
    const wait = createScriptedPredicateWait({ remaining: 15_000, controlDeadline: 56_000, initialMonotonic: 100, predicate, resolve, reject });
    const cleanup = vi.fn(() => wait.inspect("poll", { monotonic: 120, wall: 1020 })); wait.allocated(1, cleanup);
    wait.inspect("initial", { monotonic: 100, wall: 1000 }); wait.inspect("poll", { monotonic: 200, wall: 1100 }); wait.expire(); wait.abort();
    expect(predicate).toHaveBeenCalledTimes(1); expect(cleanup).toHaveBeenCalledTimes(1); expect(resolve).toHaveBeenCalledTimes(1); expect(reject).not.toHaveBeenCalled();
  });
  it("production inspection records initial/poll and progress cleanup truthfully, not native callbacks", () => {
    const root = observedRoot(); const token = observedWait(root.owner); let ready = false;
    const observed = polling(() => ready, { observation: token });
    observed.wait.inspect("initial", { monotonic: 100, wall: 1000 }); ready = true; observed.wait.inspect("poll", { monotonic: 120, wall: 1020 });
    const row = observation.snapshot(root.key)?.waits[0];
    expect(row).toMatchObject({ initial: "false", poll: "true", polls: 1, checks: 2, cleanupKinds: ["deadline-timer", "progress-timer", "abort-listener"], cleanup: ["returned", "returned", "na"], settlement: "resolve-invoked" });
    expect(row?.claim?.slice(0, 2)).toEqual(["poll", true]); expect(row).not.toHaveProperty("callbacks"); expect(row).not.toHaveProperty("callback");
  });
  it("independent hard-stop callback terminates a false wait without any later poll", () => {
    const predicate = vi.fn(() => false); const observed = polling(predicate);
    observed.wait.inspect("initial", { monotonic: 100, wall: 1000 }); observed.wait.expire();
    observed.wait.inspect("poll", { monotonic: 120, wall: 1020 });
    expect(predicate).toHaveBeenCalledTimes(1); expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toMatchObject({ message: "Fixture control deadline exceeded" });
    expect(observed.deadline).toHaveBeenCalledTimes(1); expect(observed.progress).toHaveBeenCalledTimes(1); expect(observed.resolve).not.toHaveBeenCalled();
  });
  it("existing abort callback terminates a pending wait and cancels both progress sources once", () => {
    const controller = new AbortController(); const predicate = vi.fn(() => false); const observed = polling(predicate, { signal: controller.signal });
    observed.wait.inspect("initial", { monotonic: 100, wall: 1000 }); observed.wait.abort(); observed.wait.abort(); observed.wait.expire();
    observed.wait.inspect("poll", { monotonic: 120, wall: 1020 });
    expect(predicate).toHaveBeenCalledTimes(1); expect(observed.reject).toHaveBeenCalledTimes(1); expect(observed.reject.mock.calls[0]?.[0]).toMatchObject({ message: "fixture aborted" });
    expect(observed.deadline).toHaveBeenCalledTimes(1); expect(observed.progress).toHaveBeenCalledTimes(1); expect(observed.listener).toHaveBeenCalledTimes(1); expect(observed.resolve).not.toHaveBeenCalled();
  });
});
