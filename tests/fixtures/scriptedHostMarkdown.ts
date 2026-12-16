import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  commandInputPlans,
  commandInputText,
  isCommandInputScenario,
  type CommandInputScenario,
} from "./scriptedProviderCommandInput.js";
import {
  API,
  MODEL,
  PROVIDER,
  inputForRequest,
  streamFollowSeed,
  type Binding,
} from "./scriptedProviderControl.js";
import { assertCustomMessageHistory } from "./scriptedProviderCustomMessage.js";
import {
  isMarkdownScenario,
  markdownRead,
  markdownToolCallId,
  streamingMarkdownFixtureBlocks,
  type MarkdownScenario,
} from "./scriptedProviderMarkdown.js";

import { record, rows } from "./scriptedHostHttp.js";
import type { ScriptedProviderHostApp } from "./scriptedProviderHostApp.js";

export class ScriptedHostMarkdown {
  constructor(private readonly host: ScriptedProviderHostApp) {}
  async customMessageDrain(binding: Binding): Promise<void> {
    if (binding.scenario !== "customMessageCard" || !this.host.owned.has(binding.sessionId))
      throw new Error("Custom actual session ownership refused");
    await this.host.preflight(binding);
    const state = await this.host.idle(binding.sessionId, true);
    const queue = record(state.queue);
    if (
      !Array.isArray(queue.steering) ||
      queue.steering.length ||
      !Array.isArray(queue.followUp) ||
      queue.followUp.length
    )
      throw new Error("Custom queues not empty");
    for (const marker of [
      "input",
      "custom-hook-entered",
      "custom-hook-returned",
      "custom-sdk-aborted",
    ] as const) {
      if (!this.host.control.has(binding.sessionId, 1, marker))
        throw new Error("Custom genuine hook or native SDK cancellation receipt missing");
    }
    const attempts = this.host.control.attempts();
    if (
      attempts.length > 1 ||
      this.host.control.has(binding.sessionId, 2, "input") ||
      this.host.control.has(binding.sessionId, 1, "done") ||
      this.host.control.has(binding.sessionId, 1, "error")
    )
      throw new Error("Custom unexpected completion or extra input");
    const callback = attempts.length === 1;
    if (
      callback &&
      (attempts[0]?.sessionId !== binding.sessionId ||
        attempts[0].admitted !== 1 ||
        attempts[0].outcome !== "aborted" ||
        !this.host.control.has(binding.sessionId, 1, "context") ||
        !this.host.control.has(binding.sessionId, 1, "custom-model-aborted") ||
        !this.host.control.has(binding.sessionId, 1, "aborted"))
    )
      throw new Error("Custom callback started without genuine signal abort/context proof");
    if (!callback && this.host.control.has(binding.sessionId, 1, "request"))
      throw new Error("Custom callback admission without actual invocation");
    const all = rows((await this.host.messages(binding.sessionId)).messages);
    assertCustomMessageHistory(all, { provider: PROVIDER, model: MODEL, api: API }, callback);
    const turns = all.filter((item) => item.role !== "system");
    const tree = await this.host.get(`/api/session/tree?sessionId=${binding.sessionId}`);
    const nodes = rows(tree.nodes);
    if (tree.sessionId !== binding.sessionId || tree.leafId !== turns.at(-1)?.entryId)
      throw new Error("Custom actual tree leaf mismatch");
    for (let index = 1; index < turns.length; index++) {
      const current = turns[index]!;
      const node = nodes.find((item) => item.id === current.entryId);
      if (!node || node.parentId !== current.parentEntryId)
        throw new Error("Custom actual SDK parent mismatch");
      let parent = node.parentId;
      const visited = new Set<unknown>();
      while (parent !== turns[index - 1]!.entryId) {
        if (typeof parent !== "string" || visited.has(parent) || visited.size >= all.length)
          throw new Error("Custom SDK ancestry missing");
        visited.add(parent);
        const system = all.find((item) => item.role === "system" && item.entryId === parent);
        const ancestor = nodes.find((item) => item.id === parent);
        if (!system || !ancestor || ancestor.parentId !== system.parentEntryId)
          throw new Error("Custom non-system ancestry refused");
        parent = ancestor.parentId;
      }
    }
    if (!nodes.some((item) => item.id === turns[0]?.entryId))
      throw new Error("Custom real user entry missing");
  }
  async prepareCommandInput(scenario: CommandInputScenario): Promise<Binding> {
    return this.prepareCommandInputSession(scenario, false);
  }
  async prepareCommandInputSession(
    scenario: CommandInputScenario,
    initial: boolean,
  ): Promise<Binding> {
    if (!isCommandInputScenario(scenario)) throw new Error("Next-four preparation refused");
    const binding = initial
      ? await this.host.prepareInitial(scenario, undefined)
      : await this.host.create(scenario);

    await this.host.preflight(binding); // Public commands/resources closed BEFORE browser navigation/Send.
    if (
      rows((await this.host.messages(binding.sessionId)).messages).length !== 0 ||
      this.host.control.attempts().length !== 0
    )
      throw new Error("Next-four session was not empty");
    return binding;
  }
  async commandInputDrain(binding: Binding): Promise<void> {
    if (!isCommandInputScenario(binding.scenario)) throw new Error("Not a command-input binding");
    const scenario = binding.scenario;
    const count = commandInputPlans[scenario].requests;
    await this.host.control.waitMarker(binding.sessionId, count, "done");
    await this.host.preflight(binding);
    const state = await this.host.idle(binding.sessionId, true);
    const queue = record(state.queue);
    if (
      !Array.isArray(queue.steering) ||
      !Array.isArray(queue.followUp) ||
      queue.steering.length ||
      queue.followUp.length
    )
      throw new Error("Next-four unexpectedly queued");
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
      throw new Error("Unexpected command-input callback accounting");
    if (
      !this.host.control.has(binding.sessionId, 1, "input") ||
      this.host.control.has(binding.sessionId, 2, "input")
    )
      throw new Error("Next-four input/continuation admission mismatch");
    for (let request = 1; request <= count; request++) {
      if (
        !this.host.control.has(binding.sessionId, request, "context") ||
        !this.host.control.has(binding.sessionId, request, "done")
      )
        throw new Error("Missing command-input actual context/completion");
    }
    const all = rows((await this.host.messages(binding.sessionId)).messages);
    const messages = all.filter((item) => item.role !== "system");
    if (
      messages.map((item) => item.role).join(",") !== "user,assistant" ||
      messages[0]?.text !== commandInputPlans[scenario].wireInput
    )
      throw new Error("Unexpected command-input stored history");
    const entries = messages.map((item) => item.entryId);
    if (
      entries.some((id) => typeof id !== "string" || !/^[a-zA-Z0-9-]{1,128}$/.test(id)) ||
      new Set(entries).size !== messages.length
    )
      throw new Error("Missing command-input public history entry identity");
    const rawUser = record(messages[0]?.raw);
    if (
      JSON.stringify(rawUser.content) !==
      JSON.stringify([{ type: "text", text: commandInputPlans[scenario].wireInput }])
    )
      throw new Error("Next-four stored user source mismatch");
    for (let request = 1; request <= count; request++) {
      const assistant = messages[1];
      const raw = record(assistant?.raw);
      const expectedContent: unknown[] = [
        { type: "text", text: commandInputText(scenario, request) },
      ];

      if (
        raw.role !== "assistant" ||
        raw.provider !== PROVIDER ||
        raw.model !== MODEL ||
        raw.api !== API ||
        raw.stopReason !== "stop" ||
        JSON.stringify(raw.content) !== JSON.stringify(expectedContent)
      )
        throw new Error("Actual command-input assistant/context mismatch");
    }
  }
  private markdownPrepared = false;
  async prepareMarkdown(scenario: MarkdownScenario): Promise<Binding> {
    if (!isMarkdownScenario(scenario) || this.markdownPrepared)
      throw new Error("Owned seeded Markdown preparation refused");
    const binding = await this.host.create(scenario);
    const workspace = join(this.host.root, "workspace");
    const src = join(workspace, "src");
    mkdirSync(src, { mode: 0o700 }); // Exclusive fixed child; never adopt an existing directory.
    writeFileSync(join(workspace, markdownRead.path), markdownRead.contents);
    this.markdownPrepared = true;
    this.verifyMarkdownFile();
    await this.host.seedHistory(binding);
    return binding;
  }
  verifyMarkdownFile(): void {
    this.verifyOwnedReadFile(markdownRead, this.markdownPrepared);
  }
  verifyOwnedReadFile(read: { path: string; contents: string }, expected: unknown): void {
    if (
      !expected ||
      readFileSync(join(this.host.root, "workspace", read.path), "utf8") !== read.contents
    )
      throw new Error("SDK read source file changed");
  }
  async markdownDrain(binding: Binding): Promise<void> {
    if (!isMarkdownScenario(binding.scenario))
      throw new Error("Not a finite seeded rich Markdown plan");
    await this.host.control.waitMarker(binding.sessionId, 3, "done");
    await this.host.preflight(binding);
    const state = await this.host.idle(binding.sessionId, true);
    this.verifyMarkdownFile();
    const queue = record(state.queue);
    if (
      !Array.isArray(queue.steering) ||
      !Array.isArray(queue.followUp) ||
      queue.steering.length ||
      queue.followUp.length
    )
      throw new Error("Markdown unexpectedly queued");
    const attempts = this.host.control.attempts();
    if (
      attempts.length !== 3 ||
      attempts.some(
        (item, index) =>
          item.sessionId !== binding.sessionId ||
          item.admitted !== index + 1 ||
          item.outcome !== "done",
      )
    )
      throw new Error("Unexpected Markdown callback accounting");
    for (const request of [1, 2, 3]) {
      if (
        !this.host.control.has(binding.sessionId, request, "done") ||
        (request > 1 && !this.host.control.has(binding.sessionId, request, "context"))
      )
        throw new Error("Missing Markdown context/completion");
    }
    if (
      !this.host.control.has(binding.sessionId, 1, "input") ||
      !this.host.control.has(binding.sessionId, 2, "input") ||
      this.host.control.has(binding.sessionId, 3, "input") ||
      !this.host.control.has(binding.sessionId, 2, "sdk-tool-start") ||
      !this.host.control.has(binding.sessionId, 2, "sdk-tool-end") ||
      !this.host.control.has(binding.sessionId, 2, "read-admitted") ||
      !this.host.control.has(binding.sessionId, 2, "read-boundary")
    )
      throw new Error("Missing actual native read path");
    const messages = rows((await this.host.messages(binding.sessionId)).messages).filter(
      (item) => item.role !== "system",
    );
    if (
      messages.length !== 6 ||
      messages.map((item) => item.role).join(",") !==
        "user,assistant,user,assistant,toolResult,assistant" ||
      messages[0]?.text !== streamFollowSeed.input ||
      messages[1]?.text !== streamFollowSeed.final ||
      messages[2]?.text !== inputForRequest(binding.scenario, 2)
    )
      throw new Error("Unexpected stored Markdown history");
    const id = markdownToolCallId(binding.sessionId);
    const expectedContent = [
      [{ type: "text", text: streamFollowSeed.final }],
      [
        { type: "text", text: streamingMarkdownFixtureBlocks[0] },
        { type: "toolCall", id, name: "read", arguments: { path: markdownRead.path } },
      ],
      [{ type: "text", text: streamingMarkdownFixtureBlocks[1] }],
    ];
    for (const [index, position] of [1, 3, 5].entries()) {
      const raw = record(messages[position]?.raw);
      if (
        raw.provider !== PROVIDER ||
        raw.model !== MODEL ||
        raw.api !== API ||
        raw.stopReason !== (index === 1 ? "toolUse" : "stop") ||
        JSON.stringify(raw.content) !== JSON.stringify(expectedContent[index])
      )
        throw new Error("Stored genuine Markdown assistant mismatch");
    }
    const result = record(messages[4]?.raw);
    if (
      result.toolCallId !== id ||
      result.toolName !== "read" ||
      result.isError !== false ||
      JSON.stringify(result.content) !==
        JSON.stringify([{ type: "text", text: markdownRead.contents }])
    )
      throw new Error("Stored genuine read result mismatch");
  }
}
