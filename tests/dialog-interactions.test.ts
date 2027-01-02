import { describe, expect, it } from "vitest";
import type { ExtensionUIDialogOptions } from "@earendil-works/pi-coding-agent";
import { parseDialogResponse, toInteractionRequest, validDialogResponseEnvelope, type DialogMethod, type DialogPayload } from "../server/extensions/dialogInteractions.js";

const session = { id: "dialog", sessionId: "session", sessionFile: "session.jsonl", timeout: 123, expiresAt: "2030-01-01T00:00:00.000Z" };
function pending(method: DialogMethod, payload: DialogPayload = { title: "Question", options: ["One", "Two"] }, opts?: ExtensionUIDialogOptions) {
  return { method, payload, request: toInteractionRequest(method, payload, opts, session) };
}
const modern = (response: Record<string, unknown>) => ({ id: session.id, sessionId: session.sessionId, ...response });
const accepted = (response: Record<string, unknown>) => ({ valid: true, response });

describe("Pi dialog translation without a bridge", () => {
  it.each(["select", "confirm", "input", "editor"] as const)("retains %s identity and bridge-supplied timing", (method) => {
    const { request } = pending(method);
    expect(request).toMatchObject(session);
    expect(request.source).toBe(method === "confirm" ? "approval" : "clarify");
    const options = request.choices ?? request.questions?.[0].options;
    if (options) expect(new Set(options.map((option) => option.id)).size).toBe(options.length);
  });

  it("maps selection IDs to labels, never accepts arbitrary or another request's options", () => {
    const dialog = pending("select");
    expect(dialog.request.questions?.[0]).toMatchObject({ id: "answer", required: true });
    const option = dialog.request.questions![0].options![1];
    expect(parseDialogResponse(dialog, modern({ answers: { answer: option.id } }))).toEqual(accepted({ value: "Two" }));
    for (const answer of ["Two", "unknown", pending("select").request.questions![0].options![0].id]) {
      expect(parseDialogResponse(dialog, modern({ answers: { answer } }))).toEqual({ valid: false });
    }
  });

  it.each(["input", "editor"] as const)("translates %s text and presentation", (method) => {
    const dialog = pending(method, { title: "Text", placeholder: "Hint", prefill: "Before" });
    expect(dialog.request.questions?.[0]).toMatchObject({ required: false, multiline: method === "editor", placeholder: "Hint", initialValue: "Before" });
    expect(parseDialogResponse(dialog, modern({ answers: { answer: "After\ntext" } }))).toEqual(accepted({ value: "After\ntext" }));
    expect(parseDialogResponse(dialog, modern({ answers: { answer: 42 } }))).toEqual({ valid: false });
  });

  it("uses explicit permission choices and maps confirm denial to false", () => {
    const dialog = pending("confirm", { title: "Allow?", message: "Run command" });
    expect(dialog.request).toMatchObject({ source: "approval", kind: "permission", body: "Run command", payload: { blockedKind: "permission" } });
    expect(dialog.request.questions).toBeUndefined();
    for (const [index, choice] of dialog.request.choices!.entries()) {
      expect(parseDialogResponse(dialog, modern({ choiceID: choice.id }))).toEqual(accepted({ confirmed: index === 0 }));
    }
    for (const response of [{ choiceID: "Confirm" }, { answers: { answer: "yes" } }, { confirmed: true }, { choiceID: dialog.request.choices![0].id, confirmed: true }]) {
      expect(parseDialogResponse(dialog, modern(response))).toEqual({ valid: false });
    }
  });

  it("translates permission-select only through its offered choices", () => {
    const dialog = pending("select", { title: "Allow?", options: ["Allow once", "Deny"] }, { blockedKind: "permission" });
    expect(dialog.request).toMatchObject({ source: "approval", kind: "permission" });
    expect(dialog.request.questions).toBeUndefined();
    const choice = dialog.request.choices![1];
    expect(parseDialogResponse(dialog, modern({ choiceID: choice.id }))).toEqual(accepted({ value: "Deny" }));
    expect(parseDialogResponse(dialog, modern({ answers: { answer: choice.id } }))).toEqual({ valid: false });
  });

  it.each(["select", "confirm", "input", "editor"] as const)("supports modern and legacy %s cancellation, rejects mixed replies", (method) => {
    const dialog = pending(method);
    expect(parseDialogResponse(dialog, modern({ cancelled: true }))).toEqual(accepted({ cancelled: true }));
    expect(parseDialogResponse(dialog, { cancelled: true })).toEqual(accepted({ cancelled: true }));
    expect(parseDialogResponse(dialog, modern({ cancelled: true, value: "One" }))).toEqual({ valid: false });
    expect(parseDialogResponse(dialog, { cancelled: false })).toEqual({ valid: false });
  });

  it("preserves original Pi replies, including optional IDs and strict value validation", () => {
    for (const method of ["input", "editor", "select"] as const) {
      const dialog = pending(method);
      expect(parseDialogResponse(dialog, { value: "One" })).toEqual(accepted({ value: "One" }));
      expect(parseDialogResponse(dialog, { id: "dialog", value: "One" })).toEqual(accepted({ id: "dialog", value: "One" }));
      expect(parseDialogResponse(dialog, { value: 1 })).toEqual({ valid: false });
    }
    expect(parseDialogResponse(pending("select"), { value: "not offered" })).toEqual({ valid: false });
    for (const confirmed of [true, false]) expect(parseDialogResponse(pending("confirm"), { confirmed })).toEqual(accepted({ confirmed }));
    for (const confirmed of ["true", 1, null]) expect(parseDialogResponse(pending("confirm"), { confirmed })).toEqual({ valid: false });
  });

  it("rejects foreign identity, missing modern IDs, unknown fields and mixed protocols", () => {
    const dialog = pending("input");
    for (const response of [
      { sessionId: "session", answers: { answer: "text" } },
      modern({ id: "foreign", answers: { answer: "text" } }),
      modern({ sessionId: "foreign", answers: { answer: "text" } }),
      { id: "foreign", value: "text" },
      { value: "text", extra: true },
      modern({ value: "text" }),
      { answers: { answer: "text" } },
    ]) {
      expect(validDialogResponseEnvelope(dialog, response)).toBe(false);
      expect(parseDialogResponse(dialog, response)).toEqual({ valid: false });
    }
  });
});
