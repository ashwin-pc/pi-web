import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  fixtureInputGuard,
  scriptedControlFromEnvironment,
} from "./fixtures/scripted-model-provider.js";
import { plans, sessionKey, TOOLS } from "./fixtures/scriptedProviderControl.js";
import { model, scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";
const fixture = scriptedUnitFixtures();
describe("scripted input and gate guards", () => {
  it("public input guard handles unnamed, unbound, wrong-model/tool, overlapping and replay inputs BEFORE auto-name", () => {
    const f = fixture("plain", false);
    const ctx = { model, isIdle: () => true, sessionManager: { getSessionId: () => f.id } };
    const pi = { getActiveTools: () => [...TOOLS], getSessionName: () => "Fixture plain" };
    const input = { type: "input" as const, source: "rpc" as const, text: plans.plain.input };
    expect(
      fixtureInputGuard({ ...pi, getSessionName: () => undefined }, f.control, input, ctx),
    ).toEqual({ action: "handled" });
    expect(
      fixtureInputGuard(pi, f.control, input, {
        ...ctx,
        sessionManager: { getSessionId: () => randomUUID() },
      }),
    ).toEqual({ action: "handled" });
    expect(
      fixtureInputGuard(pi, f.control, input, { ...ctx, model: { ...model, api: "wrong" } }),
    ).toEqual({ action: "handled" });
    expect(
      fixtureInputGuard({ ...pi, getActiveTools: () => ["bash"] }, f.control, input, ctx),
    ).toEqual({ action: "handled" });
    expect(fixtureInputGuard(pi, f.control, input, { ...ctx, isIdle: () => false })).toEqual({
      action: "handled",
    });
    expect(f.control.has(f.id, 1, "request")).toBe(false);
    expect(fixtureInputGuard(pi, f.control, input, ctx)).toEqual({ action: "continue" });
    expect(fixtureInputGuard(pi, f.control, input, ctx)).toEqual({ action: "handled" });
  });
  it("requires exact explicit extension opt-in before any registration", () => {
    vi.stubEnv("PI_WEB_SCRIPTED_PROVIDER", "");
    expect(() => scriptedControlFromEnvironment()).toThrow("Fixture opt-in missing");
  });
  it("rejects traversal/non-session keys and an unbound actual UUID", () => {
    const f = fixture();
    expect(() => sessionKey("../escape")).toThrow();
    expect(() => f.control.binding(randomUUID())).toThrow();
    expect(() => f.control.bind(f.id, "plain")).toThrow();
  });
  it("an old owner's repeated release cannot release a new owner", () => {
    const f = fixture("twoTurn");
    const first = f.control.acquire(f.id);
    first.release();
    const second = f.control.acquire(f.id);
    first.release();
    expect(f.control.busy(f.id)).toBe(true);
    second.release();
    expect(f.control.busy(f.id)).toBe(false);
  });
  it("rejects unknown and terminal gate values at the runtime boundary", () => {
    const f = fixture("stream");
    f.control.mark(f.id, 1, "prefix");
    expect(() => f.control.release(f.id, 1, "other")).toThrow("Unknown fixture gate");
    f.control.mark(f.id, 1, "done");
    expect(() => f.control.release(f.id, 1, "model")).toThrow("retired");
  });
  it("rejects early, duplicate, foreign-plan and invalid-ordinal gate releases", () => {
    const f = fixture("stream");
    expect(() => f.control.release(f.id, 1, "model")).toThrow();
    expect(() => f.control.release(f.id, 1, "tool")).toThrow();
    f.control.mark(f.id, 1, "prefix");
    f.control.release(f.id, 1, "model");
    expect(() => f.control.release(f.id, 1, "model")).toThrow();
    expect(() => f.control.release(f.id, 3, "model")).toThrow();
  });
});
