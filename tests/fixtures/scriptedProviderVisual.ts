import type { TranscriptContext } from "@earendil-works/pi-ai";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
import { assertSessionDefaultsStartup, type SessionDefaultsStartup } from "./scriptedProviderSessionDefaults.js";
export const visualInputs = Object.freeze({ visualMermaid: "Map the launch handoff as a Mermaid diagram.", visualQuote: "Draft the decision note in markdown.", visualQueue: "Review the research notes slowly while I prepare a redirect." });
export type VisualScenario = keyof typeof visualInputs;
export function isVisualScenario(value: unknown): value is VisualScenario { return typeof value === "string" && Object.hasOwn(visualInputs, value); }
export type VisualAllocationScenario = VisualScenario | "compactionVisual" | "visualRecovery";
export function isVisualAllocationScenario(value: unknown): value is VisualAllocationScenario { return isVisualScenario(value) || value === "compactionVisual" || value === "visualRecovery"; }
export const visualQueuedInputs = Object.freeze(["Steer toward the customer evidence first.", "Then summarize the unresolved questions."]);
export const visualInitialDelay = 2500;
export const visualName = "Launch research workspace";
export interface VisualPlan { readonly version: 1; readonly nonce: string; readonly scenario: VisualAllocationScenario; readonly rootId: string; readonly cwd: string; readonly sessionRoot: string }
export interface VisualRegistry { readonly plan: VisualPlan; readonly root: SessionDefaultsStartup; readonly created?: SessionDefaultsStartup }
export function assertVisualRegistry(registry: VisualRegistry, identity: { provider: string; model: string; api: string; extensionPath: string }): void {
  const { plan, root, created } = registry;
  if (plan.version !== 1 || !isVisualAllocationScenario(plan.scenario) || !plan.cwd.startsWith("/") || !plan.sessionRoot.startsWith("/")) throw new Error("Invalid visual allocation plan");
  for (const [index, item] of [root, ...(created ? [created] : [])].entries()) {
    assertSessionDefaultsStartup(item, plan.nonce);
    if (item.sessionId !== (index === 0 ? plan.rootId : created!.sessionId) || item.cwd !== plan.cwd || item.observedName !== null
      || item.reason !== (index === 0 ? "startup" : "new") || item.previousSessionFile !== (index === 0 ? null : root.sessionFile)
      || item.sessionFile === null || !item.sessionFile.startsWith(plan.sessionRoot + "/")
      || item.provider !== identity.provider || item.model !== identity.model || item.api !== identity.api || item.extensionPath !== identity.extensionPath
      || index === 1 && (item.sessionId === root.sessionId || item.sessionFile === root.sessionFile)) throw new Error("Actual visual startup lineage/source refused");
  }
}
/** SDK agent-loop polls steering before its first request and after each completed turn;
 * follow-up is selected only after steering is drained. No forced callback count. */
export function assertVisualContext(messages: TranscriptContext["messages"], scenario: VisualScenario, request: number, final: string,
  identity: { provider: string; model: string; api: string }, admittedQueued: number): void {
  if (!isVisualScenario(scenario) || !Number.isInteger(admittedQueued) || admittedQueued < 0 || admittedQueued > 2 || scenario !== "visualQueue" && admittedQueued !== 0) throw new Error("Visual scenario/admission bound refused");
  messages.filter(item => item.role === "system").forEach(assertImageArtifactSystem);
  const turns = messages.filter(item => item.role !== "system");
  const expected = [visualInputs[scenario], ...(scenario === "visualQueue" ? visualQueuedInputs : [])];
  const users = turns.filter(item => item.role === "user"); const assistants = turns.filter(item => item.role === "assistant");
  if (!Number.isInteger(request) || request < 1 || request > (scenario === "visualQueue" ? 3 : 1) || assistants.length !== request - 1
    || users.length < 1 || users.length > 1 + admittedQueued || turns.length !== users.length + assistants.length || turns.at(-1)?.role !== "user") throw new Error("Visual context role/ordinal refused");
  users.forEach((item, index) => {
    if (typeof item.content === "string" ? item.content !== expected[index] : JSON.stringify(item.content) !== JSON.stringify([{ type: "text", text: expected[index] }])) throw new Error("Visual context input order/source refused");
  });
  assistants.forEach(item => {
    if (item.provider !== identity.provider || item.model !== identity.model || item.api !== identity.api || item.stopReason !== "stop"
      || JSON.stringify(item.content) !== JSON.stringify([{ type: "text", text: final }])) throw new Error("Visual prior assistant source refused");
  });
  const roles = turns.map(item => item.role).join(",");
  const allowed = scenario !== "visualQueue" ? ["user"] : request === 1 ? ["user", "user,user"]
    : request === 2 ? ["user,assistant,user", "user,user,assistant,user"] : ["user,assistant,user,assistant,user"];
  if (!allowed.includes(roles)) throw new Error("Visual queue lineage not produced by finite steering/follow-up flow");
}
