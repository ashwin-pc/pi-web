import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionDraftStore } from "../src/drafts/sessionDraftStore.js";
import { createPendingSubmission } from "../src/composer/pendingSubmission.js";
import type { AppState } from "../src/app/types.js";

beforeEach(() => vi.stubGlobal("window", { setTimeout, clearTimeout, addEventListener() {} }));
afterEach(() => vi.unstubAllGlobals());

function setup() {
  const values = new Map<string, string>();
  const drafts = createSessionDraftStore({ getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: (key) => { values.delete(key); } });
  const receipts: Record<string, AppState["sessionsById"][string]["creationSubmission"]> = {};
  const prompt = { sessionId: "a", text: "" };
  const clearPrompt = vi.fn(() => { prompt.text = ""; });
  let sequence = 0;
  const pending = createPendingSubmission({ drafts, receipt: (id) => receipts[id], prompt: () => prompt, clearPrompt, messageId: () => `id-${++sequence}` });
  return { drafts, receipts, prompt, clearPrompt, pending };
}

const image = { type: "file" as const, id: "image", name: "image.png", mediaType: "image/png", bytes: 1, path: "/synthetic/image.png", contentUrl: "/api/attachments/image" };

describe("first-send recovery", () => {
  it("restores uncertain sends without replay and reuses identity only for an unchanged recovered first send", () => {
    const { drafts, pending } = setup();
    const id = pending.begin("a", "original", 1);
    expect(pending.restore("a")).toMatchObject({ text: "original", pendingSubmission: { id, restored: true } });
    expect(pending.begin("a", "original", 1)).toBe(id);
    pending.recover("a", id, "original", []);
    pending.persistText("a", "edited", true);
    expect(drafts.get("a").pendingSubmission?.restored).toBe(false);
    expect(pending.begin("a", "edited", 1)).not.toBe(id);
    expect(pending.begin("b", "ordinary", undefined)).toBeTruthy();
    expect(drafts.get("b").pendingSubmission).toBeUndefined();
  });

  it("clears recovered text only when both durable and visible text still match the accepted send", () => {
    for (const changed of ["neither", "durable", "visible", "edited-back"] as const) {
      const { drafts, pending, receipts, prompt, clearPrompt } = setup();
      const id = pending.begin("a", "original", 1);
      pending.restore("a");
      prompt.text = "original";
      if (changed === "durable") drafts.update("a", { text: "new draft" }, true);
      if (changed === "visible") prompt.text = "new editor text";
      if (changed === "edited-back") pending.persistText("a", "original", true);
      receipts.a = { id, status: "accepted" };
      pending.reconcile();
      expect(drafts.get("a").pendingSubmission).toBeUndefined();
      expect(clearPrompt).toHaveBeenCalledTimes(changed === "neither" ? 1 : 0);
      if (changed !== "neither") expect(drafts.get("a").text).not.toBe("");
    }
  });

  it.each(["a", "b"])("clears only the restored first send on HTTP success while editing %s", async sessionId => {
    const { drafts, pending, prompt, clearPrompt } = setup();
    const id = pending.begin("a", "sent", 1, [image], [17]);
    const recovered = pending.restore("a");
    expect(recovered.text).toBe("sent");
    prompt.sessionId = sessionId;
    prompt.text = sessionId === "a" ? recovered.text : "other session";
    const newer = { ...image, id: "next" };
    drafts.update("a", { attachments: [...recovered.attachments, newer] }, true);
    await pending.submit("a", id, async () => new Response("{}"));
    expect(drafts.get("a")).toEqual({ text: "", attachments: [newer], quoteReplies: [] });
    expect(clearPrompt).toHaveBeenCalledTimes(sessionId === "a" ? 1 : 0);
    expect(prompt.text).toBe(sessionId === "a" ? "" : "other session");
  });

  it("does not put a first send back when switching to the session before the POST returns", async () => {
    const { drafts, pending } = setup();
    const id = pending.begin("a", "sent", 1, [image]);
    let release!: (response: Response) => void;
    const result = pending.submit("a", id, () => new Promise(resolve => { release = resolve; }));
    const revisited = pending.restore("a");
    release(new Response("{}"));
    await result;
    expect(revisited).toMatchObject({ text: "", attachments: [], pendingSubmission: { id, restored: false } });
    expect(drafts.get("a")).toEqual({ text: "", attachments: [], quoteReplies: [] });
  });

  it("keeps a newly edited draft, even when edited back to the sent text before HTTP success", async () => {
    const { drafts, pending, prompt, clearPrompt } = setup();
    const id = pending.begin("a", "sent", 1);
    prompt.text = pending.restore("a").text;
    pending.persistText("a", "edited", true);
    pending.persistText("a", "sent", true);
    await pending.submit("a", id, async () => new Response("{}"));
    expect(drafts.get("a").text).toBe("sent");
    expect(drafts.get("a").pendingSubmission).toBeUndefined();
    expect(clearPrompt).not.toHaveBeenCalled();
  });

  it("does not apply another owner's receipt or stale async completion to the current send", () => {
    const { drafts, pending, receipts, prompt, clearPrompt } = setup();
    const oldId = pending.begin("a", "old", 1);
    const newId = pending.begin("a", "new", 2);
    receipts.a = { id: oldId, status: "accepted" };
    pending.complete("a", oldId, "accepted");
    pending.reconcile();
    expect(drafts.get("a").pendingSubmission?.id).toBe(newId);
    prompt.sessionId = "b";
    prompt.text = "other owner";
    receipts.a = { id: newId, status: "accepted" };
    pending.reconcile();
    expect(clearPrompt).not.toHaveBeenCalled();
    expect(drafts.get("a").pendingSubmission?.id).toBe(newId);
    pending.complete("a", newId, "accepted");
    expect(prompt.text).toBe("other owner");
    expect(drafts.get("a").pendingSubmission).toBeUndefined();
  });

  it("preserves newly edited text and merges attachments on failure, marking only the matching empty draft recoverable", () => {
    const { drafts, pending } = setup();
    const id = pending.begin("a", "sent", 1);
    drafts.update("a", { text: "new draft", attachments: [{ ...image, id: "new" }, image] }, true);
    expect(pending.recover("a", id, "sent", [image]).map(({ id }) => id)).toEqual(["image", "new"]);
    expect(drafts.get("a")).toMatchObject({ text: "new draft", pendingSubmission: { restored: false } });
    drafts.update("a", { text: "" }, true);
    pending.recover("a", "stale", "sent", []);
    expect(drafts.get("a").pendingSubmission?.restored).toBe(false);
    drafts.update("a", { text: "" }, true);
    pending.recover("a", id, "sent", []);
    expect(drafts.get("a")).toMatchObject({ text: "sent", pendingSubmission: { restored: true } });
  });

  it("restores first-send attachments across reload even when an unrelated creation receipt is accepted", () => {
    const { drafts, pending, receipts } = setup();
    const id = pending.begin("a", "native", 1, [image], [17]);
    receipts.a = { id: "another-submission", status: "accepted" };
    expect(pending.restore("a")).toMatchObject({ text: "native", attachments: [image], pendingSubmission: { id, quoteIds: [17] } });
    expect(drafts.get("a").pendingSubmission?.id).toBe(id);
  });

  it("does not delete a newer pending send when an older acceptance arrives", () => {
    const { drafts, pending, receipts } = setup();
    const old = pending.begin("a", "old", 1);
    const newer = pending.begin("a", "new", 2);
    receipts.a = { id: old, status: "accepted" };
    expect(pending.accepted("a", old, 1)).toBe(true);
    expect(drafts.get("a").pendingSubmission?.id).toBe(newer);
  });

  it("settles native dispatch only on success or explicit not-submitted, never on ambiguous responses", async () => {
    for (const body of ['{"submitted":false}', '{"error":"uncertain"}', 'gateway failure']) {
      const { drafts, pending } = setup();
      const id = pending.begin("a", "native", 1);
      await expect(pending.submit("a", id, async () => new Response(body, { status: 409 }))).rejects.toThrow(body);
      expect(drafts.get("a").pendingSubmission?.id).toBe(body.includes('"submitted":false') ? undefined : id);
    }
    const { drafts, pending } = setup();
    const id = pending.begin("a", "native", 1);
    await expect(pending.submit("a", id, async () => { throw new Error("offline"); })).rejects.toThrow("offline");
    expect(drafts.get("a").pendingSubmission?.id).toBe(id);
    expect(pending.restore("a").text).toBe("native");
    await pending.submit("a", id, async () => new Response("{}"));
    expect(drafts.get("a").pendingSubmission).toBeUndefined();
  });

  it("distinguishes a confirmed acceptance from uncertain or definitively rejected admission", () => {
    const { drafts, pending, receipts } = setup();
    const id = pending.begin("a", "sent", 1);
    receipts.a = { id, status: "pending" };
    expect(pending.accepted("a", id, 1)).toBe(false);
    receipts.a = { id, status: "accepted" };
    expect(pending.accepted("a", "other", 1)).toBe(false);
    expect(pending.accepted("a", id, undefined)).toBe(false);
    expect(pending.accepted("a", id, 1)).toBe(true);
    expect(drafts.get("a").pendingSubmission).toBeUndefined();
    const rejected = pending.begin("a", "rejected", 2);
    pending.complete("a", rejected, "rejected");
    pending.recover("a", rejected, "rejected", []);
    expect(drafts.get("a")).toMatchObject({ text: "rejected" });
    expect(drafts.get("a").pendingSubmission).toBeUndefined();
  });
});
