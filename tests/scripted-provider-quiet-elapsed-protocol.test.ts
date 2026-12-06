import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { sdkBudgetLimits, quietElapsedPlan, assertQuietElapsedPlan, assertQuietContext, assertQuietObservations, type QuietHello, type QuietEvent } from "./fixtures/scriptedProviderQuietElapsed.js";
import { ScriptedLifecycleBudget } from "./fixtures/scriptedProviderHostApp.js";

// ROOTLESS protocol/source-contract examples only; not elapsed/native/SDK evidence.
describe("finite quiet elapsed protocol ROOTLESS", () => {
  it("selects fixed budgets before construction without renewing elapsed work", () => {
    let now = 100;
    const standard = new ScriptedLifecycleBudget(() => now);
    const quiet = new ScriptedLifecycleBudget(() => now, "quietElapsed");
    expect(sdkBudgetLimits("standard")).toEqual({ work: 35_000, life: 55_000 });
    expect([standard.workDeadline, standard.deadline]).toEqual([35_100, 55_100]);
    expect([quiet.workDeadline, quiet.deadline]).toEqual([65_100, 85_100]);
    now = 35_100;
    expect(() => standard.remaining("work")).toThrow();
    expect(quiet.remaining("work", 65_000)).toBe(30_000);
    now = 65_100; expect(() => quiet.remaining("work")).toThrow();
    expect(quiet.remaining("cleanup", 85_000)).toBe(20_000);
    expect(() => sdkBudgetLimits("arbitrary" as "standard")).toThrow();
    expect(Object.isFrozen(quietElapsedPlan)).toBe(true);
  });
  it("requires exact nonce-bound plan, one genuine unseeded user and native signal", () => {
    const plan = { version: 1, nonce: "nonce", sessionId: "actual-current", profile: "quietElapsed" };
    expect(() => assertQuietElapsedPlan(plan, "nonce", "actual-current")).not.toThrow();
    for (const altered of [{ ...plan, nonce: "wrong" }, { ...plan, sessionId: "older" }, { ...plan, hold: 100_000 }, { ...plan, profile: "standard" }]) expect(() => assertQuietElapsedPlan(altered, "nonce", "actual-current")).toThrow();
    const signal = new AbortController(); const user = { role: "user", content: [{ type: "text", text: "quiet runtime" }] };
    expect(() => assertQuietContext([user], 1, signal.signal)).not.toThrow();
    expect(() => assertQuietContext([user, user], 1, signal.signal)).toThrow();
    expect(() => assertQuietContext([user], 2, signal.signal)).toThrow();
    expect(() => assertQuietContext([user], 1, {})).toThrow();
    signal.abort(); expect(() => assertQuietContext([user], 1, signal.signal)).toThrow();
  });
  it("requires natural clock continuity across the original four document phases", () => {
    const input = 1000; const startedAt = new Date(1100).toISOString(); const lastActivityAt = new Date(1200).toISOString();
    const running = { sessionId: "current", sessionName: "Current mock session", sessionFile: "/owned/current", runtimeStartedAt: startedAt, runtimeLastActivityAt: lastActivityAt,
      isStreaming: true, runtime: { isRunning: true, pendingMessageCount: 0, startedAt, lastActivityAt } };
    const hellos: QuietHello[] = [
      { receivedAt: 900, payload: { ...running, isStreaming: false } },
      { receivedAt: 31_300, payload: running },
      { receivedAt: 31_400, payload: { sessionId: "older", sessionName: "Older mock session", sessionFile: "/owned/older", runtime: { isRunning: false } } },
      { receivedAt: 31_500, payload: running },
    ];
    const events: QuietEvent[] = [{ receivedAt: 1150, payload: { sessionId: "current", event: { type: "agent_start", startedAt } } }];
    const verify = (h = hellos, e = events) => assertQuietObservations("current", "older", input, 31_600, h, e);
    expect(() => verify()).not.toThrow();
    // Native declareToolChanges emits real system metadata start/end before the model.
    const systemEnd: QuietEvent = { receivedAt: 1155, payload: { sessionId: "current", event: { type: "message_end", message: { role: "system", content: "", timestamp: 1120, toolsAdded: [{ name: "fixture_echo" }] } } } };
    expect(() => verify(hellos, [...events, systemEnd])).not.toThrow();
    expect(() => verify(hellos, [...events, { ...systemEnd, payload: { sessionId: "current", event: { type: "message_end", message: { role: "system", content: "", timestamp: 1120, invented: true } } } }])).toThrow();
    expect(() => verify(hellos, [...events, { receivedAt: 2000, payload: { sessionId: "current", event: { type: "message_end", message: { role: "assistant", content: [] } } } }])).toThrow("type=message_end; role=assistant");
    expect(() => verify(hellos, [...events, { receivedAt: 2000, payload: { sessionId: "current", event: { type: "agent_end" } } }])).toThrow("type=agent_end");
    // A delayed Node request observer may run AFTER the native server start.
    // Only the public browser/network start epoch is causal input evidence.
    const requestObservation = { nativeStartTime: input + 0.75, callbackDeliveredAt: 5000 };
    expect(requestObservation.callbackDeliveredAt).toBeGreaterThan(Date.parse(startedAt));
    expect(() => assertQuietObservations("current", "older", requestObservation.nativeStartTime, 31_600, hellos, events)).not.toThrow();
    const preAged = { ...running, runtimeStartedAt: new Date(900).toISOString() };
    expect(() => assertQuietObservations("current", "older", requestObservation.nativeStartTime, 31_600,
      hellos.map((row, index) => index === 1 || index === 3 ? { ...row, payload: preAged } : row), events)).toThrow();
    expect(() => verify(hellos.map((row, index) => index === 1 ? { ...row, receivedAt: 5000 } : row))).toThrow();
    expect(() => verify(hellos.map((row, index) => index === 3 ? { ...row, payload: { ...running, runtimeStartedAt: new Date(2000).toISOString() } } : row))).toThrow();
    expect(() => verify(hellos, [...events, { receivedAt: 2000, payload: { sessionId: "current", event: { type: "message_update", assistantMessageEvent: { type: "text_delta", delta: "unexpected" } } } }])).toThrow();
    expect(() => verify(hellos, [...events, ...events])).toThrow();
  });
  it("keeps transport wait/defaults, original oracles and security resource ceilings scoped", () => {
    const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
    const control = read("./fixtures/scriptedProviderControl.ts");
    expect(control).toContain('profile === "quietElapsed" ? quietElapsedPlan.hold : 15_000');
    expect(control).toContain('this.binding(sessionId).scenario === "quietRuntime"');
    expect(control).toContain('assertQuietElapsedPlan(this.read("quiet-elapsed.json"), this.nonce, sessionId)');
    const body = read("./e2e/sdk-quiet-elapsed-bindings.spec.ts");
    expect(body.indexOf("prepareQuietElapsed(app, page)")).toBeLessThan(body.indexOf("test.skip("));
    expect(body).toContain('"Timer regression is covered once on desktop."');
    expect(body).toContain("timeout: quietElapsedPlan.firstAssertion");
    expect(body.indexOf('toBeHidden();')).toBeLessThan(body.indexOf("await fixture.drainAndVerify()"));
    expect(body).not.toContain("waitForTimeout");
    expect(body).not.toContain("release(");
    expect(body).not.toContain("app.abort(");
    const page = read("./e2e/helpers/scriptedProviderPage.ts");
    const quiet = page.slice(page.indexOf("static async prepareQuietElapsed("), page.indexOf("static async prepareRunningTimer("));
    expect(quiet).toContain("inputRequest?.timing().startTime");
    expect(quiet).toContain("stopRequest?.timing().startTime");
    expect(quiet).toContain("{ cause: errors[0] }");
    expect(quiet).toContain("Quiet native browser ownership/input/Stop mismatch");
    expect(quiet.indexOf("await app.quietElapsedDrain")).toBeLessThan(quiet.indexOf("inputRequest?.timing().startTime"));
    expect(quiet).not.toContain("inputAt = Date.now()");
    expect(quiet).not.toContain("stopAt = Date.now()");
  });
});
