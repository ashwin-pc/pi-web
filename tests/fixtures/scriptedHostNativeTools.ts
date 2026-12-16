import type { TranscriptContext } from "@earendil-works/pi-ai";
import { join } from "node:path";
import { entryRole } from "../../server/session/projection.js";
import { fixtureMismatch } from "./scriptedHostHttp.js";
import { API, MODEL, PROVIDER, sessionKey, type Binding } from "./scriptedProviderControl.js";
import {
  assertImageArtifactSystem,
  inspectImageArtifacts,
  prepareImageArtifacts,
  type ImageArtifactOwnership,
} from "./scriptedProviderImageArtifact.js";
import {
  assertNativeToolContext,
  assertNativeToolResult,
  inspectNativeToolFile,
  nativeToolCalls,
  nativeToolContent,
  nativeToolEnd,
  nativeToolPath,
  nativeToolPlans,
  nativeToolScenario,
  prepareNativeToolFile,
  type NativeOwnership,
  type NativeToolKind,
} from "./scriptedProviderNativeTools.js";
import { assertSessionDefaultsStartup } from "./scriptedProviderSessionDefaults.js";

import { record, rows } from "./scriptedHostHttp.js";
import type { ScriptedProviderHostApp } from "./scriptedProviderHostApp.js";

export class ScriptedHostNativeTools {
  constructor(private readonly host: ScriptedProviderHostApp) {}
  nativeToolPreparation?: {
    kind: NativeToolKind;
    root: Binding;
    ownership: NativeOwnership;
    artifacts?: ImageArtifactOwnership;
    joined?: string;
  };
  async prepareNativeToolScenario(kind: NativeToolKind): Promise<{ binding: Binding }> {
    if (this.nativeToolPreparation || this.host.runtimePreset !== "standard")
      throw new Error("Native scenario already prepared");
    const root = await this.host.prepareInitial(nativeToolScenario(kind), "current");
    const workspace = join(this.host.root, "workspace");
    const artifacts = kind === "apiShowcase" ? prepareImageArtifacts(workspace) : undefined;
    const ownership = prepareNativeToolFile(workspace, kind);
    this.nativeToolPreparation = { kind, root, ownership, ...(artifacts ? { artifacts } : {}) };
    await this.host.preflight(root);
    if (
      rows((await this.host.messages(root.sessionId)).messages).some(
        (row) => row.role !== "system",
      ) ||
      this.host.control.attempts().length
    )
      throw new Error("Native preparation manufactured model work");
    return { binding: root };
  }
  isNativeToolOwnedSession(root: Binding, id: string): boolean {
    const prepared = this.nativeToolPreparation;
    if (
      !prepared ||
      prepared.root.sessionId !== root.sessionId ||
      root.nonce !== this.host.control.nonce
    )
      return false;
    const known = [root];
    if (!known.some((row) => row.sessionId === id)) return false;
    const startup = this.host.control.read(`${sessionKey(id)}.sdk-start.json`);
    assertSessionDefaultsStartup(startup, this.host.control.nonce);
    const loaded = this.host.control.loaded(id);
    if (
      startup.cwd !== join(this.host.root, "workspace") ||
      !startup.sessionFile?.startsWith(`${join(this.host.root, "agent/sessions")}/`) ||
      startup.extensionPath !== this.host.extensionPath ||
      loaded.extensionPath !== startup.extensionPath ||
      startup.provider !== PROVIDER ||
      startup.model !== MODEL ||
      startup.api !== API
    )
      throw new Error("Native actual session/source ownership refused");
    this.host.owned.add(id);
    return true;
  }
  async nativeApiCompletion(binding: Binding): Promise<void> {
    const prepared = this.nativeToolPreparation;
    const id = sessionKey(binding.sessionId);
    if (
      !prepared ||
      prepared.kind !== "apiShowcase" ||
      prepared.root !== binding ||
      prepared.joined ||
      binding.scenario !== "nativeApiShowcase" ||
      binding.role !== "current" ||
      binding.nonce !== this.host.control.nonce ||
      this.host.runtimePreset !== "standard" ||
      this.host.owned.size !== 1 ||
      !this.host.owned.has(id) ||
      !this.isNativeToolOwnedSession(binding, id)
    )
      throw new Error("Native API completion owner/profile refused");
    const loaded = this.host.control.loadedSessions();
    const actual = this.host.control.binding(id);
    if (
      loaded.length !== 1 ||
      loaded[0]?.sessionId !== id ||
      actual.scenario !== binding.scenario ||
      actual.role !== "current" ||
      actual.name !== binding.name
    )
      throw new Error("Native API completion actual binding refused");
    // POST202 may precede input admission. Do not require a premature input/result snapshot.
    // The unchanged canonical wait is additionally bounded by the unchanged Vitest 5s body.
    await this.host.control.waitMarker(id, 2, "native-sdk-ended");
    if (
      !this.host.control.has(id, 1, "input") ||
      !this.host.control.has(id, 2, "done") ||
      this.host.control.has(id, 2, "error") ||
      this.host.control.has(id, 2, "aborted")
    )
      throw new Error("Native API completion phase refused");
  }
  async nativeToolDrain(root: Binding): Promise<void> {
    const prepared = this.nativeToolPreparation;
    if (!prepared || prepared.root.sessionId !== root.sessionId)
      throw new Error("Native ownership unavailable");
    const { kind } = prepared;
    const current = root;
    const scenario = nativeToolScenario(kind);
    const count = nativeToolPlans[scenario].requests;
    // The finite visual read completes under the existing single 15s marker wait, not idle's 10s cap.
    // Its already-required real SDK agent_end owns completion; all other marker/idle paths stay unchanged.
    await this.host.control.waitMarker(current.sessionId, count, "done");
    const state = await this.host.idle(current.sessionId, true);
    await this.host.preflight(current);
    const queue = record(state.queue);
    if (
      !Array.isArray(queue.steering) ||
      queue.steering.length ||
      !Array.isArray(queue.followUp) ||
      queue.followUp.length
    )
      throw new Error("Native final queues not empty");
    const attempts = this.host.control.attempts();
    const aborted = this.host.control.has(current.sessionId, 1, "native-sdk-aborted");
    const all = rows((await this.host.messages(current.sessionId)).messages);
    all.filter((row) => row.role === "system").forEach((row) => assertImageArtifactSystem(row.raw));
    const turns = all.filter((row) => row.role !== "system");
    if (aborted) {
      throw new Error("Native cancellation receipts refused");
    } else {
      if (
        attempts.length !== count ||
        attempts.some(
          (row, index) =>
            row.sessionId !== current.sessionId ||
            row.admitted !== index + 1 ||
            row.outcome !== "done",
        ) ||
        !this.host.control.has(current.sessionId, count, "native-sdk-ended")
      )
        throw new Error("Native actual callback/end cardinality refused");
      for (let request = 1; request <= count; request++)
        if (
          !this.host.control.has(current.sessionId, request, "context") ||
          !this.host.control.has(current.sessionId, request, "done")
        )
          throw new Error("Native actual model context/completion missing");
      if (
        !this.host.control.has(current.sessionId, 1, "input") ||
        this.host.control.has(current.sessionId, 2, "input")
      )
        throw new Error("Native exact input cardinality refused");
      assertNativeToolContext(
        turns.slice(0, -1).map((row) => row.raw) as TranscriptContext["messages"],
        kind,
        count,
        current.sessionId,
        { provider: PROVIDER, model: MODEL, api: API },
      );
      const final = record(turns.at(-1)?.raw);
      if (
        final.role !== "assistant" ||
        final.stopReason !== "stop" ||
        final.provider !== PROVIDER ||
        final.model !== MODEL ||
        final.api !== API ||
        JSON.stringify(final.content) !==
          JSON.stringify(nativeToolContent(kind, count, current.sessionId))
      )
        throw new Error("Native actual final assistant refused");
      for (let request = 1; request <= count; request++)
        for (const call of nativeToolCalls(kind, request, current.sessionId)) {
          if (
            !["sdk-tool-start", "read-admitted", "read-boundary", "sdk-tool-end"].every((marker) =>
              this.host.control.has(
                current.sessionId,
                call.ordinal,
                marker as "sdk-tool-start" | "read-admitted" | "read-boundary" | "sdk-tool-end",
              ),
            )
          )
            throw new Error("Native actual tool phases missing");
          const receipt = nativeToolEnd(this.host.control, current.sessionId, call.ordinal);
          const result = turns.find(
            (row) => row.role === "toolResult" && row.toolCallId === call.id,
          );
          if (
            JSON.stringify(receipt.call) !== JSON.stringify(call) ||
            !result ||
            record(result.toolArgs).path !== nativeToolPath(kind)
          )
            throw new Error("Native tool source/argument receipt mismatch");
          assertNativeToolResult(kind, call, receipt.result);
          const raw = record(result.raw);
          const observed = record(receipt.result);
          if (
            raw.isError !== false ||
            raw.toolName !== call.name ||
            JSON.stringify(raw.content) !== JSON.stringify(observed.content) ||
            JSON.stringify(raw.details) !== JSON.stringify(observed.details)
          )
            throw new Error("Native persisted result differs from SDK tool-end");
        }
    }
    const tree = await this.host.get(`/api/session/tree?sessionId=${current.sessionId}`);
    const nodes = rows(tree.nodes);
    const entries = turns.map((row) => row.entryId);
    if (
      tree.sessionId !== current.sessionId ||
      tree.leafId !== entries.at(-1) ||
      entries.some((id) => typeof id !== "string") ||
      new Set(entries).size !== entries.length
    )
      throw new Error("Native actual tree identity refused");
    for (let index = 0; index < turns.length; index++) {
      const row = turns[index]!;
      const node = nodes.find((node) => node.id === row.entryId);
      const projectedRole = entryRole({ type: "message", message: row.raw });
      if (
        !node ||
        node.parentId !== row.parentEntryId ||
        node.role !== projectedRole ||
        node.isOnActivePath !== true
      )
        throw new Error(
          [
            fixtureMismatch("Native actual tree node present", true, !!node),
            fixtureMismatch(
              "Native actual tree parent",
              true,
              node?.parentId === row.parentEntryId,
            ),
            fixtureMismatch("Native canonical tree role", true, node?.role === projectedRole),
            fixtureMismatch("Native actual active path", true, node?.isOnActivePath === true),
          ].join("; "),
        );
      if (!index) continue;
      let parent = node.parentId;
      const seen = new Set<unknown>();
      while (parent !== turns[index - 1]!.entryId) {
        if (typeof parent !== "string" || seen.has(parent) || seen.size >= all.length)
          throw new Error("Native actual ancestry refused");
        seen.add(parent);
        const meta = all.find((row) => row.entryId === parent && row.role === "system");
        const ancestor = nodes.find((node) => node.id === parent);
        if (!meta || !ancestor || meta.parentEntryId !== ancestor.parentId)
          throw new Error("Native unexpected ancestry");
        parent = ancestor.parentId;
      }
    }
    inspectNativeToolFile(
      join(this.host.root, "workspace"),
      kind,
      aborted ? "either" : ["apiShowcase", "edit"].includes(kind) ? "after" : "before",
      prepared.ownership,
    );
    if (prepared.artifacts)
      inspectImageArtifacts(join(this.host.root, "workspace"), prepared.artifacts, "visual");
  }
}
