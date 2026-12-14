import { assistantErrorPresentation, normalizeAssistantError } from "./transcriptContent.js";
import type { RuntimePresentation } from "./publicPresentation.js";
export type AssistantFailureInfo = { text: string; body?: string; raw?: string; attempt?: number; maxAttempts?: number; attempts?: number; delayMs?: number };
export const retryAttemptText = (attempt?: number, maxAttempts?: number) => !attempt ? "" : maxAttempts ? `attempt ${attempt}/${maxAttempts}` : `attempt ${attempt}`;
export function formatRetryDelay(delayMs?: number) {
  if (!delayMs || delayMs <= 0) return "";
  const seconds = Math.max(1, Math.round(delayMs / 1000));
  return seconds < 60 ? `${seconds}s` : seconds % 60 ? `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s` : `${Math.floor(seconds / 60)}m`;
}
export function retryPresentation(info: AssistantFailureInfo, phase: "start" | "recovered" | "failed", source?: unknown): RuntimePresentation {
  const attempt = retryAttemptText(info.attempt, info.maxAttempts); const delay = formatRetryDelay(info.delayMs);
  const target = source === "branchSummary" ? "branch summary" : source === "compaction" ? "compaction summary" : source === "summarization" ? "summary" : "assistant request";
  if (phase === "recovered") return { title: "retry recovered", subtitle: attempt ? `resumed after ${attempt}` : "assistant request resumed", technicalDetails: info.text ? `Earlier error: ${info.text}` : "", status: "success" };
  if (phase === "failed") return { title: "retry failed", subtitle: `${info.text}${attempt ? ` · ${attempt}` : ""}`, technicalDetails: info.body, status: "error" };
  const retry = `retrying${attempt ? ` (${attempt})` : ""}${delay ? ` in ${delay}` : ""}…`;
  return { title: `retrying ${target}`, subtitle: `${info.text} · ${retry}`, technicalDetails: `pi is retrying ${target} automatically.${attempt ? `\n${attempt}` : ""}${delay ? `\nBackoff: ${delay}` : ""}`, status: "running" };
}
/** Trusted UI details. Public previews must use the explicit publicFailure boundary. */
export function terminalFailureDetails(info: AssistantFailureInfo): { technicalDetails: string; explanation?: string } {
  const failedAfter = info.attempts || info.maxAttempts || info.attempt;
  const explanation = [
    failedAfter ? "The model request failed after pi exhausted automatic retries." : "The model request failed.",
    "Retry the failed model request from the last good context without adding a new user message, or switch models if this provider remains rate-limited or overloaded.",
  ].join("\n");
  const diagnostic = !failedAfter ? (info.body ?? "").trim() : "";
  return diagnostic && diagnostic !== info.text.trim() && diagnostic !== explanation
    ? { technicalDetails: diagnostic, explanation } : { technicalDetails: explanation };
}
/** One classification/copy source for trusted cards and explicitly redacted public previews. */
export function terminalFailurePresentation(info: AssistantFailureInfo): {
  title: string; subtitle: string; technicalDetails: string; explanation?: string; expand: boolean;
} {
  const failedAfter = info.attempts || info.maxAttempts || info.attempt;
  const providerDiagnostic = !failedAfter && assistantErrorPresentation(info.raw).kind === "provider-diagnostic";
  const details = providerDiagnostic ? { technicalDetails: info.body ?? "" } : terminalFailureDetails(info);
  return {
    title: providerDiagnostic ? "assistant error" : "response failed",
    subtitle: failedAfter ? `${info.text} · failed after ${failedAfter} attempts` : info.text,
    ...details,
    expand: !providerDiagnostic,
  };
}
export function incompleteResponsePresentation(info: { text: string; body: string }): RuntimePresentation {
  return { title: "response incomplete", subtitle: info.text, technicalDetails: [info.body, "Continue from the current context without adding a new user message, or switch models if this provider remains unreliable."].filter(Boolean).join("\n"), status: "error" };
}
/** Event text classification only; retry execution and state ownership remain with existing owners. */
export function retryFailureInfo(event: Record<string, unknown>, previous?: AssistantFailureInfo): AssistantFailureInfo {
  const number = (value: unknown) => Number.isFinite(Number(value)) && value !== undefined ? Number(value) : undefined;
  const raw = String(event.errorMessage || event.finalError || previous?.raw || "").trim();
  return { raw, text: normalizeAssistantError(raw) || previous?.text || "Transient model error", attempt: number(event.attempt) ?? previous?.attempt, maxAttempts: number(event.maxAttempts) ?? number(event.maxRetries) ?? previous?.maxAttempts, delayMs: number(event.delayMs) };
}
