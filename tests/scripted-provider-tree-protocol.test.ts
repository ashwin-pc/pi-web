import type { TranscriptContext } from "@earendil-works/pi-ai";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertTreeProfileContext } from "./fixtures/scripted-model-provider.js";
import {
  API,
  inputForRequest,
  maximumRequests,
  MODEL,
  plans,
  PROVIDER,
  providerTreeError,
  requestOrdinalForScenario,
  streamFollowSeed,
  type Scenario,
} from "./fixtures/scriptedProviderControl.js";

// Synthetic ROOTLESS protocol values only; not actual SDK history, errors, navigation or native proof.
const user = (content: string) => ({ role: "user" as const, content, timestamp: 1 });
const seed = {
  role: "assistant" as const,
  api: API,
  model: MODEL,
  provider: PROVIDER,
  content: [{ type: "text" as const, text: streamFollowSeed.final }],
  stopReason: "stop" as const,
  timestamp: 2,
};
function check(values: unknown[], scenario: Scenario, request: number) {
  assertTreeProfileContext(values as TranscriptContext["messages"], scenario, request);
}

describe("error presentation and message action branch protocols ROOTLESS", () => {
  it("retains exact original finite Codex presentation JSON, not native Codex verification", () => {
    const source = readFileSync(new URL("../server/mock.ts", import.meta.url), "utf8");
    expect(source).toContain(`errorMessage: ${JSON.stringify(providerTreeError)}`);
    expect(providerTreeError).toBe(
      'Codex error: {"type":"error","error":{"type":"usage_limit_reached","message":"The usage limit has been reached","resets_in_seconds":120},"status_code":429}',
    );
    expect(plans.providerErrorTree).toEqual({ input: "provider error", final: "" });
    expect(maximumRequests("providerErrorTree")).toBe(1);
    expect(() => check([user("provider error")], "providerErrorTree", 1)).not.toThrow();
  });
  it("refuses extra users/history/tools/images/wrong input or callback for the error profile", () => {
    for (const values of [
      [],
      [user("fixture:provider-error")],
      [user("provider error"), seed],
      [user("provider error"), user("provider error")],
      [
        {
          ...user("provider error"),
          content: [
            { type: "text", text: "provider error" },
            { type: "image", data: "synthetic", mimeType: "image/png" },
          ],
        },
      ],
    ]) {
      expect(() => check(values, "providerErrorTree", 1)).toThrow();
    }
    expect(() => check([user("provider error")], "providerErrorTree", 2)).toThrow();
  });
  it.each(["messageRerun", "messageContinue"] as const)(
    "%s seeds naturally and permits only one actual second input/callback",
    (scenario) => {
      expect(inputForRequest(scenario, 1)).toBe(streamFollowSeed.input);
      expect(inputForRequest(scenario, 2)).toBe(
        scenario === "messageRerun" ? streamFollowSeed.input : "branch followup",
      );
      expect(maximumRequests(scenario)).toBe(2);
      expect(() => requestOrdinalForScenario(scenario, 3)).toThrow();
      expect(() => inputForRequest(scenario, 3)).toThrow();
      expect(() => check([user(streamFollowSeed.input)], scenario, 1)).not.toThrow();
      expect(() => check([user(streamFollowSeed.input), seed], scenario, 1)).toThrow();
    },
  );
  it("rerun context follows the new active branch, not concatenated old seed history", () => {
    expect(() => check([user(streamFollowSeed.input)], "messageRerun", 2)).not.toThrow();
    expect(() =>
      check([user(streamFollowSeed.input), seed, user(streamFollowSeed.input)], "messageRerun", 2),
    ).toThrow();
    expect(() => check([user("edited arbitrary prompt")], "messageRerun", 2)).toThrow();
  });
  it("continue model callback retains exact actual seed then branch followup; later Continue is move-only", () => {
    expect(() =>
      check([user(streamFollowSeed.input), seed, user("branch followup")], "messageContinue", 2),
    ).not.toThrow();
    expect(() => check([user("branch followup")], "messageContinue", 2)).toThrow();
    expect(() =>
      check([user(streamFollowSeed.input), seed, user("branch followup")], "messageContinue", 3),
    ).toThrow();
  });
  it("refuses wrong completed seed model/API/provider/stop/text and extra active turns", () => {
    for (const patch of [
      { model: "other" },
      { api: "other" },
      { provider: "other" },
      { stopReason: "error" },
      { content: [{ type: "text", text: "fake seed" }] },
      { content: [...seed.content, { type: "toolCall", id: "fake", name: "read", arguments: {} }] },
    ]) {
      expect(() =>
        check(
          [user(streamFollowSeed.input), { ...seed, ...patch }, user("branch followup")],
          "messageContinue",
          2,
        ),
      ).toThrow();
    }
    expect(() =>
      check(
        [user(streamFollowSeed.input), seed, user("branch followup"), user("extra")],
        "messageContinue",
        2,
      ),
    ).toThrow();
    expect(() => check([user(streamFollowSeed.input)], "plain", 1)).toThrow();
  });
  it("does not change old providerError bytes/guard or broaden other profile ordinals", () => {
    expect(plans.providerError).toEqual({
      input: "fixture:provider-error",
      final: "fixture provider failure",
    });
    expect(maximumRequests("providerError")).toBe(1);
    for (const scenario of [
      "plain",
      "providerError",
      "providerErrorTree",
      "messageRerun",
      "messageContinue",
    ] as const)
      expect(() => requestOrdinalForScenario(scenario, 3)).toThrow();
    expect(maximumRequests("quotePairs")).toBe(3);
    expect(maximumRequests("queueThree")).toBe(4);
  });
});
