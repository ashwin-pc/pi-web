export type Suggestion = { label: string; prompt: string };
export type SuggestionMessage = { entryId?: string; role?: string; timestamp?: unknown };
export function newestEntryKey(messages: readonly SuggestionMessage[]): string {
  const last = messages.at(-1);
  return last?.entryId || `${messages.length}:${last?.role || ""}:${last?.timestamp ?? ""}`;
}
export function orderedSuggestions(sources: readonly Suggestion[][]): Suggestion[] {
  return sources.flatMap(source => source.slice(0, 2)).slice(0, 6);
}
export function composerAllowsSuggestions(text: string, chosen?: string): boolean {
  return !text.trim() || text === chosen;
}
