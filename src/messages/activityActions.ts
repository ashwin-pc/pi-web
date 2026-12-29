import { actionGroup, parseActions, removeAnswerElement, renderAnswer, setActionHost, type Action, type ActionHost, type ActionSubject } from "../tools/actionAnswers.js";
import { attachNoteWalk, type NoteWalkState } from "../tools/noteWalk.js";

/**
 * Extension actions on a run of tool calls (the `activity-action` slot). In
 * minimal density a run is folded into one row; an action is a quiet button
 * in that row, and its answer opens under it. The answer may carry one note
 * per call, read one at a time; the call a note is about is marked in the
 * run's list when the run is unfolded, and named in the note when it is not.
 */

/** A run with more calls than the extension host accepts gets no actions. */
export const maxActivityActionCalls = 200;
const maxActions = 4;

type CallNote = { toolCallId: string; note: string };

let actions: Action[] = [];
let published = "[]";
/** The runs this module draws on, with what was last drawn, so an unchanged run costs nothing. */
const drawn = new WeakMap<HTMLElement, string>();
const noted = new WeakMap<HTMLElement, AbortController>();

/** The notes of a response: one line for each named call. */
export function parseCallNotes(value: unknown): CallNote[] | undefined {
  const calls = value && typeof value === "object" ? (value as { calls?: unknown }).calls : undefined;
  if (!Array.isArray(calls)) return undefined;
  const notes = calls.slice(0, maxActivityActionCalls).flatMap((raw) => {
    const { toolCallId, note } = (raw && typeof raw === "object" ? raw : {}) as { toolCallId?: unknown; note?: unknown };
    return typeof toolCallId === "string" && toolCallId && typeof note === "string" && note ? [{ toolCallId, note }] : [];
  });
  return notes.length ? notes : undefined;
}

const part = (run: HTMLElement, name: string) => run.querySelector<HTMLElement>(`:scope > ${name}`);
const cardsOf = (run: HTMLElement) => [...(part(run, ".activitySummaryBody")?.children ?? [])] as HTMLElement[];
const callIds = (run: HTMLElement) => cardsOf(run).flatMap((card) => card.dataset.toolCallId ? [card.dataset.toolCallId] : []);
/** The run as an answer about it depends on it: which calls it holds, and which of them are still running. */
const runVersion = (run: HTMLElement) => cardsOf(run).flatMap((card) => card.dataset.toolCallId ? [`${card.dataset.toolCallId}${card.classList.contains("toolCard--running") ? " running" : ""}`] : []).join("\n");

/** What a call's card says it is: the tool and the start of what it was given. */
function cardLabel(card: HTMLElement) {
  const text = (selector: string) => card.querySelector(selector)?.textContent?.trim() ?? "";
  return [text(".toolCardName"), text(".toolCardSubtitle")].filter(Boolean).join(" ");
}

function detachNotes(run: HTMLElement) {
  noted.get(run)?.abort();
  noted.delete(run);
  for (const card of cardsOf(run)) card.classList.remove("toolCard--noted");
}

function attachNotes(run: HTMLElement, result: HTMLElement, notes: readonly CallNote[], state: NoteWalkState) {
  detachNotes(run);
  const cards = new Map(cardsOf(run).flatMap((card) => card.dataset.toolCallId ? [[card.dataset.toolCallId, card] as const] : []));
  const items = notes.flatMap(({ toolCallId, note }) => cards.has(toolCallId) ? [{ card: cards.get(toolCallId)!, note }] : []);
  const folded = () => run.classList.contains("activitySummary--collapsed");
  const walk = attachNoteWalk(result, {
    notes: items.map((item) => item.note),
    state,
    lead: (index) => cardLabel(items[index].card),
    // Folded, the calls are not on screen, so each note leads with its call.
    outOfSight: folded,
    mark: (current, scroll) => {
      items.forEach((item, at) => item.card.classList.toggle("toolCard--noted", at === current));
      if (!scroll || folded()) return;
      // The answer stays at the top of the transcript while the run scrolls under it.
      run.style.setProperty("--activity-answer-height", `${Math.ceil(result.getBoundingClientRect().height)}px`);
      items[current].card.scrollIntoView({ block: "nearest" });
    },
  });
  if (!walk) return;
  const controller = new AbortController();
  noted.set(run, controller);
  // Folding or unfolding the run changes whether a note has to name its call.
  part(run, ".activitySummaryHeader")?.querySelector(".activitySummaryToggle")
    ?.addEventListener("click", () => walk.show(state.current, false), { signal: controller.signal });
}

/** One run of calls as something an action can be asked about. Its first call names it, so it stays the same run as it grows. */
function subjectFor(run: HTMLElement, ids: readonly string[]): ActionSubject {
  const header = part(run, ".activitySummaryHeader");
  return {
    slot: "activity-action",
    id: ids[0],
    // The calls are named by id only; the server reads each call from the session.
    context: { toolCallIds: ids },
    version: runVersion(run),
    element: run,
    actions: actions.slice(0, maxActions),
    actionsLabel: `Actions on this run of ${ids.length} tool call${ids.length === 1 ? "" : "s"}`,
    buttons: () => [...run.querySelectorAll<HTMLElement>(":scope > .activitySummaryHeader > .toolCardActions .toolCardAction")],
    place: (result) => { header?.insertAdjacentElement("afterend", result); },
    current: () => {
      const shown = [...document.querySelectorAll<HTMLElement>(".activitySummary")].find((other) => drawn.has(other) && callIds(other)[0] === ids[0]);
      return shown ? subjectFor(shown, callIds(shown)) : undefined;
    },
    parseNotes: parseCallNotes,
    attachNotes: (result, notes, state) => attachNotes(run, result, notes as CallNote[], state),
    detachNotes: () => detachNotes(run),
    focusFallback: () => header?.querySelector<HTMLElement>(".activitySummaryToggle") ?? undefined,
  };
}

/** Draw, or redraw, the action buttons and any open answer for one run. Safe to call on every layout pass. */
export function refreshActivityActions(run: HTMLElement) {
  const ids = callIds(run);
  const offered = ids.length > 0 && ids.length <= maxActivityActionCalls && actions.length > 0;
  const signature = offered ? `${published}\n${runVersion(run)}` : "";
  if (drawn.get(run) === signature) return;
  drawn.set(run, signature);
  part(run, ".activitySummaryHeader")?.querySelector(":scope > .toolCardActions")?.remove();
  const subject = subjectFor(run, ids);
  if (!offered) return removeAnswerElement(subject);
  part(run, ".activitySummaryHeader")?.querySelector(".activitySummaryToggle")?.insertAdjacentElement("afterend", actionGroup(subject));
  renderAnswer(subject);
}

/** A run that is being taken apart gives its cards back unmarked. */
export function dropActivityActions(run: HTMLElement) {
  detachNotes(run);
  drawn.delete(run);
}

/** Replace the published actions and redraw the buttons on every run already on screen. */
export function setActivityActions(value: unknown, from: ActionHost) {
  setActionHost(from);
  const next = parseActions(value);
  const signature = JSON.stringify(next);
  if (signature === published) return;
  published = signature;
  actions = next;
  for (const run of document.querySelectorAll<HTMLElement>(".activitySummary")) if (drawn.has(run)) refreshActivityActions(run);
}
