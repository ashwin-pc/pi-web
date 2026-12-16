import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type Model,
  type ToolCall,
} from "@earendil-works/pi-ai";
import { message } from "./scriptedModel.js";

/** Mutable partials and balanced SDK event pairs shared by every scripted reply. */
export class ScriptedWriter {
  readonly stream = createAssistantMessageEventStream();
  readonly output: AssistantMessage;
  private openText?: number;
  private openThinking?: number;
  constructor(model: Model<Api>) {
    this.output = message(model);
  }

  startText(): number {
    const index = this.output.content.length;
    this.output.content.push({ type: "text", text: "" });
    this.openText = index;
    this.stream.push({
      type: "text_start",
      contentIndex: index,
      partial: this.output,
    });
    return index;
  }
  textDelta(index: number, delta: string): void {
    const block = this.output.content[index];
    if (block?.type !== "text") throw new Error("No open text block");
    block.text += delta;
    this.stream.push({
      type: "text_delta",
      contentIndex: index,
      delta,
      partial: this.output,
    });
  }
  endText(index: number): void {
    const block = this.output.content[index];
    if (block?.type !== "text") throw new Error("No open text block");
    this.stream.push({
      type: "text_end",
      contentIndex: index,
      content: block.text,
      partial: this.output,
    });
    this.openText = undefined;
  }
  text(value: string): void {
    const index = this.startText();
    this.textDelta(index, value);
    this.endText(index);
  }
  tool(value: ToolCall): void {
    const index = this.output.content.length;
    const call: ToolCall = { ...value, arguments: {} };
    this.output.content.push(call);
    this.stream.push({
      type: "toolcall_start",
      contentIndex: index,
      partial: this.output,
    });
    call.arguments = value.arguments;
    this.stream.push({
      type: "toolcall_delta",
      contentIndex: index,
      delta: JSON.stringify(call.arguments),
      partial: this.output,
    });
    this.stream.push({
      type: "toolcall_end",
      contentIndex: index,
      toolCall: call,
      partial: this.output,
    });
  }
  thinking(parts: readonly string[]): void {
    const index = this.output.content.length;
    const block = { type: "thinking" as const, thinking: "" };
    this.output.content.push(block);
    this.openThinking = index;
    this.stream.push({
      type: "thinking_start",
      contentIndex: index,
      partial: this.output,
    });
    for (const delta of parts) {
      block.thinking += delta;
      this.stream.push({
        type: "thinking_delta",
        contentIndex: index,
        delta,
        partial: this.output,
      });
    }
  }
  endThinking(): void {
    const index = this.openThinking;
    if (index === undefined) return;
    const block = this.output.content[index];
    if (block?.type !== "thinking") throw new Error("No open thinking block");
    this.stream.push({
      type: "thinking_end",
      contentIndex: index,
      content: block.thinking,
      partial: this.output,
    });
    this.openThinking = undefined;
  }
  closeOpenBlocks(): void {
    if (this.openText !== undefined) this.endText(this.openText);
    this.endThinking();
  }
}
