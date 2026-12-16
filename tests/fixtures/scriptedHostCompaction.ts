import { join } from "node:path";
import { fixtureMismatch } from "./scriptedHostHttp.js";
import {
  assertEstimatedSummaryUsage,
  assertSummarySeedOwner,
  branchInputB,
  branchReplyA,
  branchRetryFailure,
  compactionPlans,
  compactionSeedFinal,
  compactionSeedInput,
  compactionSummaryText,
  inspectSummaryFiles,
  isCompactionScenario,
  prepareSummaryFiles,
  summaryReadCallId,
  summaryReadIndexes,
  summaryReadMarker,
  summaryReadText,
  type CompactionScenario,
  type SummaryFileIdentity,
} from "./scriptedProviderCompaction.js";
import { API, MODEL, PROVIDER, type Binding } from "./scriptedProviderControl.js";
import { assertImageArtifactSystem } from "./scriptedProviderImageArtifact.js";
import { assertSessionDefaultsStartup } from "./scriptedProviderSessionDefaults.js";

import { record, rows } from "./scriptedHostHttp.js";
import type { ScriptedProviderHostApp } from "./scriptedProviderHostApp.js";

export class ScriptedHostCompaction {
  constructor(private readonly host: ScriptedProviderHostApp) {}
  compactionPreparation?: {
    binding: Binding;
    root?: Binding;
    older?: Binding;
    files?: readonly SummaryFileIdentity[];
    targetId?: string;
    navigation?: Promise<Record<string, unknown>>;
  };
  async prepareCompactionHistory(
    scenario: CompactionScenario,
  ): Promise<{ binding: Binding; older?: Binding }> {
    if (
      !isCompactionScenario(scenario) ||
      this.compactionPreparation ||
      this.host.runtimePreset !==
        (scenario === "branchSummaryRetry" ? "branchSummaryRetry" : "standard")
    )
      throw new Error("Compaction finite setup/preset refused");

    const binding = await this.host.prepareInitial(scenario, "current");
    this.compactionPreparation = { binding };
    if (
      rows((await this.host.messages(binding.sessionId)).messages).some(
        (row) => row.role !== "system",
      ) ||
      this.host.control.attempts().length
    )
      throw new Error("Compaction setup must start actually empty");
    if (scenario === "branchSummaryRetry") {
      const rootTree = await this.host.get(`/api/session/tree?sessionId=${binding.sessionId}`);
      if (typeof rootTree.leafId !== "string")
        throw new Error("Actual metadata branch root missing");
      const first = await this.host.prompt(binding);
      if (first.ok !== true || first.admission !== "confirmed")
        throw new Error("Branch A admission refused");
      await this.host.control.waitMarker(binding.sessionId, 1, "done");
      await this.host.idle(binding.sessionId, true);
      const firstTree = await this.host.get(`/api/session/tree?sessionId=${binding.sessionId}`);
      if (typeof firstTree.leafId !== "string") throw new Error("Actual branch A leaf missing");
      this.compactionPreparation.targetId = firstTree.leafId;
      await this.host.request("/api/session/tree/navigate", {
        sessionId: binding.sessionId,
        targetId: rootTree.leafId,
      });
      const second = await this.host.request("/api/prompt", {
        sessionId: binding.sessionId,
        message: branchInputB,
        waitFor: "admission",
      });
      if (second.ok !== true || second.admission !== "confirmed")
        throw new Error("Branch B admission refused");
    } else {
      assertSummarySeedOwner(
        this.host.control,
        binding.sessionId,
        join(this.host.root, "workspace"),
      );
      this.compactionPreparation.files = prepareSummaryFiles(join(this.host.root, "workspace"));
      const admitted = await this.host.prompt(binding);
      if (admitted.ok !== true || admitted.admission !== "confirmed")
        throw new Error("Actual eligible-history admission refused");
    }
    await this.host.control.waitMarker(binding.sessionId, 2, "done");
    await this.host.idle(binding.sessionId, true);
    if (!this.host.control.summaryProof(binding.sessionId))
      throw new Error("Native public preparation proof missing");

    return {
      binding,
      ...(this.compactionPreparation.older ? { older: this.compactionPreparation.older } : {}),
    };
  }
  compactionTokensBefore(binding: Binding): number {
    if (this.compactionPreparation?.binding !== binding)
      throw new Error("Foreign compaction owner");
    const proof = this.host.control.summaryProof(binding.sessionId);
    if (!proof) throw new Error("Actual SDK token source missing");
    return proof.tokensBefore;
  }
  startBranchSummary(binding: Binding): void {
    const prepared = this.compactionPreparation;
    if (
      !prepared ||
      prepared.binding !== binding ||
      binding.scenario !== "branchSummaryRetry" ||
      !prepared.targetId ||
      prepared.navigation
    )
      throw new Error("Real summarized navigation phase refused");
    const proof = this.host.control.summaryProof(binding.sessionId);
    if (!proof || proof.targetId !== prepared.targetId)
      throw new Error("Actual abandoned branch/target join missing");
    prepared.navigation = this.host.request("/api/session/tree/navigate", {
      sessionId: binding.sessionId,
      targetId: prepared.targetId,
      summarize: true,
    });
    void prepared.navigation.catch(() => undefined); // Original retry UI observes the live operation; drain retains/rethrows its cause.
  }
  async compactionDrain(
    binding: Binding,
    events: readonly Record<string, unknown>[],
  ): Promise<void> {
    try {
      const prepared = this.compactionPreparation;
      if (!prepared || prepared.binding !== binding || !isCompactionScenario(binding.scenario))
        throw new Error("Foreign summary drain");
      const scenario = binding.scenario;
      const plan = compactionPlans[scenario];
      const proof = this.host.control.summaryProof(binding.sessionId);
      if (!proof) throw new Error("Summary actual public proof absent");
      let navigationReceipt: Record<string, unknown> | undefined;
      if (scenario === "branchSummaryRetry") {
        if (!prepared.navigation) throw new Error("Native navigation never started");
        navigationReceipt = await prepared.navigation;
      }
      await this.host.control.waitMarker(binding.sessionId, plan.callbacks, "done");
      await this.host.preflight(binding);
      const state = await this.host.idle(binding.sessionId, true);
      const queue = record(state.queue);
      if (
        !Array.isArray(queue.steering) ||
        !Array.isArray(queue.followUp) ||
        queue.steering.length ||
        queue.followUp.length
      )
        throw new Error("Summary native queues not empty");

      const attempts = this.host.control.attempts();
      if (
        attempts.length !== plan.callbacks ||
        attempts.some(
          (attempt, index) =>
            attempt.admitted !== index + 1 ||
            (index < plan.preparation
              ? attempt.sessionId !== binding.sessionId ||
                attempt.ownerSessionId !== undefined ||
                attempt.outcome !== "done"
              : attempt.ownerSessionId !== binding.sessionId ||
                attempt.sessionId === binding.sessionId ||
                attempt.outcome !==
                  (scenario === "branchSummaryRetry" && index < 4 ? "error" : "done")),
        )
      )
        throw new Error("Actual model/summary routing/callback accounting refused");
      const summaryAttempts = attempts.slice(plan.preparation);
      if (new Set(summaryAttempts.map((attempt) => attempt.sessionId)).size !== 1)
        throw new Error("SDK retry changed its native summary routing operation");
      const history = rows((await this.host.messages(binding.sessionId)).messages);
      const branch = rows(
        (await this.host.get(`/api/messages?sessionId=${binding.sessionId}&scope=branch`)).messages,
      );
      const tree = await this.host.get(`/api/session/tree?sessionId=${binding.sessionId}`);
      const nodes = rows(tree.nodes);
      const snapshots = branch.map((row) => record(row.raw));
      snapshots.filter((row) => row.role === "system").forEach(assertImageArtifactSystem);
      const users = snapshots.filter((row) => row.role === "user");
      const assistants = snapshots.filter((row) => row.role === "assistant");
      const results = snapshots.filter((row) => row.role === "toolResult");
      const expectedUsers =
        scenario === "branchSummaryRetry"
          ? [compactionPlans.branchSummaryRetry.input]
          : [compactionSeedInput, ...[]];
      if (
        users.length !== expectedUsers.length ||
        users.some(
          (row, index) =>
            JSON.stringify(row.content) !==
            JSON.stringify([{ type: "text", text: expectedUsers[index] }]),
        )
      )
        throw new Error("Summary native user/handled-input accounting refused");
      assistants.forEach((row) => assertEstimatedSummaryUsage(row.usage));
      if (
        assistants.some(
          (row) =>
            row.provider !== PROVIDER ||
            row.model !== MODEL ||
            row.api !== API ||
            row.errorMessage !== undefined ||
            !["stop", "toolUse"].includes(String(row.stopReason)),
        )
      )
        throw new Error("Summary actual assistant source refused");
      for (const row of [...history, ...branch])
        if (
          typeof row.entryId !== "string" ||
          !nodes.some(
            (node) =>
              node.id === row.entryId &&
              node.isOnActivePath === true &&
              (node.parentId ?? undefined) === row.parentEntryId,
          )
        )
          throw new Error("Summary actual history/tree entry join refused");
      if (
        tree.sessionId !== binding.sessionId ||
        !nodes.some((node) => node.id === tree.leafId && node.isCurrentLeaf === true)
      )
        throw new Error("Summary actual leaf missing");
      if (scenario === "branchSummaryRetry") {
        if (
          results.length ||
          assistants.length !== 1 ||
          JSON.stringify(assistants[0]?.content) !==
            JSON.stringify([{ type: "text", text: branchReplyA }]) ||
          !nodes.some((node) => node.id === proof.fromId && node.isOnActivePath === false)
        )
          throw new Error("Genuine abandoned branch not retained");
        const summaries = history.filter((row) => record(row.raw).role === "branchSummary");
        if (summaries.length !== 1)
          throw new Error(
            fixtureMismatch("Actual projected SDK branch summary count", 1, summaries.length),
          );
        const raw = record(summaries[0]!.raw);
        if (
          raw.fromId !== proof.fromId ||
          typeof raw.summary !== "string" ||
          !raw.summary.includes(compactionSummaryText) ||
          summaries[0]?.parentEntryId !== proof.targetId ||
          tree.leafId !== summaries[0]?.entryId
        )
          throw new Error("Actual persisted branch summary/target refused");
        const entry = record(navigationReceipt?.summaryEntry);
        if (
          navigationReceipt?.ok !== true ||
          navigationReceipt.cancelled !== false ||
          entry.type !== "branch_summary" ||
          entry.id !== summaries[0]?.entryId ||
          entry.parentId !== proof.targetId ||
          entry.fromId !== proof.fromId ||
          entry.summary !== raw.summary ||
          entry.fromHook === true ||
          record(navigationReceipt.state).sessionId !== binding.sessionId
        )
          throw new Error("Actual public SDK branch-summary entry receipt refused");
        assertEstimatedSummaryUsage(entry.usage);
        const retries = events.filter(
          (event) => event.type === "auto_retry_start" || event.type === "auto_retry_end",
        );
        if (
          events.length !== 5 ||
          retries.length !== 5 ||
          retries[0]?.source !== "summarization" ||
          retries[0].attempt !== 1 ||
          retries[0].maxAttempts !== 3 ||
          retries[0].delayMs !== 400 ||
          retries[0].errorMessage !== branchRetryFailure ||
          retries[1]?.source !== "branchSummary" ||
          retries[2]?.source !== "summarization" ||
          retries[2].attempt !== 2 ||
          retries[2].maxAttempts !== 3 ||
          retries[2].delayMs !== 800 ||
          retries[2].errorMessage !== branchRetryFailure ||
          retries[3]?.source !== "branchSummary" ||
          retries[4]?.type !== "auto_retry_end" ||
          retries[4].source !== "summarization" ||
          retries[4].success !== true ||
          [retries[1], retries[3]].some((event) =>
            ["attempt", "maxAttempts", "delayMs", "errorMessage"].some(
              (key) => event[key] !== undefined,
            ),
          )
        ) {
          // Failure-only, source-controlled primitive codes from the existing detached JSON ledger.
          const typeCode = (value: unknown) =>
            ["undefined", "object", "boolean", "number", "string"].indexOf(typeof value);
          const enumCode = (value: unknown, allowed: readonly string[]) =>
            typeof value === "string" ? allowed.indexOf(value) + 1 : 0;
          const numberCode = (value: unknown) =>
            value === undefined
              ? -1
              : typeof value !== "number"
                ? -2
                : !Number.isFinite(value)
                  ? -3
                  : !Number.isInteger(value)
                    ? -4
                    : value < 0 || value > 10000
                      ? -5
                      : value;
          const fields = [
            "type",
            "source",
            "attempt",
            "maxAttempts",
            "delayMs",
            "errorMessage",
            "success",
          ] as const;
          throw new Error("Actual native summary retry sequence refused", {
            cause: new Error(
              JSON.stringify({
                v: 1,
                p: "branchRetry",
                n: events.length,
                r: events
                  .slice(0, 5)
                  .map((event) => [
                    typeCode(event.type),
                    enumCode(event.type, [
                      "auto_retry_start",
                      "auto_retry_end",
                      "compaction_start",
                      "compaction_end",
                    ]),
                    typeCode(event.source),
                    enumCode(event.source, ["summarization", "branchSummary"]),
                    numberCode(event.attempt),
                    numberCode(event.maxAttempts),
                    numberCode(event.delayMs),
                    typeCode(event.success),
                    event.success === true ? 1 : event.success === false ? 0 : -1,
                    typeCode(event.errorMessage),
                    event.errorMessage === branchRetryFailure,
                    fields.reduce(
                      (mask, field, index) => mask | (Object.hasOwn(event, field) ? 1 << index : 0),
                      0,
                    ),
                  ]),
              }),
            ),
          });
        }
      } else {
        if (!prepared.files) throw new Error("Summary input identity missing");
        assertSummarySeedOwner(
          this.host.control,
          binding.sessionId,
          join(this.host.root, "workspace"),
        );
        inspectSummaryFiles(join(this.host.root, "workspace"), prepared.files);
        if (results.length !== 8 || assistants.length !== 2)
          throw new Error("Summary real eligible history cardinality refused");
        for (const index of summaryReadIndexes)
          if (
            results[index]?.toolCallId !== summaryReadCallId(binding.sessionId, index) ||
            results[index]?.isError !== false ||
            JSON.stringify(results[index]?.content) !==
              JSON.stringify([{ type: "text", text: summaryReadText(index) }]) ||
            !this.host.control.has(binding.sessionId, 1, summaryReadMarker(index, "end"))
          )
            throw new Error("Summary native read content/receipt refused");
        if (
          JSON.stringify(assistants[1]?.content) !==
          JSON.stringify([{ type: "text", text: compactionSeedFinal }])
        )
          throw new Error("Summary genuine final text refused");
        const lifecycle = events.filter(
          (event) => event.type === "compaction_start" || event.type === "compaction_end",
        );
        const end = lifecycle[1];
        if (
          events.length !== 2 ||
          lifecycle.length !== 2 ||
          lifecycle[0]?.type !== "compaction_start" ||
          lifecycle[0].reason !== "manual" ||
          end?.type !== "compaction_end" ||
          end.reason !== "manual" ||
          end.willRetry !== false ||
          end.aborted !== false
        )
          throw new Error("Actual native compaction lifecycle refused");
        const compactNodes = nodes.filter((node) => node.type === "compaction");
        {
          const result = record(end.result);
          assertEstimatedSummaryUsage(result.usage);
          const compacted = history.filter((row) => record(row.raw).role === "compactionSummary");
          const raw = record(compacted[0]?.raw);
          if (
            compactNodes.length !== 1 ||
            compacted.length !== 1 ||
            compactNodes[0]?.id !== compacted[0]?.entryId ||
            tree.leafId !== compactNodes[0]?.id ||
            result.tokensBefore !== proof.tokensBefore ||
            result.firstKeptEntryId !== proof.targetId ||
            raw.tokensBefore !== proof.tokensBefore ||
            raw.summary !== result.summary ||
            typeof raw.summary !== "string" ||
            !raw.summary.includes(compactionSummaryText) ||
            !nodes.some((node) => node.id === proof.targetId)
          )
            throw new Error("Actual SDK compaction entry/count/kept boundary refused");
        }
      }
      const startup = this.host.control.read(`${binding.sessionId}.sdk-start.json`);
      assertSessionDefaultsStartup(startup, this.host.control.nonce);
      if (
        startup.sessionId !== binding.sessionId ||
        startup.provider !== PROVIDER ||
        startup.model !== MODEL ||
        startup.api !== API ||
        startup.extensionPath !== this.host.extensionPath ||
        startup.reason !== (prepared.root ? "new" : "startup") ||
        (!prepared.root && startup.previousSessionFile !== null) ||
        state.cwd !== startup.cwd ||
        state.sessionFile !== startup.sessionFile ||
        record(state.stats).conversationMessages !== history.length
      )
        throw new Error("Summary native persistence source changed");
      const loaded = this.host.control.loadedSessions();
      const expectedIds = [
        binding.sessionId,
        ...(prepared.root ? [prepared.root.sessionId] : []),
        ...(prepared.older ? [prepared.older.sessionId] : []),
      ];
      if (
        loaded.length !== expectedIds.length ||
        loaded.some((row) => !expectedIds.includes(row.sessionId))
      )
        throw new Error("Summary actual SDK role cardinality changed");
      if (prepared.older) await this.host.verifySeededOlder(binding, prepared.older);
    } catch (error) {
      throw new AggregateError([error], "Native compaction/summary post-oracle proof failed", {
        cause: error,
      });
    }
  }
}
