/**
 * The card for a tool that runs a script (Pi's codemode): the script as code,
 * the calls it made to other tools, and what it printed. The calls list also
 * serves any other tool whose result records calls to other tools.
 */
import hljs from "highlight.js/lib/common";
import {
  callSummary, callsSummary, formatCallCost, formatCallDuration, scriptForDisplay, scriptOutput,
  type NestedCall, type ScriptOutputPart,
} from "./scriptFormat.js";

export const scriptToolName = "codemode";

const scriptPreviewLines = 12;
const outputPreviewLines = 14;
const highlightLimit = 60_000;
const displayLimit = 20_000;

/**
 * What the reader opened or closed. A finished run reloads the transcript and
 * rebuilds its cards, so this is remembered here, not on the card: by call id
 * for a row, by text for a code block. It lasts until the page is reloaded.
 */
const rememberLimit = 400;
const rowChoices = new Map<string, boolean>();
const openedBlocks = new Set<string>();

function remember<K>(store: { size: number; delete(key: K): unknown; keys(): IterableIterator<K> }, add: () => void) {
  add();
  while (store.size > rememberLimit) store.delete(store.keys().next().value as K);
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setCode(code: HTMLElement, text: string, language?: string) {
  code.className = "hljs";
  if (language && text.length <= highlightLimit && hljs.getLanguage(language)) {
    code.innerHTML = hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } else code.textContent = text;
}

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch { /* fall back below */ }
  }
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "true");
  textarea.style.cssText = "position:fixed;left:-9999px;top:0";
  document.body.append(textarea);
  try {
    textarea.select();
    if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
  } finally { textarea.remove(); }
}

function sectionHead(title: string) {
  const head = element("div", "scriptCardHead");
  const label = element("span", "scriptCardTitle", title);
  const actions = element("span", "scriptCardActions");
  head.append(label, actions);
  return { head, label, actions };
}

/** A code block that shows its first lines and opens fully on request. */
function codeBlock(text: string, language: string | undefined, previewLines: number, lineNumbers: boolean) {
  const shown = text.length > displayLimit ? `${text.slice(0, displayLimit)}\n…` : text;
  const lines = shown.split("\n").length;
  const wrap = element("div", "scriptCardCode");
  const pre = element("pre", "scriptCardPre");
  const code = document.createElement("code");
  setCode(code, shown, language);
  if (lineNumbers && lines > 1) {
    pre.classList.add("scriptCardPre--numbered");
    const gutter = element("span", "scriptCardGutter", Array.from({ length: lines }, (_, index) => index + 1).join("\n"));
    gutter.setAttribute("aria-hidden", "true");
    pre.append(gutter);
  }
  pre.append(code);
  wrap.append(pre);
  if (lines > previewLines + 2) {
    pre.style.setProperty("--script-preview-lines", String(previewLines));
    const more = element("button", "scriptCardMore");
    more.type = "button";
    const set = (collapsed: boolean) => {
      wrap.classList.toggle("scriptCardCode--collapsed", collapsed);
      more.textContent = collapsed ? `Show all ${lines} lines` : "Show fewer lines";
      more.setAttribute("aria-expanded", String(!collapsed));
    };
    const choose = (collapsed: boolean) => {
      if (collapsed) openedBlocks.delete(text); else remember(openedBlocks, () => openedBlocks.add(text));
      set(collapsed);
    };
    set(!openedBlocks.has(text));
    more.addEventListener("click", (event) => {
      event.stopPropagation();
      choose(!wrap.classList.contains("scriptCardCode--collapsed"));
    });
    // The faded preview opens on a tap or click, like other long tool output; selecting text does not.
    pre.addEventListener("click", () => {
      if (wrap.classList.contains("scriptCardCode--collapsed") && !window.getSelection()?.toString()) choose(false);
    });
    wrap.append(more);
  }
  return wrap;
}

function section(card: HTMLDivElement, name: string) {
  let node = card.querySelector<HTMLElement>(`:scope > .scriptCardSection[data-section="${name}"]`);
  if (!node) {
    node = element("div", "scriptCardSection");
    node.dataset.section = name;
    // Keep the reading order fixed however the updates arrive: script, calls, output.
    const order = ["script", "calls", "output"];
    const later = order.slice(order.indexOf(name) + 1)
      .map((other) => card.querySelector<HTMLElement>(`:scope > .scriptCardSection[data-section="${other}"]`))
      .find(Boolean);
    if (later) card.insertBefore(node, later); else card.append(node);
  }
  return node;
}

/** The script, as code. Copying always gives the script exactly as the model wrote it. */
export function renderScript(card: HTMLDivElement, code: string) {
  const display = scriptForDisplay(code);
  if (!display.text) return;
  const node = section(card, "script");
  node.replaceChildren();
  const { head, actions } = sectionHead(`Script · ${display.lines} ${display.lines === 1 ? "line" : "lines"}`);
  if (display.reformatted) {
    const note = element("span", "scriptCardNote", "line breaks added");
    note.title = "The model wrote this script on one line. Copy gives it exactly as written.";
    head.insertBefore(note, actions);
  }
  const copy = element("button", "scriptCardCopy", "Copy");
  copy.type = "button";
  copy.setAttribute("aria-label", "Copy script");
  copy.addEventListener("click", (event) => {
    event.stopPropagation();
    void copyText(code).then(() => "Copied", () => "Copy failed").then((label) => {
      copy.textContent = label;
      window.setTimeout(() => { if (copy.isConnected) copy.textContent = "Copy"; }, 1400);
    });
  });
  actions.append(copy);
  // Line numbers would not match the script's own (error messages name those) once breaks are added.
  node.append(head, codeBlock(display.text, "javascript", scriptPreviewLines, !display.reformatted));
}

const statusLabels: Record<NestedCall["status"], string> = { running: "running", ok: "done", error: "failed", cancelled: "cancelled" };
function callRow(call: NestedCall) {
  const row = element("details", `scriptCall scriptCall--${call.status}`);
  row.dataset.callId = call.id;
  // A failed call opens by itself, because its error is the thing to read, unless the reader closed it.
  row.open = rowChoices.get(call.id) ?? call.status === "error";
  const summary = element("summary", "scriptCallSummary");
  // A click, tap, Enter or Space on the summary is the reader's choice; the row has not toggled yet.
  summary.addEventListener("click", () => remember(rowChoices, () => rowChoices.set(call.id, !row.open)));
  const icon = element("span", "scriptCallIcon");
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", statusLabels[call.status]);
  const name = element("span", "scriptCallName", call.name);
  const args = element("span", "scriptCallArgs", callSummary(call.args));
  const time = element("span", "scriptCallTime");
  // Pi reports a call's duration when it ends; the card's own clock covers the wait until then.
  time.textContent = call.status === "running"
    ? "running"
    : [formatCallDuration(call.durationMs), call.cost ? formatCallCost(call.cost) : ""].filter(Boolean).join(" · ");
  const caret = element("span", "scriptCallCaret");
  caret.setAttribute("aria-hidden", "true");
  summary.append(icon, name, args, time, caret);
  summary.title = "Show this call's arguments";
  const body = element("div", "scriptCallBody");
  if (call.error) body.append(element("pre", "scriptCallError", call.error));
  const full = typeof call.args === "string" ? call.args : JSON.stringify(call.args, null, 2) ?? "";
  if (full && full !== "{}") {
    const pre = element("pre", "scriptCallFull");
    const code = document.createElement("code");
    setCode(code, full, typeof call.args === "string" ? undefined : "json");
    pre.append(code);
    body.append(pre);
  }
  if (!body.childElementCount) body.append(element("div", "scriptCallEmpty", "No arguments."));
  row.append(summary, body);
  return row;
}

/**
 * The calls a tool made to other tools, in order. Safe to call for every live
 * update: a row keeps the state the reader gave it.
 */
export function renderCalls(card: HTMLDivElement, calls: readonly NestedCall[], running: boolean) {
  if (calls.length === 0 && !card.querySelector(':scope > .scriptCardSection[data-section="calls"]')) return;
  const node = section(card, "calls");
  const done = calls.filter((call) => call.status !== "running").length;
  const { head } = sectionHead(running ? `Calls · ${done} of ${calls.length} done` : `Calls · ${calls.length}`);
  const list = element("div", "scriptCalls");
  list.setAttribute("role", "list");
  for (const call of calls) {
    const row = callRow(call);
    row.setAttribute("role", "listitem");
    list.append(row);
  }
  const priced = calls.filter((call) => call.cost);
  node.replaceChildren(head, list);
  if (priced.length > 1) node.append(element("div", "scriptCardFoot", `Model calls: ${formatCallCost(priced.reduce((sum, call) => sum + (call.cost ?? 0), 0))}`));
}

function outputBlock(part: ScriptOutputPart, index: number, total: number) {
  const wrap = element("div", "scriptCardOutputPart");
  if (total > 1) wrap.append(element("div", "scriptCardPartLabel", `${index + 1} of ${total}`));
  wrap.append(codeBlock(part.text, part.language, outputPreviewLines, false));
  return wrap;
}

/** What the script printed, one block per printed value. Returns the seconds it ran, when known. */
export function renderOutput(card: HTMLDivElement, result: unknown): number | undefined {
  const output = scriptOutput(result);
  if (output.parts.length > 0 || output.fullOutputPath) {
    const node = section(card, "output");
    const { head } = sectionHead("Output");
    node.replaceChildren(head, ...output.parts.map((part, index) => outputBlock(part, index, output.parts.length)));
    if (output.fullOutputPath) node.append(element("div", "scriptCardFoot", `Output shortened. Full output: ${output.fullOutputPath}`));
  }
  return output.wallTimeSeconds;
}

/** The title line: how many calls, and how long the script ran once it has finished. */
export function scriptSubtitle(calls: readonly NestedCall[], running: boolean, wallTimeSeconds?: number) {
  const time = !running && wallTimeSeconds !== undefined ? formatCallDuration(wallTimeSeconds * 1000) : "";
  return [callsSummary(calls, running), time].filter(Boolean).join(" · ");
}
