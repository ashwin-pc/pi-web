import { describe, expect, it } from "vitest";
import type { TranscriptContext } from "@earendil-works/pi-ai";
import { plans, inputForRequest, maximumRequests, isClosedCommandScenario } from "./fixtures/scriptedProviderControl.js";
import { assertAutomaticThinkingContext, isFinalOnlyPresentationScenario } from "./fixtures/scripted-model-provider.js";

// ROOTLESS finite profile checks only: no actual SDK receipt is claimed here.
const context = (messages: unknown[]) => messages as TranscriptContext["messages"];
const user = (text: string) => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
describe("approved API event transport profile ROOTLESS", () => {
  it("keeps the original automatic profile unchanged and closes the new literal", () => {
    expect(plans.apiEventApproved).toEqual({ ...plans.thinkingCardAutomatic, input: "thinking card" });
    expect(plans.thinkingCardAutomatic.input).toBe("please show a thinking card");
    expect(plans.apiEventApproved.automaticMilliseconds).toBe(800);
    expect(maximumRequests("apiEventApproved")).toBe(1);
    expect(inputForRequest("apiEventApproved", 1)).toBe("thinking card");
    expect(isClosedCommandScenario("apiEventApproved")).toBe(true);
    expect(isFinalOnlyPresentationScenario("apiEventApproved")).toBe(false);
    for (const ordinal of [0, 2, -1, 1.5, NaN]) expect(() => inputForRequest("apiEventApproved", ordinal)).toThrow();
  });
  it("admits only the genuine first text-only user context for its selected profile", () => {
    expect(() => assertAutomaticThinkingContext(context([user("thinking card")]), 1, "apiEventApproved")).not.toThrow();
    for (const messages of [[], [user(plans.thinkingCardAutomatic.input)], [user(" thinking card")], [user("thinking card"), user("thinking card")], [{ ...user("thinking card"), content: [...user("thinking card").content, { type: "image", data: "no", mimeType: "image/png" }] }]]) {
      expect(() => assertAutomaticThinkingContext(context(messages), 1, "apiEventApproved")).toThrow();
    }
    expect(() => assertAutomaticThinkingContext(context([user("thinking card")]), 2, "apiEventApproved")).toThrow();
    expect(() => assertAutomaticThinkingContext(context([user("thinking card")]), 1)).toThrow();
    expect(() => assertAutomaticThinkingContext(context([user(plans.thinkingCardAutomatic.input)]), 1)).not.toThrow();
  });
});
