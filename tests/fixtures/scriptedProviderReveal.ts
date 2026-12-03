/** Exact finite schedules from server/mock.ts707-761; no configurable text/timer/gate service. */
export const revealPlans = Object.freeze({
  revealFade: Object.freeze({ input: "streaming reveal fixture", chunks: Object.freeze(["Hello ", "**bold", "** world", "\n\nFinal tail."]), waits: Object.freeze([420, 420, 420, 420]) }),
  revealRapid: Object.freeze({ input: "streaming reveal rapid", chunks: Object.freeze(["Rapid", " update"]), waits: Object.freeze([120, 420]) }),
  revealDuplicate: Object.freeze({ input: "streaming reveal duplicate", chunks: Object.freeze(["Hello", " more\n\nHello"]), waits: Object.freeze([120, 420]) }),
  revealReference: Object.freeze({ input: "streaming reveal reference", chunks: Object.freeze(["[link][guide] **steady** tail", "\n\n[guide]: https://example.com"]), waits: Object.freeze([120, 420]) }),
});
export type RevealScenario = keyof typeof revealPlans;
export function isRevealScenario(value: unknown): value is RevealScenario { return typeof value === "string" && Object.hasOwn(revealPlans, value); }
export function revealFinal(scenario: RevealScenario): string {
  if (!isRevealScenario(scenario)) throw new Error("Unknown finite reveal profile");
  return revealPlans[scenario].chunks.join("");
}
export function revealChunk(scenario: RevealScenario, index: number): { readonly text: string; readonly wait: number } {
  if (!isRevealScenario(scenario) || !Number.isSafeInteger(index) || index < 0 || index >= revealPlans[scenario].chunks.length) throw new Error("Invalid finite reveal chunk");
  return Object.freeze({ text: revealPlans[scenario].chunks[index]!, wait: revealPlans[scenario].waits[index]! });
}
export function revealMappedEvents(scenario: RevealScenario): readonly unknown[] {
  if (!isRevealScenario(scenario)) throw new Error("Unknown finite reveal profile");
  return [
    { type: "message_start", role: "assistant" },
    { type: "text_start", contentIndex: 0 },
    ...revealPlans[scenario].chunks.map(delta => ({ type: "text_delta", contentIndex: 0, delta })),
    { type: "text_end", contentIndex: 0, content: revealFinal(scenario) },
    { type: "message_end", role: "assistant", content: [{ type: "text", text: revealFinal(scenario) }], stopReason: "stop" },
  ];
}
export function assertRevealMappedEvents(scenario: RevealScenario, values: readonly unknown[]): void {
  if (JSON.stringify(values) !== JSON.stringify(revealMappedEvents(scenario))) throw new Error("Actual mapped reveal receive order/content mismatch");
}
