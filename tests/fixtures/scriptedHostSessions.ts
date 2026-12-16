import { join } from "node:path";
import { entryRole } from "../../server/session/projection.js";
import { fixtureMismatch, record, rows } from "./scriptedHostHttp.js";
import { assertConfiguredResources } from "./scriptedProviderCommandInput.js";
import { isCompactionScenario } from "./scriptedProviderCompaction.js";
import {
  API,
  MODEL,
  PROVIDER,
  TOOLS,
  inputForRequest,
  isRuntimeScenario,
  plans,
  sessionKey,
  type Binding,
  type RoleName,
  type RuntimeScenario,
  type Scenario,
} from "./scriptedProviderControl.js";
import type { ScriptedProviderHostApp } from "./scriptedProviderHostApp.js";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
import { isMarkdownScenario } from "./scriptedProviderMarkdown.js";
import {
  isNativeToolScenario,
  nativeToolNames,
  nativeToolPlans,
} from "./scriptedProviderNativeTools.js";
import {
  assertSessionDefaultsName,
  assertSessionDefaultsStartup,
  isSessionDefaultsScenario,
  sessionDefaultsMember,
} from "./scriptedProviderSessionDefaults.js";
export class ScriptedHostSessions {
  constructor(private readonly host: ScriptedProviderHostApp) {}
  async create(scenario: Scenario, role?: RoleName): Promise<Binding> {
    if (this.host.runtimePreset === "branchSummaryRetry" || scenario === "branchSummaryRetry")
      throw new Error("Summary retry uses only its actual initial SDK session");

    if (this.host.owned.size >= 8) throw new Error("Owned fixture session bound exceeded");
    const created = await this.host.request("/api/sessions/new", {
      cwd: join(this.host.root, "workspace"),
    });
    const id = sessionKey(String(created.sessionId));
    this.host.owned.add(id);
    return this.prepare(id, scenario, role);
  }
  async prepareInitial(scenario: Scenario, role?: RoleName): Promise<Binding> {
    if ((scenario === "branchSummaryRetry") !== (this.host.runtimePreset === "branchSummaryRetry"))
      throw new Error("Native summary retry preset/profile mismatch");

    const loaded = this.host.control.loadedSessions();
    if (
      loaded.length !== 1 ||
      this.host.control.attempts().length !== 0 ||
      this.host.owned.size !== 1
    )
      throw new Error("Initial SDK root no longer sole/unprompted");
    const id = sessionKey(loaded[0]!.sessionId);
    if (!this.host.owned.has(id) || (await this.host.get("/api/state")).sessionId !== id)
      throw new Error("Unscoped default differs from startup SDK root");
    return this.prepare(id, scenario, role);
  }
  async prepareRuntimeRoles(
    scenario: RuntimeScenario,
  ): Promise<Readonly<{ current: Binding; older: Binding }>> {
    if (!isRuntimeScenario(scenario)) throw new Error("Unknown finite runtime-role scenario");
    const current = await this.prepareInitial(scenario, "current");
    await this.host.seedHistory(current);
    const older = await this.prepareSeededOlder(current);
    return Object.freeze({ current, older });
  }
  async prepareSeededOlder(current: Binding): Promise<Binding> {
    const older = await this.create("routingOlder", "older");
    if (older.sessionId === current.sessionId)
      throw new Error("Runtime roles must be distinct actual allocations");
    await this.host.seedHistory(older);
    return older;
  }
  async verifySeededOlder(current: Binding, olderSeed: Binding): Promise<void> {
    await this.preflight(olderSeed);
    const olderState = await this.host.idle(olderSeed.sessionId, true);
    const olderQueue = record(olderState.queue);
    const startup = this.host.control.read(`${olderSeed.sessionId}.sdk-start.json`);
    assertSessionDefaultsStartup(startup, this.host.control.nonce);
    const currentStartup = this.host.control.read(`${current.sessionId}.sdk-start.json`);
    assertSessionDefaultsStartup(currentStartup, this.host.control.nonce);
    const canonical = this.host.control.binding(olderSeed.sessionId);
    const loaded = this.host.control.loadedSessions();
    const loadedOlder = this.host.control.loaded(olderSeed.sessionId);
    if (
      current.nonce !== this.host.control.nonce ||
      olderSeed.nonce !== this.host.control.nonce ||
      olderSeed.sessionId === current.sessionId ||
      canonical.scenario !== "routingOlder" ||
      canonical.role !== "older" ||
      canonical.name !== olderSeed.name ||
      startup.cwd !== join(this.host.root, "workspace") ||
      !startup.sessionFile?.startsWith(`${join(this.host.root, "agent/sessions")}/`) ||
      startup.provider !== PROVIDER ||
      startup.model !== MODEL ||
      startup.api !== API ||
      startup.extensionPath !== this.host.extensionPath ||
      loadedOlder.extensionPath !== startup.extensionPath ||
      loaded.length !== 2 ||
      loaded.some(
        (row) => row.sessionId !== current.sessionId && row.sessionId !== olderSeed.sessionId,
      ) ||
      startup.sessionId !== olderSeed.sessionId ||
      startup.reason !== "new" ||
      startup.previousSessionFile !== currentStartup.sessionFile ||
      startup.sessionFile === currentStartup.sessionFile ||
      olderState.sessionId !== olderSeed.sessionId ||
      olderState.sessionName !== olderSeed.name ||
      olderState.cwd !== startup.cwd ||
      olderState.sessionFile !== startup.sessionFile ||
      record(olderState.model).provider !== PROVIDER ||
      record(olderState.model).id !== MODEL ||
      !startup.sessionFile ||
      !Array.isArray(olderQueue.steering) ||
      olderQueue.steering.length ||
      !Array.isArray(olderQueue.followUp) ||
      olderQueue.followUp.length ||
      !this.host.control.has(olderSeed.sessionId, 1, "input") ||
      !this.host.control.has(olderSeed.sessionId, 1, "done") ||
      this.host.control.has(olderSeed.sessionId, 1, "sdk-tool-start")
    )
      throw new Error("Seeded older SDK source/role/settlement refused");
    const olderAll = rows((await this.host.messages(olderSeed.sessionId)).messages);
    olderAll
      .filter((row) => row.role === "system")
      .forEach((row) => assertImageArtifactSystem(row.raw));
    const olderTurns = olderAll.filter((row) => row.role !== "system");
    const user = record(olderTurns[0]?.raw);
    const assistant = record(olderTurns[1]?.raw);
    const input = inputForRequest("routingOlder", 1);
    const final = plans.routingOlder.final;
    if (
      olderTurns.length !== 2 ||
      olderTurns[0]?.role !== "user" ||
      olderTurns[0]?.text !== input ||
      user.role !== "user" ||
      (typeof user.content === "string"
        ? user.content !== input
        : JSON.stringify(user.content) !== JSON.stringify([{ type: "text", text: input }])) ||
      olderTurns[1]?.role !== "assistant" ||
      olderTurns[1]?.text !== final ||
      assistant.role !== "assistant" ||
      assistant.stopReason !== "stop" ||
      assistant.provider !== PROVIDER ||
      assistant.model !== MODEL ||
      assistant.api !== API ||
      JSON.stringify(assistant.content) !== JSON.stringify([{ type: "text", text: final }]) ||
      typeof user.timestamp !== "number" ||
      !Number.isFinite(user.timestamp) ||
      user.timestamp <= 0 ||
      typeof assistant.timestamp !== "number" ||
      !Number.isFinite(assistant.timestamp) ||
      assistant.timestamp <= 0
    )
      throw new Error("Seeded older genuine user/assistant history refused");
    const olderTree = await this.host.get(`/api/session/tree?sessionId=${olderSeed.sessionId}`);
    const olderNodes = rows(olderTree.nodes);
    const olderIds = olderTurns.map((row) => row.entryId);
    if (
      olderTree.sessionId !== olderSeed.sessionId ||
      olderTree.leafId !== olderIds[1] ||
      olderIds.some((id) => typeof id !== "string") ||
      new Set(olderIds).size !== 2
    )
      throw new Error("Seeded older tree identity refused");
    for (let index = 0; index < olderTurns.length; index++) {
      const row = olderTurns[index]!;
      const node = olderNodes.find((node) => node.id === row.entryId);
      if (
        !node ||
        node.parentId !== row.parentEntryId ||
        node.role !== entryRole({ type: "message", message: row.raw }) ||
        node.isOnActivePath !== true
      )
        throw new Error("Seeded older entry/active path refused");
      if (!index) continue;
      let parent = node.parentId;
      const seen = new Set<unknown>();
      while (parent !== olderIds[index - 1]) {
        if (typeof parent !== "string" || seen.has(parent) || seen.size >= olderAll.length)
          throw new Error("Seeded older ancestry refused");
        seen.add(parent);
        const meta = olderAll.find((row) => row.entryId === parent && row.role === "system");
        const ancestor = olderNodes.find((node) => node.id === parent);
        if (!meta || !ancestor || meta.parentEntryId !== ancestor.parentId)
          throw new Error("Seeded older unexpected ancestry");
        parent = ancestor.parentId;
      }
    }
  }
  async prepare(id: string, scenario: Scenario, role?: RoleName): Promise<Binding> {
    const binding = this.host.control.bind(id, scenario, role);
    // Exactly one naming authority, normal API, before any model prompt (including bundled auto-name).
    await this.host.request("/api/session/name", { sessionId: id, name: binding.name });
    await this.host.control.waitMarker(id, 1, "loaded");
    const models = await this.host.get(`/api/models?sessionId=${id}`);
    if (!rows(models.models).some((model) => model.provider === PROVIDER && model.id === MODEL))
      throw new Error("Synthetic model unavailable; no prompt permitted");
    await this.host.request("/api/model", {
      sessionId: id,
      provider: PROVIDER,
      id: MODEL,
      thinkingLevel: "off",
    });
    await this.preflight(binding);
    return binding;
  }
  async preflight(binding: Binding): Promise<void> {
    const id = binding.sessionId;
    const canonical = this.host.control.binding(id);
    if (
      canonical.nonce !== binding.nonce ||
      canonical.scenario !== binding.scenario ||
      canonical.name !== binding.name ||
      canonical.role !== binding.role
    )
      throw new Error("Canonical immutable binding mismatch");
    const state = await this.host.state(id);
    const model = record(state.model);
    if (state.sessionId !== id || model.provider !== PROVIDER || model.id !== MODEL)
      throw new Error(
        [
          fixtureMismatch("Canonical scoped session", true, state.sessionId === id),
          fixtureMismatch(
            "Canonical provider/model",
            true,
            model.provider === PROVIDER && model.id === MODEL,
          ),
        ].join("; "),
      );
    if (isSessionDefaultsScenario(binding.scenario)) {
      const registry = this.host.control.sessionDefaultsRegistry();
      if (registry)
        assertSessionDefaultsName(
          state.sessionName,
          binding.scenario,
          sessionDefaultsMember(registry, id).index,
          this.host.control.has(id, 1, "input"),
        );
      else if (
        state.sessionName !== "Current mock session" ||
        binding.name !== "Current mock session"
      )
        throw new Error(
          [
            fixtureMismatch(
              "Defaults initial root state name",
              true,
              state.sessionName === "Current mock session",
            ),
            fixtureMismatch(
              "Defaults initial root binding name",
              true,
              binding.name === "Current mock session",
            ),
          ].join("; "),
        );
    } else if (state.sessionName !== binding.name)
      throw new Error(
        fixtureMismatch("Canonical scoped name", true, state.sessionName === binding.name),
      );
    const context = await this.host.get(`/api/session/context?sessionId=${id}`);
    const resources = record(context.resources);
    const tools = record(context.tools);
    const active = tools.activeNames;
    const nativeTools =
      isNativeToolScenario(binding.scenario) && this.host.control.has(id, 1, "input")
        ? nativeToolNames(nativeToolPlans[binding.scenario].kind)
        : undefined;
    const expectedTools =
      nativeTools ??
      (isCompactionScenario(binding.scenario) &&
      binding.scenario !== "branchSummaryRetry" &&
      binding.role === "current" &&
      this.host.control.has(id, 1, "input")
        ? ["read"]
        : isMarkdownScenario(binding.scenario) && this.host.control.has(id, 2, "input")
          ? ["read"]
          : [...TOOLS]);
    if (
      context.sessionId !== id ||
      !Array.isArray(active) ||
      active.length !== expectedTools.length ||
      !expectedTools.every((tool) => active.includes(tool))
    )
      throw new Error(
        [
          fixtureMismatch(
            "Actual active tools count",
            expectedTools.length,
            Array.isArray(active) ? active.length : -1,
          ),
          fixtureMismatch(
            "Actual active tools membership",
            true,
            Array.isArray(active) && expectedTools.every((tool) => active.includes(tool)),
          ),
          fixtureMismatch("Actual context session", true, context.sessionId === id),
        ].join("; "),
      );
    if (nativeTools)
      for (const name of nativeTools) {
        const configured = rows(tools.configured).filter((tool) => tool.name === name);
        if (configured.length !== 1 || record(configured[0]?.sourceInfo).source !== "builtin")
          throw new Error("Native tool builtin HTTP provenance refused");
      }

    if (isMarkdownScenario(binding.scenario) && this.host.control.has(id, 2, "input")) {
      const read = rows(tools.configured).filter((tool) => tool.name === "read");
      if (read.length !== 1 || record(read[0]?.sourceInfo).source !== "builtin")
        throw new Error("Actual builtin read provenance mismatch");
    }
    if (
      !rows(resources.extensions).some(
        (extension) =>
          extension.path === this.host.extensionPath ||
          extension.resolvedPath === this.host.extensionPath,
      ) ||
      !this.host.control.has(id, 1, "loaded")
    )
      throw new Error(
        fixtureMismatch(
          "Provider extension diagnostics failed; no prompt permitted (diagnostic count)",
          0,
          Array.isArray(resources.diagnostics) ? resources.diagnostics.length : -1,
        ),
      );
    // ModelDto deliberately has no API field. Verify the session_start public SDK observation,
    // frozen source/registration and canonical HTTP selection together; don't invent a DTO alias.
    const loaded = this.host.control.loaded(id);
    if (
      loaded.api !== API ||
      loaded.model !== MODEL ||
      loaded.provider !== PROVIDER ||
      loaded.extensionPath !== this.host.extensionPath
    )
      throw new Error("Loaded SDK model/API/source identity mismatch");
    this.host.control.requireStartupCommands(id);
    const commands = await this.host.get(`/api/commands?sessionId=${id}`);
    assertConfiguredResources(resources, commands, { provider: this.host.extensionPath });
  }
}
