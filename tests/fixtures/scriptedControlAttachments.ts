import { dirname, join } from "node:path";
import {
  attachmentPlans,
  parseAttachmentInput,
  type AttachmentInputReceipt,
} from "./scriptedProviderAttachments.js";
import type { ScriptedControl } from "./scriptedProviderControl.js";
import { inspectOwnedAttachment, object } from "./scriptedProviderPlans.js";

export class ScriptedControlAttachments {
  constructor(private readonly control: ScriptedControl) {}

  attachmentInputReceipt(sessionId: string, request: number): AttachmentInputReceipt {
    if (request !== 1) throw new Error("Only one attachment request is configured");
    const value = this.control.read(`${sessionId}.attachment-input-1.json`);
    if (
      !object(value) ||
      value.nonce !== this.control.nonce ||
      value.sessionId !== sessionId ||
      value.request !== request ||
      typeof value.text !== "string" ||
      !object(value.file) ||
      !object(value.physical)
    ) {
      throw new Error("Missing attachment input observation");
    }
    const scenario = this.control.binding(sessionId).scenario;
    if (scenario !== "attachmentApiInvalidPng") throw new Error("Not an attachment session");
    parseAttachmentInput(scenario, join(dirname(this.control.root), "workspace"), value.text);
    return value as unknown as AttachmentInputReceipt;
  }

  admitAttachmentInput(sessionId: string, text: string, mode: unknown, idle: boolean): void {
    const binding = this.control.binding(sessionId);
    if (
      binding.scenario !== "attachmentApiInvalidPng" ||
      mode !== undefined ||
      !idle ||
      this.control.busy(sessionId) ||
      this.control.has(sessionId, 1, "input")
    )
      throw new Error("Unexpected attachment input");
    const workspace = join(dirname(this.control.root), "workspace");
    const file = parseAttachmentInput(binding.scenario, workspace, text);
    const physical = inspectOwnedAttachment(workspace, binding.scenario, file);
    if (!text.startsWith(attachmentPlans[binding.scenario].input))
      throw new Error("Wrong attachment prompt");
    this.control.write(`${sessionId}.attachment-input-1.json`, {
      version: 1,
      nonce: this.control.nonce,
      sessionId,
      request: 1,
      text,
      mode: "idle",
      file,
      physical,
    });
    this.control.mark(sessionId, 1, "input");
  }
}
