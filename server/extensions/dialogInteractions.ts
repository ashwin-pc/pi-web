import { randomUUID } from "node:crypto";
import type { ExtensionUIDialogOptions } from "@earendil-works/pi-coding-agent";
import type { InteractionRequestDto, InteractionResponseDto } from "../session/views.js";
import { validQuestionResponse } from "../session/native/questions.js";

export type DialogMethod = "select" | "confirm" | "input" | "editor";
export interface DialogPayload {
  title: string;
  message?: string;
  options?: string[];
  placeholder?: string;
  prefill?: string;
}
export interface PendingDialog {
  request: InteractionRequestDto;
  method: DialogMethod;
  payload: DialogPayload;
}
export function toInteractionRequest(
  method: DialogMethod, payload: DialogPayload, opts: ExtensionUIDialogOptions | undefined,
  session: { id: string; sessionId: string; sessionFile: string; timeout: number; expiresAt: string },
): InteractionRequestDto {
  const approval = method === "confirm" || (method === "select" && opts?.blockedKind === "permission");
  return {
    id: session.id, sessionId: session.sessionId, sessionFile: session.sessionFile,
    timeout: session.timeout, expiresAt: session.expiresAt,
    source: approval ? "approval" : "clarify",
    kind: approval ? "permission" : "question",
    title: String(payload.title ?? ""),
    ...(approval ? {
      body: String(payload.message ?? ""), payload: { blockedKind: "permission" },
      choices: (method === "select" ? payload.options as string[] : ["Confirm", "Cancel"]).map((label) => ({ id: randomUUID(), label })),
    } : {
      payload: {},
      questions: [{ id: "answer", label: String(payload.title ?? ""), required: method === "select",
        ...(method === "select" ? { options: (payload.options as string[]).map((label) => ({ id: randomUUID(), label })) } : {
          multiline: method === "editor", placeholder: typeof payload.placeholder === "string" ? payload.placeholder : undefined,
          initialValue: typeof payload.prefill === "string" ? payload.prefill : undefined,
        }),
      }],
    }),
  };
}

/** Validate identity and shape before the bridge applies its expiry lifecycle. */
export function validDialogResponseEnvelope(pending: PendingDialog, response: Record<string, unknown>): boolean {
  const id = pending.request.id;
  const modern = response.sessionId !== undefined;
  const keys = response.cancelled === true ? ["id", "cancelled"] : modern
    ? pending.request.source === "approval" ? ["id", "choiceID"] : ["id", "answers", "textAnswers"]
    : pending.method === "confirm" ? ["id", "confirmed"] : ["id", "value"];
  if (modern) keys.push("sessionId");
  if (Object.keys(response).some((key) => !keys.includes(key))) return false;
  if ((modern || response.id !== undefined) && response.id !== id) return false;
  if (response.sessionId !== undefined && response.sessionId !== pending.request.sessionId) return false;
  return true;
}

export type ParsedDialogResponse = { valid: false } | { valid: true; response: Record<string, unknown> };
const accepted = (response: Record<string, unknown>): ParsedDialogResponse => ({ valid: true, response });

export function parseDialogResponse(pending: PendingDialog, response: Record<string, unknown>): ParsedDialogResponse {
  if (!validDialogResponseEnvelope(pending, response)) return { valid: false };
  if (response.sessionId !== undefined) {
    if (response.cancelled === true) return accepted({ cancelled: true });
    else if (pending.request.source === "approval") {
      const index = pending.request.choices?.findIndex((choice) => choice.id === response.choiceID) ?? -1;
      if (index < 0) return { valid: false };
      return accepted(pending.method === "confirm" ? { confirmed: index === 0 } : { value: pending.request.choices![index].label });
    } else {
      if (!validQuestionResponse(pending.request, response as InteractionResponseDto)) return { valid: false };
      const answer = (response.answers as Record<string, string>).answer;
      const question = pending.request.questions![0];
      const value = question.options ? question.options.find((option) => option.id === answer)?.label : answer;
      return accepted({ value });
    }
  } else {
    // Older SDK/browser clients use the original Pi extension response shape.
    if (response.cancelled !== true) {
      if (pending.method === "confirm") { if (typeof response.confirmed !== "boolean") return { valid: false }; }
      else if (typeof response.value !== "string" || (pending.method === "select" && !(pending.payload.options as string[]).includes(response.value))) return { valid: false };
    }
    return accepted(response);
  }
}
