/** Opt-in example: offer one editable reply, without sending it. */
import { buildSessionContext } from "@earendil-works/pi-coding-agent";
import type { PiWebExtensionAPI, PiWebExtensionContext } from "@ashwin-pc/pi-web/extensions";

const KEY = "suggested-reply.chip";
const SETTINGS_ID = "suggested-reply.settings";
const SYSTEM_PROMPT = `You suggest the next message a user could send to a coding agent.
You are given the end of their conversation.
If the agent's last message asks the user a question, offers to do something, or proposes options, write the reply the user would most plausibly send to move forward.
Never invent work the agent did not offer, and never suggest anything destructive that the agent did not propose.
If nothing is left hanging, answer exactly {"none":true}.
Otherwise answer with only this JSON and nothing else:
{"label":"<at most five words, imperative>","prompt":"<the full reply in the user's voice, one or two sentences>"}`;

type Suggestion = { label: string; prompt: string };
type View = { suggestions: Suggestion[] };

function textContent(message: { content: unknown }): string {
  if (typeof message.content === "string") return message.content.trim();
  if (!Array.isArray(message.content)) return "";
  return message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n").trim();
}

function parseSuggestion(text: string): View {
  try {
    const answer = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
    if (!answer || answer.none === true || typeof answer.label !== "string" || typeof answer.prompt !== "string") return { suggestions: [] };
    const label = answer.label.replace(/\s+/g, " ").trim().slice(0, 40);
    const prompt = answer.prompt.trim().slice(0, 600);
    return { suggestions: label && prompt ? [{ label, prompt }] : [] };
  } catch {
    return { suggestions: [] };
  }
}

export default function suggestedReplyExtension(pi: PiWebExtensionAPI) {
  // Retain only the current leaf, including in-flight and empty results.
  let cache: { leaf: string | null; work: Promise<View> } | undefined;
  let controller: AbortController | undefined;
  let revision = 0;
  let settingsRevision = 0;
  let registered = false;

  function invalidate(settingsChanged = true) {
    revision += 1;
    if (settingsChanged) settingsRevision += 1;
    cache = undefined;
    controller?.abort();
    controller = undefined;
  }

  async function suggest(ctx: PiWebExtensionContext): Promise<View> {
    const readRevision = settingsRevision;
    const { values } = await ctx.ui.web.getSettings(SETTINGS_ID);
    // A settings read can finish after a change or shutdown. Never start stale work.
    if (!registered || readRevision !== settingsRevision || values.suggestReply !== true) return { suggestions: [] };
    const leaf = ctx.sessionManager.getLeafId();
    if (cache?.leaf !== leaf) invalidate(false);
    const workRevision = revision;
    const current = (view: View): View => registered && workRevision === revision ? view : { suggestions: [] };
    if (cache) return current(await cache.work);

    const messages = buildSessionContext(ctx.sessionManager.getBranch()).messages;
    const last = messages.at(-1);
    if (!last || last.role !== "assistant" || !textContent(last) || last.stopReason === "error" || last.stopReason === "aborted") return { suggestions: [] };
    const transcript = messages
      .filter((message) => message.role === "user" || message.role === "assistant")
      .map((message) => ({ role: message.role, text: textContent(message) }))
      .filter((message) => message.text)
      .slice(-6)
      .map(({ role, text }) => `${role === "user" ? "User" : "Agent"}: ${text.length > 2_000 ? `…${text.slice(-2_000)}` : text}`)
      .join("\n\n");
    const work = (async (): Promise<View> => {
      const activeController = new AbortController();
      controller = activeController;
      try {
        // pi-web chooses the model, holds the credentials and stops after 30 seconds.
        const { text } = await ctx.ui.web.helper!.complete({
          system: SYSTEM_PROMPT, prompt: transcript, maxTokens: 300, signal: activeController.signal,
        });
        return activeController.signal.aborted ? { suggestions: [] } : parseSuggestion(text);
      } catch {
        return { suggestions: [] };
      } finally {
        if (controller === activeController) controller = undefined;
      }
    })();
    cache = { leaf, work };
    return current(await work);
  }

  pi.on("session_start", async (_event, ctx) => {
    // Needs the slot for its chip and the helper model for its suggestion.
    if (!ctx.ui.web?.capabilities.slots.includes("composer-suggestion") || !ctx.ui.web.helper) return;
    invalidate();
    await ctx.ui.web.registerSettings({
      id: SETTINGS_ID,
      title: "Suggested reply",
      placement: { page: "composer" },
      // Version 2 dropped this extension's own model field: pi-web's helper model is used.
      schemaVersion: 2,
      fields: [
        { key: "suggestReply", type: "toggle", default: false, label: "Suggest a reply when a session opens" },
      ],
      migrate: (old) => ({ suggestReply: old.suggestReply === true }),
      onChange: () => {
        invalidate();
        if (registered) ctx.ui.web.update(KEY);
      },
    });
    ctx.ui.web.contribute(KEY, {
      slot: "composer-suggestion",
      kind: "rendered",
      title: "Suggested reply",
      render: () => suggest(ctx),
    });
    registered = true;
  });

  pi.on("session_shutdown", (_event, ctx) => {
    invalidate();
    if (registered) ctx.ui.web.contribute(KEY, undefined);
    registered = false;
  });
}
