export type Suggestion = { label: string; prompt: string };
export type SuggestionMessage = { entryId?: string; role?: string; timestamp?: unknown };
export const catchUpPrompt = "Catch me up on this session: what we set out to do, what is done, and what is still open or waiting on me. Keep it short.";
export function messageTimestamp(value: unknown): number | undefined {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? (/^[+-]?\d+(\.\d+)?$/.test(value.trim()) ? Number(value) : Date.parse(value)) : NaN;
  return Number.isFinite(number) ? number : undefined;
}
export function newestEntryKey(messages: readonly SuggestionMessage[]): string {
  const last = messages.at(-1);
  return last?.entryId || `${messages.length}:${last?.role || ""}:${last?.timestamp ?? ""}`;
}
export function catchUpSuggestion(messages: readonly SuggestionMessage[], hours: number, now = Date.now()): Suggestion[] {
  const timestamp = messageTimestamp(messages.at(-1)?.timestamp);
  return hours > 0 && timestamp !== undefined && now - timestamp >= hours * 3_600_000 ? [{ label: "Catch me up", prompt: catchUpPrompt }] : [];
}
export function orderedSuggestions(builtin: Suggestion[], sources: readonly Suggestion[][]): Suggestion[] {
  return [...builtin, ...sources.flatMap(source => source.slice(0, 2))].slice(0, 6);
}
export function composerAllowsSuggestions(text: string, chosen?: string): boolean {
  return !text.trim() || text === chosen;
}
