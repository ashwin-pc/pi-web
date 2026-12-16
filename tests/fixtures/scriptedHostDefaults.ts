import { join } from "node:path";
import { fixtureMismatch, isRecord } from "./scriptedHostHttp.js";
import { API, MODEL, PROVIDER, TOOLS, type Binding } from "./scriptedProviderControl.js";
import {
  assertSessionDefaultsHistory,
  assertSessionDefaultsName,
  assertSessionDefaultsResponse,
  isSessionDefaultsScenario,
  sessionDefaultsMember,
  sessionDefaultsPlans,
  type SessionDefaultsRegistry,
  type SessionDefaultsScenario,
} from "./scriptedProviderSessionDefaults.js";

import { record, rows } from "./scriptedHostHttp.js";
import type { ScriptedProviderHostApp } from "./scriptedProviderHostApp.js";

export class ScriptedHostDefaults {
  constructor(private readonly host: ScriptedProviderHostApp) {}
  async prepareSessionDefaults(scenario: SessionDefaultsScenario): Promise<Binding> {
    if (!isSessionDefaultsScenario(scenario)) throw new Error("Unknown defaults case");
    const root = await this.host.prepareInitial(scenario); // real named root; metadata, not invented conversation
    this.host.control.configureSessionDefaults(
      scenario,
      root.sessionId,
      join(this.host.root, "workspace"),
    );
    await this.host.preflight(root);
    assertSessionDefaultsHistory(rows((await this.host.messages(root.sessionId)).messages), null, {
      provider: PROVIDER,
      model: MODEL,
      api: API,
    });
    if (record((await this.host.state(root.sessionId)).stats).conversationMessages !== 0)
      throw new Error("Defaults root conversation not empty");
    return root;
  }
  defaultsRegistry(root: Binding): SessionDefaultsRegistry {
    const registry = this.host.control.sessionDefaultsRegistry();
    const canonical = this.host.control.binding(root.sessionId);
    if (
      !registry ||
      !isSessionDefaultsScenario(root.scenario) ||
      registry.plan.rootId !== root.sessionId ||
      registry.plan.scenario !== root.scenario ||
      canonical.nonce !== root.nonce ||
      canonical.scenario !== root.scenario ||
      canonical.name !== root.name ||
      root.nonce !== this.host.control.nonce
    )
      throw new Error("Wrong defaults root ownership");
    return registry;
  }
  isSessionDefaultsOwnedSession(root: Binding, id: string): boolean {
    const registry = this.defaultsRegistry(root);
    if (
      ![
        registry.root.sessionId,
        ...registry.allocations.map((item) => item.startup.sessionId),
      ].includes(id)
    )
      return false;
    if (
      !this.host.control.has(id, 1, "loaded") ||
      this.host.control.loaded(id).extensionPath !==
        sessionDefaultsMember(registry, id).startup.extensionPath
    )
      throw new Error("Defaults member lacks actual SDK loaded receipt");
    this.host.owned.add(id);
    return true;
  }
  syncSessionDefaultsOwnership(): void {
    const registry = this.host.control.sessionDefaultsRegistry();
    if (!registry) return;
    const errors: unknown[] = [];
    for (const startup of [registry.root, ...registry.allocations.map((item) => item.startup)]) {
      try {
        if (
          !this.host.control.has(startup.sessionId, 1, "loaded") ||
          this.host.control.loaded(startup.sessionId).extensionPath !== startup.extensionPath
        )
          throw new Error("Defaults cleanup membership not loaded");
        this.host.owned.add(startup.sessionId);
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length)
      throw new AggregateError(errors, "Defaults partial app-session registration failed");
  }
  async recordSessionDefaultsResponse(root: Binding, payload: unknown): Promise<void> {
    const registry = this.defaultsRegistry(root);
    const joined = assertSessionDefaultsResponse(registry, payload);
    if (!this.isSessionDefaultsOwnedSession(root, joined.sessionId))
      throw new Error("Unowned actual New response");
    this.host.control.joinSessionDefaultsResponse(joined);
  }
  async sessionDefaultsDrain(root: Binding): Promise<void> {
    const registry = this.defaultsRegistry(root);
    this.host.control.requireSessionDefaultsJoins();
    this.syncSessionDefaultsOwnership();
    const expected = sessionDefaultsPlans[registry.plan.scenario];
    const loaded = this.host.control.loadedSessions();
    const ids = [
      registry.root.sessionId,
      ...registry.allocations.map((item) => item.startup.sessionId),
    ];
    if (
      loaded.length !== expected.allocations + 1 ||
      loaded.some((item) => !ids.includes(item.sessionId))
    )
      throw new Error("Extra/missing defaults actual SDK allocation");
    const promptedIds: string[] = [];
    for (const [index, startup] of [
      registry.root,
      ...registry.allocations.map((item) => item.startup),
    ].entries()) {
      const input = index === 0 ? null : (expected.inputs[index - 1] ?? null);
      if (input !== null) {
        promptedIds.push(startup.sessionId);
        await this.host.control.waitMarker(startup.sessionId, 1, "done");
      }
      const binding = this.host.control.binding(startup.sessionId);
      await this.host.preflight(binding);
      const state = await this.host.idle(startup.sessionId, true);
      const queue = isRecord(state.queue) ? state.queue : undefined;
      const stats = isRecord(state.stats) ? state.stats : undefined;
      // Validate the one actual SDK system update plus the two UI turns before
      // comparing raw SDK statistics. This is the existing single history GET,
      // reordered only within the supplemental post-oracle drain.
      const history = rows((await this.host.messages(startup.sessionId)).messages);
      const expectedConversations = assertSessionDefaultsHistory(history, input, {
        provider: PROVIDER,
        model: MODEL,
        api: API,
        tools: TOOLS,
      });
      const conversations = stats?.conversationMessages;
      const cwdEqual = state.cwd === registry.plan.cwd;
      const fileEqual = (state.sessionFile || null) === startup.sessionFile;
      const steering = queue?.steering;
      const followUp = queue?.followUp;
      if (
        !cwdEqual ||
        !fileEqual ||
        conversations !== expectedConversations ||
        !Array.isArray(steering) ||
        !Array.isArray(followUp) ||
        steering.length ||
        followUp.length
      ) {
        // Failure-only bounded classifications: never publish actual private paths,
        // session IDs, queue text or DTO contents. -1 means no bounded numeric count;
        // queue counts cap at513 to distinguish overflow without payload expansion.
        const boundedConversations =
          typeof conversations === "number" &&
          Number.isSafeInteger(conversations) &&
          conversations >= 0 &&
          conversations <= 512;
        throw new Error(
          [
            `Defaults drain ${registry.plan.scenario} role=${index}`,
            fixtureMismatch("cwd-equal", true, cwdEqual),
            fixtureMismatch("file-equal", true, fileEqual),
            fixtureMismatch(
              "conversation-count",
              expectedConversations,
              boundedConversations ? conversations : -1,
            ),
            fixtureMismatch(
              "steering-count-capped513",
              0,
              Array.isArray(steering) ? Math.min(513, steering.length) : -1,
            ),
            fixtureMismatch(
              "followUp-count-capped513",
              0,
              Array.isArray(followUp) ? Math.min(513, followUp.length) : -1,
            ),
            `types cwdStr=${typeof state.cwd === "string"},cwdMissing=${state.cwd == null},fileStr=${typeof state.sessionFile === "string"},fileMissing=${state.sessionFile == null},fileOwned=${typeof state.sessionFile === "string" && state.sessionFile.startsWith(`${registry.plan.sessionRoot}/`)},statsObj=${stats !== undefined},convNum=${typeof conversations === "number"},convBounded=${boundedConversations},queueObj=${queue !== undefined},steerArr=${Array.isArray(steering)},followArr=${Array.isArray(followUp)}`,
          ].join("; "),
        );
      }
      assertSessionDefaultsName(state.sessionName, registry.plan.scenario, index, input !== null);
      if (
        this.host.control.has(startup.sessionId, 1, "input") !== (input !== null) ||
        this.host.control.has(startup.sessionId, 2, "input") ||
        (input !== null && !this.host.control.has(startup.sessionId, 1, "context"))
      )
        throw new Error("Defaults blank/prompted phase mismatch");
    }
    const attempts = this.host.control.attempts();
    if (
      attempts.length !== promptedIds.length ||
      promptedIds.some(
        (id) =>
          attempts.filter(
            (item) => item.sessionId === id && item.admitted === 1 && item.outcome === "done",
          ).length !== 1,
      )
    )
      throw new Error("Defaults per-session actual callback attribution mismatch");
    const ui = record((await this.host.get("/api/session-ui-state")).sessionUiState);
    const lanes = rows(ui.lanes);
    const first = registry.allocations[0]!.startup.sessionId;
    const last = registry.allocations.at(-1)!.startup.sessionId;
    if (
      lanes.find((item) => item.sessionId === first)?.lane !== "pinned" ||
      (registry.plan.scenario === "sessionDefaultsPin"
        ? lanes.some((item) => item.sessionId === last)
        : lanes.find((item) => item.sessionId === last)?.lane !== "pinned" ||
          lanes.some((item) => item.sessionId === registry.allocations[1]!.startup.sessionId))
    )
      throw new Error("Defaults final actual lane state mismatch");
    const defaults = record(record((await this.host.get("/api/settings")).settings).defaults);
    if (defaults.pinNewSessions !== (registry.plan.scenario === "sessionDefaultsReuse"))
      throw new Error("Defaults actual persisted preference mismatch");
  }
}
