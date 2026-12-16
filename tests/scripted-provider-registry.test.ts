import { describe, expect, it, vi } from "vitest";
import { createScriptedControlLookup } from "./fixtures/scripted-model-provider.js";
import { scriptedUnitFixtures } from "./fixtures/scriptedProviderUnit.js";

const fixture = scriptedUnitFixtures();

describe("shared scripted provider state", () => {
  it("shares request ordinals and held leases across extension lookup wrappers", () => {
    const f = fixture();
    vi.stubEnv("PI_WEB_SCRIPTED_PROVIDER", "owned-fixture-v1");
    vi.stubEnv("PI_WEB_SCRIPTED_ROOT", f.control.root);
    vi.stubEnv("PI_WEB_SCRIPTED_NONCE", f.control.nonce);
    const host = {};
    const first = createScriptedControlLookup(host)();
    const second = createScriptedControlLookup(host)();
    expect(second).toBe(first);
    const lease = first.acquire(f.id);
    expect(() => second.acquire(f.id)).toThrow("Overlapping");
    lease.release();
    expect(() => second.acquire(f.id)).toThrow("ordinal exhausted");
  });
  it("requires explicit fixture configuration", () => {
    vi.stubEnv("PI_WEB_SCRIPTED_PROVIDER", "");
    expect(() => createScriptedControlLookup({})()).toThrow("opt-in");
  });
});
