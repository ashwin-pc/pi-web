import type { TranscriptContext } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import {
  API,
  MODEL,
  PROVIDER,
  inputForRequest,
  maximumRequests,
  plans,
} from "./fixtures/scriptedProviderControl.js";
import {
  assertCustomAbortedAssistant,
  assertCustomMessageContext,
  assertCustomMessageHistory,
  assertCustomMessageHook,
  assertCustomMessageInput,
  assertCustomMessageRecord,
  customMessagePayload,
  customMessagePlan,
  customMessageTimings,
  customMessageWait,
} from "./fixtures/scriptedProviderCustomMessage.js";

// Finite validator inputs only; no SDK/AgentSession/event/history producer.
const identity = { provider: PROVIDER, model: MODEL, api: API };
const converted: TranscriptContext["messages"] = [
  { role: "user", content: [{ type: "text", text: "slow live message kinds" }], timestamp: 1 },
  { role: "user", content: [{ type: "text", text: "hello from an extension" }], timestamp: 2 },
];
const customRecord = { role: "custom", ...customMessagePayload(), timestamp: 2 };
const aborted = {
  role: "assistant",
  ...identity,
  content: [{ type: "text", text: "" }],
  stopReason: "aborted",
};
const history = [
  { role: "user", entryId: "sample-user", raw: converted[0] },
  { role: "custom", entryId: "sample-custom", parentEntryId: "sample-user", raw: customRecord },
  { role: "assistant", entryId: "sample-assistant", parentEntryId: "sample-custom", raw: aborted },
];

describe("custom card finite public-hook protocol ROOTLESS", () => {
  it("retains exact opaque reference payload, original timings and one request eligibility", () => {
    expect(plans.customMessageCard).toBe(customMessagePlan);
    expect(maximumRequests("customMessageCard")).toBe(1);
    expect(inputForRequest("customMessageCard", 1)).toBe(customMessagePlan.input);
    for (const ordinal of [0, 2, NaN, 1.5])
      expect(() => inputForRequest("customMessageCard", ordinal)).toThrow();
    expect(customMessageTimings).toEqual({ hook: 650, prefix: 500, hold: 60_000 });
    expect(customMessagePayload()).toEqual({
      customType: "probe",
      content: "hello from an extension",
      display: true,
      details: {
        source: "mock-extension",
        workers: [{ sessionId: "mock-worker-1", name: "mock worker", status: "ok" }],
      },
    });
  });
  it("refuses unadmitted, duplicate, wrong literal and image-bearing public hooks", () => {
    expect(() =>
      assertCustomMessageInput(
        customMessagePlan.input,
        "interactive",
        undefined,
        true,
        false,
        false,
      ),
    ).not.toThrow();
    for (const [text, source, mode, idle, busy, admitted] of [
      ["foreign", "interactive", undefined, true, false, false],
      [customMessagePlan.input, "extension", undefined, true, false, false],
      [customMessagePlan.input, "interactive", "steer", false, true, false],
      [customMessagePlan.input, "interactive", "followUp", false, true, false],
      [customMessagePlan.input, "interactive", undefined, false, false, false],
      [customMessagePlan.input, "interactive", undefined, true, true, false],
      [customMessagePlan.input, "interactive", undefined, true, false, true],
    ] as const) {
      expect(() => assertCustomMessageInput(text, source, mode, idle, busy, admitted)).toThrow();
    }
    expect(() =>
      assertCustomMessageHook(customMessagePlan.input, undefined, true, false),
    ).not.toThrow();
    expect(() => assertCustomMessageHook(customMessagePlan.input, [], true, false)).not.toThrow();
    for (const [prompt, images, admitted, claimed] of [
      ["other", undefined, true, false],
      [customMessagePlan.input, ["image"], true, false],
      [customMessagePlan.input, undefined, false, false],
      [customMessagePlan.input, undefined, true, true],
    ] as const) {
      expect(() => assertCustomMessageHook(prompt, images, admitted, claimed)).toThrow();
    }
  });
  it("requires actual SDK custom-to-user conversion, not only a matching last user", () => {
    expect(() => assertCustomMessageContext(converted, 1)).not.toThrow();
    for (const messages of [
      converted.slice(1),
      [...converted].reverse(),
      [...converted, ...converted],
      [converted[0], customRecord],
      [converted[0], { ...converted[1], content: [{ type: "text", text: "foreign" }] }],
      [
        converted[0],
        {
          ...converted[1],
          content: [...(converted[1]!.content as object[]), { type: "image", data: "invalid" }],
        },
      ],
    ]) {
      expect(() =>
        assertCustomMessageContext(messages as TranscriptContext["messages"], 1),
      ).toThrow();
    }
    for (const ordinal of [0, 2, 1.5, NaN])
      expect(() => assertCustomMessageContext(converted, ordinal)).toThrow();
  });
  it("independently validates stored SDK custom identity/display/details and real entry identities", () => {
    expect(() => assertCustomMessageRecord(customRecord)).not.toThrow();
    expect(() => assertCustomMessageHistory(history, identity, false)).not.toThrow();
    for (const patch of [
      { customType: "foreign" },
      { display: false },
      { content: "different" },
      { details: {} },
      { timestamp: undefined },
    ])
      expect(() => assertCustomMessageRecord({ ...customRecord, ...patch })).toThrow();
    for (const messages of [
      history.slice(1),
      [...history, history[1]!],
      [history[0]!, { ...history[1]!, entryId: "sample-user" }, history[2]!],
    ])
      expect(() => assertCustomMessageHistory(messages, identity, false)).toThrow();
  });
  it("permits only source-backed aborted storage shapes, not guessed successful/extra output", () => {
    expect(() => assertCustomAbortedAssistant(aborted, identity, false)).not.toThrow();
    for (const content of [
      [],
      [{ type: "text", text: "" }],
      [{ type: "text", text: customMessagePlan.final }],
    ])
      expect(() =>
        assertCustomAbortedAssistant({ ...aborted, content }, identity, true),
      ).not.toThrow();
    for (const patch of [
      { model: "foreign" },
      { api: "foreign" },
      { provider: "foreign" },
      { stopReason: "stop" },
      { content: [{ type: "text", text: "invented" }] },
    ])
      expect(() =>
        assertCustomAbortedAssistant({ ...aborted, ...patch }, identity, true),
      ).toThrow();
    expect(() =>
      assertCustomAbortedAssistant({ ...aborted, content: [] }, identity, false),
    ).toThrow();
    expect(() => assertCustomMessageHistory(history.slice(0, 2), identity, false)).toThrow();
  });
  it("never manufactures an AbortSignal or waits after an actual native cancellation", async () => {
    const controller = new AbortController();
    controller.abort(new Error("finite native cancellation"));
    await expect(customMessageWait("hold", () => 35_000, controller.signal)).rejects.toThrow(
      "finite native cancellation",
    );
    await expect(
      customMessageWait("hold", () => 35_000, { aborted: false } as AbortSignal),
    ).rejects.toThrow("exposed native");
    await expect(customMessageWait("unknown" as never, () => 35_000)).rejects.toThrow(
      "Unknown finite",
    );
  });
});
