/** Opt-in example: offer one editable reply, without sending it. */
import { buildSessionContext } from "@earendil-works/pi-coding-agent";
import type { PiWebExtensionAPI, PiWebExtensionContext } from "@ashwin-pc/pi-web/extensions";

const KEY = "suggested-reply.chip";
const SETTINGS_ID = "suggested-reply.settings";
/**
 * One model for every helper feature. Settings are stored by id, and extensions
 * that register the same id with the same schema share one card and one value,
 * so this object must stay identical in every extension that uses it. The value
 * is read when it is needed; no extension relies on a change notification.
 */
const HELPER_MODEL = {
  id: "helper.model",
  title: "Helper model",
  schemaVersion: 1,
  fields: [{
    key: "model", type: "select" as const, optionsSource: "models" as const, default: "",
    label: "Model for helper features",
    description: "Used by Suggested reply and Explain. Leave empty to use each session's own model.",
  }],
};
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
  // Retain only the current leaf and helper model, including in-flight and empty results.
  let cache: { leaf: string | null; model: string; work: Promise<View> } | undefined;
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
    const helper = (await ctx.ui.web.getSettings(HELPER_MODEL.id)).values.model;
    if (!registered || readRevision !== settingsRevision) return { suggestions: [] };
    const selected = typeof helper === "string" ? helper : "";
    const leaf = ctx.sessionManager.getLeafId();
    if (cache?.leaf !== leaf || cache.model !== selected) invalidate(false);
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
    const separator = selected.indexOf(":");
    const model = (separator > 0 ? ctx.modelRegistry.find(selected.slice(0, separator), selected.slice(separator + 1)) : undefined) ?? ctx.model;
    if (!model) return { suggestions: [] };

    const work = (async (): Promise<View> => {
      const activeController = new AbortController();
      controller = activeController;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        // Race as well as abort so even a non-cooperating provider cannot hold up a pull.
        const expired = new Promise<View>((resolve) => {
          activeController.signal.addEventListener("abort", () => resolve({ suggestions: [] }), { once: true });
          timeout = setTimeout(() => activeController.abort(), 30_000);
        });
        const response = async (): Promise<View> => {
          const result = await ctx.modelRegistry.streamSimple(model, {
            systemPrompt: SYSTEM_PROMPT,
            messages: [{ role: "user", content: transcript, timestamp: Date.now() }],
          }, { maxTokens: 300, signal: activeController.signal }).result();
          if (activeController.signal.aborted || result.stopReason === "error" || result.stopReason === "aborted") return { suggestions: [] };
          return parseSuggestion(textContent(result));
        };
        return await Promise.race([response(), expired]);
      } catch {
        return { suggestions: [] };
      } finally {
        clearTimeout(timeout);
        if (controller === activeController) controller = undefined;
      }
    })();
    cache = { leaf, model: selected, work };
    return current(await work);
  }

  pi.on("session_start", async (_event, ctx) => {
    if (!ctx.ui.web?.capabilities.slots.includes("composer-suggestion")) return;
    invalidate();
    await ctx.ui.web.registerSettings({
      id: SETTINGS_ID,
      title: "Suggested reply",
      placement: { page: "composer" },
      // Version 2 moved the model to the shared Helper model setting.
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
    await ctx.ui.web.registerSettings(HELPER_MODEL);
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
