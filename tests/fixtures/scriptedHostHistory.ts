import { isRecord } from "./scriptedHostHttp.js";
import {
  API,
  MODEL,
  PROVIDER,
  assertQuoteInput,
  inputForRequest,
  isMessageActionsScenario,
  isQuoteScenario,
  plans,
  providerTreeError,
  quoteAttachments,
  quotePlans,
  quoteSelectionFromSnapshot,
  seededPlan,
  streamFollowSeed,
  type Binding,
  type MessageActionsScenario,
  type QuoteScenario,
  type QuoteSelection,
} from "./scriptedProviderControl.js";
import { isMarkdownScenario } from "./scriptedProviderMarkdown.js";

import { record, rows } from "./scriptedHostHttp.js";
import type { ScriptedProviderHostApp } from "./scriptedProviderHostApp.js";

export class ScriptedHostHistory {
  constructor(private readonly host: ScriptedProviderHostApp) {}
  readonly messageActionSeeds = new Map<
    string,
    { readonly user: string; readonly assistant: string }
  >();
  readonly messageActionResets = new Set<string>();
  async prepareMessageActions(scenario: MessageActionsScenario): Promise<Binding> {
    if (!isMessageActionsScenario(scenario) || this.messageActionSeeds.size >= 2)
      throw new Error("Finite message action preparation refused");
    const binding = await this.host.create(scenario);
    await this.seedHistory(binding);
    const messages = rows((await this.host.messages(binding.sessionId)).messages).filter(
      (item) => item.role !== "system",
    );
    if (
      messages.length !== 2 ||
      typeof messages[0]?.entryId !== "string" ||
      typeof messages[1]?.entryId !== "string" ||
      messages[1].parentEntryId !== messages[0].entryId
    )
      throw new Error("Missing actual public seed entry relationship");
    this.messageActionSeeds.set(
      binding.sessionId,
      Object.freeze({ user: messages[0].entryId, assistant: messages[1].entryId }),
    );
    return binding;
  }
  async resetMessageActions(binding: Binding): Promise<void> {
    await this.host.preflight(binding);
    const seed = this.messageActionSeeds.get(binding.sessionId);
    if (
      binding.scenario !== "messageRerun" ||
      !seed ||
      this.messageActionResets.has(binding.sessionId) ||
      this.host.control.attempts().length !== 1 ||
      this.host.control.has(binding.sessionId, 2, "input")
    )
      throw new Error("Finite action reset refused");
    this.messageActionResets.add(binding.sessionId); // One normal navigation, never history mutation/deletion.
    const result = await this.host.request("/api/session/tree/navigate", {
      sessionId: binding.sessionId,
      targetId: seed.assistant,
    });
    if (
      result.cancelled !== false ||
      result.leafId !== seed.assistant ||
      this.host.control.attempts().length !== 1
    )
      throw new Error("Actual seed branch restore failed");
    const active = rows((await this.host.messages(binding.sessionId)).messages).filter(
      (item) => item.role !== "system",
    );
    if (
      active.length !== 2 ||
      active[0]?.entryId !== seed.user ||
      active[1]?.entryId !== seed.assistant ||
      active[0]?.text !== streamFollowSeed.input ||
      active[1]?.text !== streamFollowSeed.final
    )
      throw new Error("Restored actual seed branch mismatch");
    // Caller retains the ORIGINAL page.reload; same session/owner/hello authority.
  }
  async messageActionsDrain(binding: Binding, action: "rerun" | "continue"): Promise<void> {
    if (
      binding.scenario !==
      (action === "rerun" ? "messageRerun" : action === "continue" ? "messageContinue" : "INVALID")
    )
      throw new Error("Wrong finite action drain");
    await this.host.control.waitMarker(binding.sessionId, 2, "done");
    await this.host.preflight(binding);
    const state = await this.host.idle(binding.sessionId, true);
    const seed = this.messageActionSeeds.get(binding.sessionId);
    if (!seed || (action === "rerun" && !this.messageActionResets.has(binding.sessionId)))
      throw new Error("Missing actual action seed/reset");
    const attempts = this.host.control.attempts();
    if (
      attempts.length !== 2 ||
      attempts.some(
        (item, index) =>
          item.sessionId !== binding.sessionId ||
          item.admitted !== index + 1 ||
          item.outcome !== "done",
      ) ||
      !this.host.control.has(binding.sessionId, 1, "input") ||
      !this.host.control.has(binding.sessionId, 2, "input") ||
      !this.host.control.has(binding.sessionId, 2, "context")
    )
      throw new Error("Unexpected message action callback/context accounting");
    const queue = record(state.queue);
    if (
      !Array.isArray(queue.steering) ||
      !Array.isArray(queue.followUp) ||
      queue.steering.length ||
      queue.followUp.length
    )
      throw new Error("Message action unexpectedly queued");
    const tree = await this.host.get(`/api/session/tree?sessionId=${binding.sessionId}`);
    const nodes = rows(tree.nodes);
    const user = nodes.find((item) => item.id === seed.user);
    const assistant = nodes.find((item) => item.id === seed.assistant);
    if (
      tree.sessionId !== binding.sessionId ||
      !user ||
      !assistant ||
      assistant.parentId !== seed.user
    )
      throw new Error("Actual action source entries disappeared");
    const active = rows((await this.host.messages(binding.sessionId)).messages).filter(
      (item) => item.role !== "system",
    );
    if (
      active.length !== 2 ||
      active[0]?.role !== "user" ||
      active[1]?.role !== "assistant" ||
      active[0].text !== streamFollowSeed.input
    )
      throw new Error("Wrong active action branch");
    const raw = record(active[1].raw);
    if (
      raw.stopReason !== "stop" ||
      raw.provider !== PROVIDER ||
      raw.model !== MODEL ||
      raw.api !== API
    )
      throw new Error("Wrong actual action assistant");
    if (action === "continue") {
      if (
        tree.leafId !== seed.assistant ||
        active[0].entryId !== seed.user ||
        active[1].entryId !== seed.assistant ||
        active[1].text !== streamFollowSeed.final ||
        !nodes.some(
          (item) =>
            item.role === "user" &&
            item.preview === plans.messageContinue.input &&
            item.isOnActivePath === false,
        ) ||
        !nodes.some(
          (item) =>
            item.role === "assistant" &&
            item.preview === "Mock response." &&
            item.isOnActivePath === false,
        )
      )
        throw new Error("Move-only continue branch mismatch");
    } else {
      if (
        active[0].entryId === seed.user ||
        active[1].entryId === seed.assistant ||
        active[1].text !== "Mock response." ||
        tree.leafId !== active[1].entryId ||
        assistant.isOnActivePath !== false ||
        !nodes.some(
          (item) =>
            item.id === active[1].entryId &&
            item.parentId === active[0].entryId &&
            item.isCurrentLeaf === true,
        )
      )
        throw new Error("Actual rerun branch mismatch");
    }
  }
  async providerErrorTreeDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "providerErrorTree")
      throw new Error("Wrong provider error presentation profile");
    await this.host.control.waitMarker(binding.sessionId, 1, "error");
    await this.host.preflight(binding);
    const state = await this.host.idle(binding.sessionId, true);
    const queue = record(state.queue);
    if (
      !Array.isArray(queue.steering) ||
      !Array.isArray(queue.followUp) ||
      queue.steering.length ||
      queue.followUp.length
    )
      throw new Error("Provider presentation unexpectedly queued");
    const attempts = this.host.control.attempts();
    if (
      attempts.length !== 1 ||
      attempts[0]?.sessionId !== binding.sessionId ||
      attempts[0].admitted !== 1 ||
      attempts[0].outcome !== "error" ||
      !this.host.control.has(binding.sessionId, 1, "input") ||
      this.host.control.has(binding.sessionId, 1, "done")
    )
      throw new Error("Unexpected provider error callback accounting");
    const messages = rows((await this.host.messages(binding.sessionId)).messages).filter(
      (item) => item.role !== "system",
    );
    const user = messages[0];
    const assistant = messages[1];
    const raw = record(assistant?.raw);
    if (
      messages.length !== 2 ||
      user?.role !== "user" ||
      user.text !== plans.providerErrorTree.input ||
      assistant?.role !== "assistant" ||
      typeof user.entryId !== "string" ||
      typeof assistant.entryId !== "string" ||
      assistant.parentEntryId !== user.entryId ||
      raw.stopReason !== "error" ||
      raw.errorMessage !== providerTreeError ||
      JSON.stringify(raw.content) !== "[]" ||
      raw.provider !== PROVIDER ||
      raw.model !== MODEL ||
      raw.api !== API
    )
      throw new Error("Actual persisted provider error mismatch");
    const tree = await this.host.get(`/api/session/tree?sessionId=${binding.sessionId}`);
    const nodes = rows(tree.nodes);
    const node = nodes.find((item) => item.id === assistant.entryId);
    if (
      tree.sessionId !== binding.sessionId ||
      tree.leafId !== assistant.entryId ||
      !node ||
      node.parentId !== user.entryId ||
      node.isCurrentLeaf !== true ||
      node.isOnActivePath !== true ||
      typeof node.preview !== "string" ||
      !node.preview.includes("The usage limit has been reached") ||
      !nodes.some((item) => item.id === user.entryId && item.isOnActivePath === true)
    )
      throw new Error("Actual SDK provider error tree attribution mismatch");
  }
  async prepareQuotes(
    scenario: QuoteScenario,
  ): Promise<{ binding: Binding; seedAssistantEntryId: string }> {
    if (!isQuoteScenario(scenario)) throw new Error("Unknown finite quote profile");
    const binding = await this.host.create(scenario);
    await this.seedHistory(binding);
    const entries = await this.quoteSourceEntries(binding, 1);
    this.host.control.recordQuoteSource(binding.sessionId, 1, entries[0]!);
    return { binding, seedAssistantEntryId: entries[0]! };
  }
  async quoteSourceEntries(binding: Binding, count: number): Promise<string[]> {
    if (
      !isQuoteScenario(binding.scenario) ||
      (count !== 1 && !(binding.scenario === "quotePairs" && count === 2))
    )
      throw new Error("Invalid quote source count");
    await this.host.control.waitMarker(binding.sessionId, count, "done");
    await this.host.idle(binding.sessionId, true);
    const messages = rows((await this.host.messages(binding.sessionId)).messages);
    const users = messages.filter((item) => item.role === "user");
    const assistants = messages.filter((item) => item.role === "assistant");
    if (
      users.length !== count ||
      assistants.length !== count ||
      users[0]?.text !== streamFollowSeed.input ||
      (count === 2 && users[1]?.text !== "Create another response")
    )
      throw new Error("Unexpected actual quote source history");
    const ids = assistants.map((item, index) => {
      const raw = record(item.raw);
      if (
        item.text !== (index === 0 ? streamFollowSeed.final : "Mock response.") ||
        raw.stopReason !== "stop" ||
        raw.provider !== PROVIDER ||
        raw.model !== MODEL ||
        raw.api !== API ||
        typeof item.entryId !== "string" ||
        !/^[a-zA-Z0-9-]{1,128}$/.test(item.entryId)
      )
        throw new Error("Missing actual public quote source entry");
      return item.entryId;
    });
    if (new Set(ids).size !== count) throw new Error("Repeated actual quote source entry");
    return ids;
  }
  async prepareQuoteSubmission(binding: Binding, snapshots: readonly unknown[]): Promise<void> {
    if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    const count = quotePlans[binding.scenario].questions.length;
    const ids = await this.quoteSourceEntries(binding, count);
    for (const [index, id] of ids.entries())
      this.host.control.recordQuoteSource(binding.sessionId, index + 1, id);
    if (snapshots.length !== count) throw new Error("Unexpected original quote selections");
    const selected: QuoteSelection[] = snapshots.map((snapshot, index) =>
      quoteSelectionFromSnapshot(
        binding.scenario as QuoteScenario,
        index,
        binding.sessionId,
        ids[index]!,
        snapshot,
      ),
    );
    this.host.control.recordQuoteSelections(binding.sessionId, selected);
  }
  async quoteDrain(binding: Binding): Promise<void> {
    await this.host.preflight(binding);
    if (!isQuoteScenario(binding.scenario)) throw new Error("Not a finite quote plan");
    const count = quotePlans[binding.scenario].requests;
    await this.host.control.waitMarker(binding.sessionId, count, "done");
    const state = await this.host.idle(binding.sessionId, true);
    const queue = record(state.queue);
    if (
      !Array.isArray(queue.steering) ||
      !Array.isArray(queue.followUp) ||
      queue.steering.length ||
      queue.followUp.length
    )
      throw new Error("Quote submission unexpectedly queued");
    const attempts = this.host.control.attempts();
    if (
      attempts.length !== count ||
      attempts.some(
        (item, index) =>
          item.sessionId !== binding.sessionId ||
          item.admitted !== index + 1 ||
          item.outcome !== "done",
      )
    )
      throw new Error("Unexpected quote callback accounting");
    const expectedFinal = this.host.control.expectedInput(binding.sessionId, count);
    assertQuoteInput(
      expectedFinal,
      binding.scenario,
      binding.sessionId,
      this.host.control.quoteSources(binding.sessionId),
      this.host.control.quoteSelections(binding.sessionId),
    );
    const admitted = this.host.control.read(`${binding.sessionId}.quote-input-${count}.json`);
    if (
      !isRecord(admitted) ||
      admitted.version !== 1 ||
      admitted.nonce !== binding.nonce ||
      admitted.sessionId !== binding.sessionId ||
      admitted.request !== count ||
      admitted.text !== expectedFinal
    )
      throw new Error("Missing canonical quote input admission receipt");
    const messages = rows((await this.host.messages(binding.sessionId)).messages);
    const users = messages.filter((item) => item.role === "user");
    const assistants = messages.filter((item) => item.role === "assistant");
    if (users.length !== count || assistants.length !== count)
      throw new Error("Unexpected stored quote turn count");
    if (
      this.host.control
        .quoteSources(binding.sessionId)
        .some((source) => assistants[source.request - 1]?.entryId !== source.entryId)
    )
      throw new Error("Stored quote source identity changed");
    for (let request = 1; request <= count; request++) {
      const rawUser = record(users[request - 1]?.raw);
      const content = rawUser.content;
      const actual =
        typeof content === "string"
          ? content
          : rows(content)
              .map((item) => (item.type === "text" ? String(item.text) : "INVALID"))
              .join("");
      const rawAssistant = record(assistants[request - 1]?.raw);
      if (
        actual !== this.host.control.expectedInput(binding.sessionId, request) ||
        assistants[request - 1]?.text !==
          (request === 1 ? streamFollowSeed.final : "Mock response.") ||
        rawAssistant.stopReason !== "stop" ||
        rawAssistant.provider !== PROVIDER ||
        rawAssistant.model !== MODEL ||
        rawAssistant.api !== API ||
        !this.host.control.has(binding.sessionId, request, "done") ||
        (request > 1 && !this.host.control.has(binding.sessionId, request, "context"))
      )
        throw new Error("Stored canonical quote/context mismatch");
    }
    const attachments = quoteAttachments(
      binding.scenario,
      binding.sessionId,
      this.host.control.quoteSources(binding.sessionId),
      this.host.control.quoteSelections(binding.sessionId),
    );
    if (JSON.stringify(users.at(-1)?.attachments) !== JSON.stringify(attachments))
      throw new Error("Stored quote attachment projection mismatch");
  }
  async seedHistory(binding: Binding): Promise<void> {
    const admitted = await this.host.prompt(binding);
    if (admitted.ok !== true || admitted.admission !== "confirmed")
      throw new Error("History setup not admitted");
    await this.host.control.waitMarker(binding.sessionId, 1, "done");
    await this.host.idle(binding.sessionId, true);
    const items = rows((await this.host.messages(binding.sessionId)).messages);
    const users = items.filter((item) => item.role === "user");
    const assistants = items.filter((item) => item.role === "assistant");
    const final =
      isQuoteScenario(binding.scenario) ||
      isMarkdownScenario(binding.scenario) ||
      isMessageActionsScenario(binding.scenario)
        ? streamFollowSeed.final
        : (seededPlan(binding.scenario)?.seedFinal ?? plans[binding.scenario].final);
    if (
      users.length !== 1 ||
      users[0]?.text !== inputForRequest(binding.scenario, 1) ||
      assistants.length !== 1 ||
      assistants[0]?.text !== final ||
      record(assistants[0]?.raw).stopReason !== "stop"
    )
      throw new Error("Actual settled SDK history setup mismatch");
  }
}
