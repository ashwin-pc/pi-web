/**
 * Display logic for a tool that runs a script and calls other tools from it
 * (Pi's codemode). Everything here is pure: it turns what Pi reports into what
 * the card shows, and never changes the script or its output.
 */

export type NestedCallStatus = "running" | "ok" | "error" | "cancelled";

export type NestedCall = {
  id: string;
  name: string;
  status: NestedCallStatus;
  /** The call's arguments: parsed when Pi reported complete JSON, otherwise the text as reported. */
  args: unknown;
  durationMs?: number;
  error?: string;
  /** Cost in USD of a model call the script made. */
  cost?: number;
};

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : undefined;
}

const statuses = new Set<string>(["running", "ok", "error", "cancelled"]);

function parseArgs(value: unknown): unknown {
  if (typeof value !== "string") return value;
  // Pi shortens long argument text for display; shortened JSON no longer parses and is shown as text.
  try { return JSON.parse(value); } catch { return value; }
}

function toCall(value: unknown, index: number): NestedCall | undefined {
  const call = record(value);
  if (!call || typeof call.name !== "string") return undefined;
  const status = typeof call.status === "string" && statuses.has(call.status) ? call.status as NestedCallStatus : "ok";
  return {
    id: typeof call.id === "string" ? call.id : String(index),
    name: call.name,
    status,
    args: parseArgs(call.args ?? call.arguments),
    ...(typeof call.durationMs === "number" && Number.isFinite(call.durationMs) ? { durationMs: call.durationMs } : {}),
    ...(typeof call.error === "string" && call.error ? { error: call.error } : {}),
    ...(typeof call.cost === "number" && call.cost > 0 ? { cost: call.cost } : {}),
  };
}

/**
 * The calls a tool made to other tools, from a live update, a finished result or
 * a saved transcript message. `undefined` when the result carries no such list,
 * which is different from an empty list (a script that called nothing).
 */
export function nestedCallsOf(result: unknown): NestedCall[] | undefined {
  const value = record(result);
  if (!value) return undefined;
  const raw = record(value.raw);
  const lists = [
    record(value.details)?.calls,
    record(raw?.details)?.calls,
    record(value.nestedCalls)?.calls,
    record(raw?.nestedCalls)?.calls,
  ];
  const list = lists.find(Array.isArray) as unknown[] | undefined;
  if (!list) return undefined;
  return list.flatMap((item, index) => toCall(item, index) ?? []);
}

const primaryArgs = ["path", "command", "pattern", "query", "url", "text", "name"];

function oneLine(value: unknown): string {
  return (typeof value === "string" ? value : JSON.stringify(value) ?? "").replace(/\s+/g, " ").trim();
}

/** One short line that says what a call was about. */
export function callSummary(args: unknown): string {
  const value = record(args);
  if (!value) return oneLine(args === undefined || args === null ? "" : args);
  const keys = Object.keys(value);
  if (keys.length === 0) return "";
  const primary = primaryArgs.find((key) => typeof value[key] === "string");
  // A command or a path reads better without its label; anything else keeps it.
  if (primary && (keys.length === 1 || primary === "path" || primary === "command")) {
    const rest = keys.length - 1;
    return `${oneLine(value[primary])}${rest > 0 ? ` (+${rest} more)` : ""}`;
  }
  return keys.map((key) => `${key}: ${oneLine(value[key])}`).join(", ");
}

export function formatCallDuration(ms: number | undefined): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  const minutes = Math.floor(ms / 60_000);
  return `${minutes}m ${String(Math.round((ms % 60_000) / 1000)).padStart(2, "0")}s`;
}

/** Cents for larger amounts, two significant digits for fractions of a cent. */
export function formatCallCost(cost: number): string {
  return `$${cost >= 0.01 ? cost.toFixed(2) : cost.toPrecision(2)}`;
}

/** What the card's title line says about the script's calls. */
export function callsSummary(calls: readonly NestedCall[], running: boolean): string {
  if (calls.length === 0) return running ? "starting" : "no tool calls";
  const failed = calls.filter((call) => call.status === "error").length;
  const active = calls.filter((call) => call.status === "running").length;
  const total = `${calls.length} ${calls.length === 1 ? "call" : "calls"}`;
  if (running) return active > 0 ? `${total}, ${active} running` : `${total} so far`;
  return failed > 0 ? `${total}, ${failed} failed` : total;
}

export type ScriptDisplay = {
  /** The text to show. Equal to the script unless `reformatted`. */
  text: string;
  /** True when line breaks were added for reading; copying must still give the original. */
  reformatted: boolean;
  lines: number;
};

const identifierEnd = /[\w$)\]]/;
/** Words after which a `/` starts a regular expression, not a division. */
const operatorWords = new Set(["return", "typeof", "instanceof", "in", "of", "case", "do", "else", "void", "delete", "throw", "new", "await", "yield"]);

/**
 * Where a one-line script can be broken after a statement: the positions just
 * after each `;` that sits outside strings, comments and brackets. `undefined`
 * when the script cannot be read safely, for example because a `/` might start
 * a regular expression.
 */
function statementBreaks(code: string): number[] | undefined {
  const breaks: number[] = [];
  const stack: string[] = [];
  let quote = "";
  let lastSignificant = "";
  for (let i = 0; i < code.length; i++) {
    const char = code[i]!;
    if (quote) {
      if (char === "\\") { i++; continue; }
      if (quote === "`" && char === "$" && code[i + 1] === "{") { stack.push("`"); quote = ""; i++; continue; }
      if (char === quote) quote = "";
      continue;
    }
    if (char === "'" || char === '"' || char === "`") { quote = char; lastSignificant = char; continue; }
    if (char === "/") {
      const next = code[i + 1];
      if (next === "/") return undefined; // a line comment swallows the rest of a one-line script
      if (next === "*") {
        const end = code.indexOf("*/", i + 2);
        if (end === -1) return undefined;
        i = end + 1;
        continue;
      }
      // Division follows a value; anything else may be a regular expression, which is not parsed here.
      if (!identifierEnd.test(lastSignificant)) return undefined;
      const word = /[A-Za-z_$]+$/.exec(code.slice(0, i).trimEnd())?.[0];
      if (word && operatorWords.has(word)) return undefined;
    }
    if (char === "(" || char === "[" || char === "{") stack.push(char);
    else if (char === ")" || char === "]" || char === "}") {
      const open = stack.pop();
      if (open === undefined) return undefined;
      // The closing brace of a `${…}` hole returns to its template string.
      if (char === "}" && open === "`") { quote = "`"; continue; }
      if ((char === ")" && open !== "(") || (char === "]" && open !== "[") || (char === "}" && open !== "{")) return undefined;
      // A block that ends a statement (`for (…) { … }`, `try { … } catch { … }`) is followed by a new statement.
      if (char === "}" && stack.length === 0) {
        const next = /^\s*([A-Za-z_$][\w$]*)/.exec(code.slice(i + 1))?.[1];
        if (next && !blockContinuations.has(next)) breaks.push(i + 1);
      }
    } else if (char === ";" && stack.length === 0) breaks.push(i + 1);
    if (!/\s/.test(char)) lastSignificant = char;
  }
  return quote || stack.length > 0 ? undefined : breaks;
}

/** Words that continue the statement a closing brace belongs to. */
const blockContinuations = new Set(["catch", "finally", "else", "while", "instanceof", "in", "of", "as"]);
const reformatMinLength = 80;
/** A longer one-line script is shown as written: reading it statement by statement would cost more than it gives. */
const reformatMaxLength = 20_000;

/**
 * Models often write a whole script on one line. Break such a script after each
 * top-level statement so it can be read. Only whitespace between statements
 * changes; a script that cannot be read safely is shown as written.
 */
export function scriptForDisplay(code: string): ScriptDisplay {
  const original = code.replace(/\r/g, "").replace(/\s+$/, "");
  const asWritten = { text: original, reformatted: false, lines: original ? original.split("\n").length : 0 };
  if (original.includes("\n") || original.length < reformatMinLength || original.length > reformatMaxLength) return asWritten;
  const breaks = statementBreaks(original);
  if (!breaks || breaks.length === 0) return asWritten;
  const statements: string[] = [];
  let start = 0;
  for (const end of breaks) {
    const statement = original.slice(start, end).trim();
    if (statement) statements.push(statement);
    start = end;
  }
  const tail = original.slice(start).trim();
  if (tail) statements.push(tail);
  if (statements.length < 2) return asWritten;
  return { text: statements.join("\n"), reformatted: true, lines: statements.length };
}

export type ScriptOutputPart = { text: string; language?: "json" };

export type ScriptOutput = {
  parts: ScriptOutputPart[];
  /** Seconds the script ran, when Pi's result header states it. */
  wallTimeSeconds?: number;
  /** Where Pi saved the complete output, when it shortened what the model receives. */
  fullOutputPath?: string;
};

const resultHeader = /^Script (?:completed|failed)\nWall time ([\d.]+) seconds\nOutput:\n?/;
const partMarker = /^==> text \d+\/\d+ <==\n/;
const partSplit = /^==> text \d+\/\d+ <==$/m;
const prettyPrintLimit = 200_000;

function outputPart(text: string): ScriptOutputPart | undefined {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const looksLikeJson = (trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"));
  if (looksLikeJson && trimmed.length <= prettyPrintLimit) {
    try { return { text: JSON.stringify(JSON.parse(trimmed), null, 2), language: "json" }; } catch { /* shown as written */ }
  }
  return { text: text.replace(/^\n+|\s+$/g, "") };
}

/** The text parts of a tool result, live or from a transcript message. */
function resultTexts(result: unknown): string[] {
  const value = record(result);
  const content = [value?.content, record(value?.raw)?.content].find(Array.isArray) as unknown[] | undefined;
  if (content) return content.flatMap((item) => { const part = record(item); return part?.type === "text" && typeof part.text === "string" ? [part.text] : []; });
  return typeof value?.text === "string" ? [value.text] : typeof result === "string" ? [result] : [];
}

/** Seconds the script ran, read from Pi's result header without formatting the output. */
export function scriptWallTimeSeconds(result: unknown): number | undefined {
  const seconds = Number(resultHeader.exec(resultTexts(result)[0] ?? "")?.[1]);
  return Number.isFinite(seconds) ? seconds : undefined;
}

/**
 * What a script printed, without Pi's "Script completed / Wall time / Output:"
 * preamble, one part per printed value. A value that is JSON is indented.
 */
export function scriptOutput(result: unknown): ScriptOutput {
  const value = record(result);
  const raw = record(value?.raw);
  const texts = resultTexts(result);
  const wallTimeSeconds = scriptWallTimeSeconds(result);
  const bodies: string[] = [];
  texts.forEach((text, index) => {
    const body = index === 0 ? text.replace(resultHeader, "") : text;
    // A transcript message carries the printed values joined into one text; a live result keeps them apart.
    for (const piece of body.split(partSplit)) bodies.push(piece.replace(partMarker, ""));
  });
  const fullOutputPath = [record(value?.details)?.fullOutputPath, record(raw?.details)?.fullOutputPath].find((path): path is string => typeof path === "string");
  return {
    parts: bodies.flatMap((body) => outputPart(body) ?? []),
    ...(wallTimeSeconds !== undefined ? { wallTimeSeconds } : {}),
    ...(fullOutputPath ? { fullOutputPath } : {}),
  };
}

const scriptErrorPrefix = /^Script error:\n/;

function firstLine(text: string): string {
  return text.split("\n").find((line) => line.trim())?.trim() ?? "";
}

/**
 * Why a script failed, in one line, for the card's title: the call that failed
 * and its error when that is what stopped the script, otherwise the script's
 * own error. A failed call the script caught and survived is not the cause.
 */
export function scriptFailureCause(calls: readonly NestedCall[], result: unknown): string {
  const scriptError = scriptOutput(result).parts.map((part) => part.text).find((text) => scriptErrorPrefix.test(text))?.replace(scriptErrorPrefix, "");
  const failed = calls.filter((call) => call.status === "error" && call.error);
  const culprit = scriptError === undefined
    ? failed.at(-1)
    : [...failed].reverse().find((call) => scriptError.includes(firstLine(call.error!)));
  if (culprit) return [`${culprit.name} ${callSummary(culprit.args)}`.trim(), firstLine(culprit.error!)].join(": ");
  return scriptError ? firstLine(scriptError) : "";
}
