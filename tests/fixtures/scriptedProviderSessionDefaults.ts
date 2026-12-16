import type { TranscriptContext } from "@earendil-works/pi-ai";

export const sessionDefaultsPlans = Object.freeze({
  sessionDefaultsPin: Object.freeze({
    input: "leave the pinned tab nonempty",
    final: "Mock response.",
    allocations: 2,
    inputs: Object.freeze(["leave the pinned tab nonempty", null] as const),
  }),
  sessionDefaultsReuse: Object.freeze({
    input: "A is now work in progress",
    final: "Mock response.",
    allocations: 3,
    inputs: Object.freeze([
      "A is now work in progress",
      "B is deliberately unpinned work",
      null,
    ] as const),
  }),
});
export type SessionDefaultsScenario = keyof typeof sessionDefaultsPlans;
export function isSessionDefaultsScenario(value: unknown): value is SessionDefaultsScenario {
  return typeof value === "string" && Object.hasOwn(sessionDefaultsPlans, value);
}
export interface SessionDefaultsPlan {
  readonly version: 1;
  readonly nonce: string;
  readonly scenario: SessionDefaultsScenario;
  readonly rootId: string;
  readonly cwd: string;
  readonly sessionRoot: string;
}
export interface SessionDefaultsStartup {
  readonly version: 1;
  readonly nonce: string;
  readonly sessionId: string;
  readonly reason: string;
  readonly cwd: string;
  readonly previousSessionFile: string | null;
  readonly sessionFile: string | null;
  readonly observedName: string | null;
  readonly provider: string;
  readonly model: string;
  readonly api: string;
  readonly extensionPath: string;
}
export interface SessionDefaultsAllocation {
  readonly version: 1;
  readonly nonce: string;
  readonly index: number;
  readonly startup: SessionDefaultsStartup;
}
export interface SessionDefaultsJoin {
  readonly version: 1;
  readonly nonce: string;
  readonly sessionId: string;
  readonly index: number;
}
export interface SessionDefaultsRegistry {
  readonly plan: SessionDefaultsPlan;
  readonly root: SessionDefaultsStartup;
  readonly allocations: readonly SessionDefaultsAllocation[];
}
export function defaultsObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
export function defaultsId(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value))
    throw new Error("Invalid actual defaults session ID");
  return value;
}
function boundedPath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.startsWith("/") &&
    value.length <= 1024 &&
    !/[\p{Cc}]/u.test(value) &&
    !value.split("/").includes("..")
  );
}
export function assertSessionDefaultsStartup(
  value: unknown,
  nonce: string,
): asserts value is SessionDefaultsStartup {
  if (
    !defaultsObject(value) ||
    value.version !== 1 ||
    value.nonce !== nonce ||
    !boundedPath(value.cwd) ||
    !boundedPath(value.extensionPath) ||
    !["startup", "reload", "new", "resume", "fork"].includes(String(value.reason)) ||
    !(
      value.observedName === null ||
      (typeof value.observedName === "string" && value.observedName.length <= 256)
    ) ||
    ![value.sessionFile, value.previousSessionFile].every(
      (path) => path === null || boundedPath(path),
    ) ||
    ![value.provider, value.model, value.api].every(
      (item) => typeof item === "string" && item.length > 0 && item.length <= 128,
    )
  )
    throw new Error("Invalid actual defaults startup receipt");
  defaultsId(value.sessionId);
}
export function defaultsBindingName(
  registry: SessionDefaultsRegistry | undefined,
  sessionId: string,
  scenario: SessionDefaultsScenario,
): string {
  if (!registry) return sessionDefaultsName(scenario, 0); // sole initial root, configured before UI
  if (registry.plan.scenario !== scenario) throw new Error("Wrong defaults case");
  return sessionDefaultsName(scenario, sessionDefaultsMember(registry, sessionId).index);
}
export function sessionDefaultsName(scenario: SessionDefaultsScenario, index: number): string {
  if (
    !isSessionDefaultsScenario(scenario) ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index > sessionDefaultsPlans[scenario].allocations
  )
    throw new Error("Invalid defaults role index");
  return index === 0 ? "Current mock session" : `Fixture ${scenario} role ${index}`;
}
export function sessionDefaultsInput(scenario: SessionDefaultsScenario, index: number): string {
  sessionDefaultsName(scenario, index);
  const input = sessionDefaultsPlans[scenario].inputs[index - 1];
  if (typeof input !== "string") throw new Error("Root/blank defaults role cannot prompt");
  return input;
}
export function assertSessionDefaultsRegistry(
  value: SessionDefaultsRegistry,
  identity: { provider: string; model: string; api: string; extensionPath: string },
): void {
  const { plan, root, allocations } = value;
  if (
    plan.version !== 1 ||
    !isSessionDefaultsScenario(plan.scenario) ||
    !boundedPath(plan.cwd) ||
    !boundedPath(plan.sessionRoot) ||
    !Array.isArray(allocations) ||
    allocations.length > sessionDefaultsPlans[plan.scenario].allocations
  )
    throw new Error("Defaults finite allocation plan refused");
  defaultsId(plan.rootId);
  const seen = new Set<string>();
  const files = new Set<string>();
  let previous: SessionDefaultsStartup | undefined;
  for (const [index, receipt] of [root, ...allocations.map((item) => item.startup)].entries()) {
    assertSessionDefaultsStartup(receipt, plan.nonce);
    if (
      receipt.sessionId !==
        (index === 0 ? plan.rootId : allocations[index - 1]!.startup.sessionId) ||
      seen.has(receipt.sessionId) ||
      receipt.cwd !== plan.cwd ||
      receipt.provider !== identity.provider ||
      receipt.model !== identity.model ||
      receipt.api !== identity.api ||
      receipt.extensionPath !== identity.extensionPath ||
      receipt.observedName !== null ||
      receipt.reason !== (index === 0 ? "startup" : "new") ||
      receipt.previousSessionFile !== (previous?.sessionFile ?? null) ||
      receipt.sessionFile === null ||
      files.has(receipt.sessionFile) ||
      !receipt.sessionFile.startsWith(`${plan.sessionRoot}/`)
    )
      throw new Error("Defaults actual startup lineage/source refused");
    if (index > 0) {
      const allocation = allocations[index - 1]!;
      if (allocation.version !== 1 || allocation.nonce !== plan.nonce || allocation.index !== index)
        throw new Error("Defaults allocation ordinal refused");
    }
    seen.add(receipt.sessionId);
    files.add(receipt.sessionFile!);
    previous = receipt;
  }
}
export function sessionDefaultsMember(
  registry: SessionDefaultsRegistry,
  id: string,
): { index: number; startup: SessionDefaultsStartup } {
  defaultsId(id);
  if (id === registry.root.sessionId) return { index: 0, startup: registry.root };
  const allocation = registry.allocations.find((item) => item.startup.sessionId === id);
  if (!allocation) throw new Error("No actual startup ownership for defaults session");
  return { index: allocation.index, startup: allocation.startup };
}
export function assertSessionDefaultsName(
  actual: unknown,
  scenario: SessionDefaultsScenario,
  index: number,
  prompted: boolean,
): void {
  const declared = sessionDefaultsName(scenario, index);
  if (prompted) sessionDefaultsInput(scenario, index);
  if (index === 0 || prompted) {
    if (actual !== declared) throw new Error("Wrong declared defaults name");
  } else if (actual !== undefined && actual !== "")
    throw new Error("Blank defaults role was named");
}
export function assertSessionDefaultsResponse(
  registry: SessionDefaultsRegistry,
  response: unknown,
): SessionDefaultsJoin {
  if (!defaultsObject(response) || response.ok !== true)
    throw new Error("No successful actual New response");
  const member = sessionDefaultsMember(registry, defaultsId(response.sessionId));
  const model = response.model;
  const stats = response.stats;
  if (
    member.index === 0 ||
    response.cwd !== registry.plan.cwd ||
    (response.sessionFile || null) !== member.startup.sessionFile ||
    !defaultsObject(model) ||
    model.provider !== member.startup.provider ||
    model.id !== member.startup.model ||
    !defaultsObject(stats) ||
    stats.conversationMessages !== 0
  )
    throw new Error("Defaults New response/startup one-to-one join refused");
  assertSessionDefaultsName(response.sessionName, registry.plan.scenario, member.index, false);
  return Object.freeze({
    version: 1,
    nonce: registry.plan.nonce,
    sessionId: member.startup.sessionId,
    index: member.index,
  });
}
export function assertSessionDefaultsJoins(
  registry: SessionDefaultsRegistry,
  joins: readonly unknown[],
): void {
  if (
    registry.allocations.length !== sessionDefaultsPlans[registry.plan.scenario].allocations ||
    joins.length !== registry.allocations.length
  )
    throw new Error("Missing defaults allocation/response joins");
  const seen = new Set<string>();
  for (const joined of joins) {
    if (
      !defaultsObject(joined) ||
      joined.version !== 1 ||
      joined.nonce !== registry.plan.nonce ||
      typeof joined.sessionId !== "string" ||
      seen.has(joined.sessionId)
    )
      throw new Error("Duplicate/invalid defaults response join");
    const member = sessionDefaultsMember(registry, joined.sessionId);
    if (member.index === 0 || joined.index !== member.index)
      throw new Error("Wrong defaults response role");
    seen.add(joined.sessionId);
  }
}
export function assertSessionDefaultsContext(
  messages: TranscriptContext["messages"],
  scenario: SessionDefaultsScenario,
  index: number,
): void {
  const input = sessionDefaultsInput(scenario, index);
  const turns = messages.filter((item) => item.role !== "system");
  const user = turns[0];
  if (
    turns.length !== 1 ||
    user?.role !== "user" ||
    (typeof user.content === "string"
      ? user.content !== input
      : user.content.length !== 1 ||
        user.content[0]?.type !== "text" ||
        user.content[0].text !== input)
  )
    throw new Error("Defaults requires one exact unseeded user input");
}
export function assertSessionDefaultsHistory(
  messages: readonly unknown[],
  input: string | null,
  identity: { provider: string; model: string; api: string; tools?: readonly string[] },
): number {
  if (messages.some((item) => !defaultsObject(item)))
    throw new Error("Invalid defaults history record");
  if (input === null) {
    if (messages.length !== 0) throw new Error("Blank defaults session has history");
    return 0;
  }
  const system = messages[0];
  const user = messages[1];
  const assistant = messages[2];
  const entry = (value: unknown): value is string =>
    typeof value === "string" && /^[a-zA-Z0-9-]{1,128}$/.test(value);
  if (
    messages.length !== 3 ||
    !defaultsObject(system) ||
    !defaultsObject(user) ||
    !defaultsObject(assistant) ||
    system.role !== "system" ||
    user.role !== "user" ||
    assistant.role !== "assistant" ||
    !entry(system.entryId) ||
    !entry(user.entryId) ||
    !entry(assistant.entryId) ||
    !entry(system.parentEntryId) ||
    new Set([system.entryId, user.entryId, assistant.entryId]).size !== 3 ||
    user.parentEntryId !== system.entryId ||
    assistant.parentEntryId !== user.entryId
  )
    throw new Error("Defaults exact SDK history sequence or entry linkage refused");
  const update = system.raw;
  // Public SystemMessage shape; initial SDK prompt/loadout update, not an
  // arbitrary system row to ignore. Never inspect/log private section text.
  if (
    !defaultsObject(update) ||
    update.role !== "system" ||
    typeof update.content !== "string" ||
    typeof update.timestamp !== "number" ||
    !Number.isFinite(update.timestamp) ||
    !defaultsObject(update.sections) ||
    Object.keys(update.sections).length === 0 ||
    !Object.values(update.sections).every((value) => typeof value === "string" || value === null) ||
    !Array.isArray(update.toolsAdded) ||
    !identity.tools ||
    identity.tools.length !== 2 ||
    update.toolsAdded.length !== identity.tools.length ||
    update.toolsRemoved !== undefined ||
    update.customType !== undefined ||
    system.display !== undefined
  )
    throw new Error("Defaults initial public SDK system update refused");
  const names = new Set<string>();
  for (const tool of update.toolsAdded) {
    if (
      !defaultsObject(tool) ||
      typeof tool.name !== "string" ||
      !identity.tools.includes(tool.name) ||
      names.has(tool.name) ||
      typeof tool.description !== "string" ||
      !defaultsObject(tool.parameters)
    )
      throw new Error("Defaults public SDK tool declaration refused");
    names.add(tool.name);
  }
  if (
    user.text !== input ||
    !defaultsObject(user.raw) ||
    user.raw.role !== "user" ||
    JSON.stringify(user.raw.content) !== JSON.stringify([{ type: "text", text: input }]) ||
    !defaultsObject(assistant.raw) ||
    assistant.raw.role !== "assistant" ||
    assistant.raw.provider !== identity.provider ||
    assistant.raw.model !== identity.model ||
    assistant.raw.api !== identity.api ||
    assistant.raw.stopReason !== "stop" ||
    JSON.stringify(assistant.raw.content) !==
      JSON.stringify([{ type: "text", text: "Mock response." }])
  )
    throw new Error("Defaults exact actual stored history refused");
  return messages.length; // raw SDK count, including the validated initial system update
}
