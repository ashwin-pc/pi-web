/** Pure default minimal-mode policy. Explicit user disclosure choices remain in the UI controller. */
export type MinimalActivityItem = { kind: "tool" | "thinking" | "boundary"; running?: boolean; error?: boolean; defaultActive?: boolean };
export type MinimalActivityGroup = { start: number; end: number; active: boolean; label: string };
export function minimalActivityLabel(items: readonly MinimalActivityItem[]) {
  const thinking = items.filter(item => item.kind === "thinking").length;
  const tools = items.length - thinking;
  return [tools ? `${tools} tool${tools === 1 ? "" : "s"}` : "", thinking ? `${thinking} thinking` : ""].filter(Boolean).join(" · ");
}
export function planMinimalActivity(items: readonly MinimalActivityItem[], streaming: boolean): MinimalActivityGroup[] {
  const groups: MinimalActivityGroup[] = [];
  for (let start = 0; start < items.length;) {
    if (items[start].kind === "boundary" || items[start].error) { start++; continue; }
    let end = start + 1;
    while (end < items.length && items[end].kind !== "boundary" && !items[end].error) end++;
    const run = items.slice(start, end);
    // A bounded projection carries the decision made before retention removed
    // boundary/context parts. Full transcripts use their complete ordered DOM.
    const projected = run.filter(item => item.defaultActive !== undefined);
    const active = projected.length ? projected.some(item => item.defaultActive) : run.some(item => item.running) || (streaming && end === items.length);
    groups.push({ start, end, active, label: minimalActivityLabel(run) });
    start = end;
  }
  return groups;
}
