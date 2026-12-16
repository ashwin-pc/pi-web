import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { record, rows } from "./scriptedHostHttp.js";
import { assertAttachmentDescriptor } from "./scriptedProviderAttachments.js";
import { API, MODEL, PROVIDER, type Binding } from "./scriptedProviderControl.js";
import type { ScriptedProviderHostApp } from "./scriptedProviderHostApp.js";

export class ScriptedHostAttachments {
  constructor(private readonly host: ScriptedProviderHostApp) {}

  prepareAttachmentApi(): Promise<Binding> {
    return this.host.prepareInitial("attachmentApiInvalidPng");
  }

  /** Add explicit session routing and authentication, without waiting or consuming responses. */
  attachmentApiFetch(binding: Binding, path: string, init: RequestInit = {}): Promise<Response> {
    const target = new URL(path, this.host.origin);
    if (target.origin !== this.host.origin) throw new Error("Expected fixture API origin");
    let body = init.body;
    if (target.pathname === "/api/prompt" && typeof body === "string") {
      body = JSON.stringify({ ...record(JSON.parse(body)), sessionId: binding.sessionId });
    } else if (["/api/messages", "/api/attachments"].includes(target.pathname)) {
      target.searchParams.set("sessionId", binding.sessionId);
    }
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries(this.host.mutationHeaders)) headers.set(key, value);
    headers.set("x-pi-web-test-client-intent", "api-test");
    const deadline = AbortSignal.timeout(this.host.remainingWork());
    return fetch(target, {
      ...init,
      headers,
      body,
      redirect: "error",
      signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline,
    });
  }

  async assertOwnedUploadDirectory(binding: Binding, value: unknown): Promise<void> {
    assertAttachmentDescriptor("attachmentApiInvalidPng", join(this.host.root, "workspace"), value);
    const input = this.host.control.attachmentInputReceipt(binding.sessionId, 1);
    if (input.file.id !== value.id || input.file.path !== value.path)
      throw new Error("Wrong uploaded file");
    const names = readdirSync(dirname(value.path));
    if (names.length !== 1 || names[0] !== value.name)
      throw new Error("Unexpected upload directory contents");
  }

  async attachmentApiDrain(binding: Binding): Promise<void> {
    await this.host.control.waitMarker(binding.sessionId, 1, "done");
    await this.host.preflight(binding);
    const state = await this.host.idle(binding.sessionId, true);
    const queue = record(state.queue);
    if (rows(queue.steering).length || rows(queue.followUp).length)
      throw new Error("Attachment run left queued input");
    const attempts = this.host.control.attempts();
    if (
      attempts.length !== 1 ||
      attempts[0]?.sessionId !== binding.sessionId ||
      attempts[0].admitted !== 1 ||
      attempts[0].outcome !== "done"
    )
      throw new Error("Unexpected attachment model calls");
    const input = this.host.control.attachmentInputReceipt(binding.sessionId, 1);
    if (existsSync(dirname(input.file.path))) throw new Error("Deleted upload still exists");
    const messages = rows((await this.host.messages(binding.sessionId)).messages).filter(
      (item) => item.role !== "system",
    );
    const user = messages[0];
    const assistant = messages[1];
    const raw = record(user?.raw);
    const text = typeof raw.content === "string" ? raw.content : rows(raw.content)[0]?.text;
    const output = record(assistant?.raw);
    if (
      messages.length !== 2 ||
      user?.role !== "user" ||
      user.text !== "describe this" ||
      text !== input.text ||
      rows(user.attachments)[0]?.id !== input.file.id ||
      assistant?.role !== "assistant" ||
      output.stopReason !== "stop" ||
      output.provider !== PROVIDER ||
      output.model !== MODEL ||
      output.api !== API ||
      JSON.stringify(output.content) !==
        JSON.stringify([{ type: "text", text: "Mock response." }]) ||
      !this.host.control.has(binding.sessionId, 1, "context")
    )
      throw new Error("Attachment SDK context/privacy/history mismatch");
  }
}
