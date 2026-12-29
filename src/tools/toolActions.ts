import { actionGroup, parseActions, removeAnswerElement, renderAnswer, setActionHost, type Action, type ActionHost, type ActionSubject } from "./actionAnswers.js";
import { attachAnnotations, detachAnnotations, parseToolAnnotations, type ToolAnnotations } from "./toolAnnotations.js";

/**
 * Extension actions on tool cards (the `tool-action` slot). An action is a
 * quiet button in the card's Arguments row; its answer is Markdown shown inside
 * the card, under the arguments it describes, and it may carry notes on quotes
 * from one argument (see toolAnnotations.ts). The answers themselves are kept
 * and drawn by actionAnswers.ts.
 */

type ToolCall = { toolCallId: string; toolName: string };

/** A card shows at most this many actions; later registrations are left out. */
export const maxToolActionsPerCard = 4;

let actions: Action[] = [];
let published = "[]";
const calls = new WeakMap<HTMLElement, ToolCall>();

export const parseToolActions = parseActions;

export function toolActionsFor(list: readonly Action[], toolName: string) {
  return list.filter((action) => !action.tools?.length || action.tools.includes(toolName)).slice(0, maxToolActionsPerCard);
}

/** Replace the published actions and redraw the buttons on every card already on screen. */
export function setToolActions(value: unknown, from: ActionHost) {
  setActionHost(from);
  const next = parseToolActions(value);
  const signature = JSON.stringify(next);
  if (signature === published) return;
  published = signature;
  actions = next;
  document.querySelectorAll<HTMLElement>(".toolCard").forEach(refreshToolActions);
}

/** Tell the card which tool call it shows. Cards without a tool call id get no actions. */
export function describeToolCall(card: HTMLElement, call: { toolCallId?: unknown; toolName: string }) {
  if (typeof call.toolCallId !== "string" || !call.toolCallId) return;
  calls.set(card, { toolCallId: call.toolCallId, toolName: call.toolName });
  card.dataset.toolCallId = call.toolCallId;
  refreshToolActions(card);
}

/** The transcript's card for a tool call. Session previews draw cards for the same call; those are not ours. */
function currentCard(toolCallId: string) {
  return [...document.querySelectorAll<HTMLElement>(`.toolCard[data-tool-call-id="${CSS.escape(toolCallId)}"]`)].find((card) => calls.has(card));
}

/** One tool card as something an action can be asked about. */
function subjectFor(card: HTMLElement, call: ToolCall): ActionSubject {
  const visible = (node: HTMLElement | null): node is HTMLElement => Boolean(node && node.offsetParent !== null);
  return {
    slot: "tool-action",
    id: call.toolCallId,
    // The call is named by id only; the server reads the call itself from the session.
    context: { toolCallId: call.toolCallId },
    // What a card's actions are asked about, the call as the agent made it, does not change.
    version: call.toolCallId,
    element: card,
    actions: toolActionsFor(actions, call.toolName),
    actionsLabel: "Tool call actions",
    buttons: () => [...card.querySelectorAll<HTMLElement>(".toolCardActions .toolCardAction")],
    place: (result) => { (card.querySelector(":scope > .toolCardDetails") ?? card.querySelector(":scope > .toolCardHeader"))?.insertAdjacentElement("afterend", result); },
    current: () => {
      const shown = currentCard(call.toolCallId);
      return shown ? subjectFor(shown, call) : undefined;
    },
    parseNotes: parseToolAnnotations,
    attachNotes: (result, notes, state) => attachAnnotations(card, result, notes as ToolAnnotations, state),
    detachNotes: () => detachAnnotations(card),
    // A folded card shows only its header, so an answer opened from there needs the card open.
    beforeOpen: () => { if (card.classList.contains("toolCard--compactCollapsed")) card.querySelector<HTMLElement>(":scope > .toolCardHeader .toolCardExpandToggle")?.click(); },
    drawn: (result) => card.classList.toggle("toolCard--answerBesideArgs", Boolean(result && card.querySelector(":scope > .toolCardDetails"))),
    // With the Arguments row folded its buttons are hidden, so fall back to the row, then to the card's toggle.
    focusFallback: () => [":scope > .toolCardDetails > .toolCardSummary", ":scope > .toolCardHeader .toolCardExpandToggle"]
      .map((selector) => card.querySelector<HTMLElement>(selector)).find(visible),
  };
}

/** Draw, or redraw, the action buttons and any open answer for one card. Safe to call repeatedly. */
export function refreshToolActions(card: HTMLElement) {
  card.querySelectorAll(":scope > .toolCardHeader > .toolCardActions, :scope > .toolCardDetails > .toolCardActions").forEach((node) => node.remove());
  const call = calls.get(card);
  const subject = call ? subjectFor(card, call) : undefined;
  const summary = subject?.actions.length ? card.querySelector<HTMLElement>(":scope > .toolCardDetails > .toolCardSummary") : null;
  // Where the Arguments row exists and is shown, it carries the buttons and the header's copy is hidden.
  card.classList.toggle("toolCard--argumentActions", Boolean(summary));
  if (!subject?.actions.length) {
    if (subject) removeAnswerElement(subject);
    card.classList.remove("toolCard--answerBesideArgs");
    return;
  }
  if (summary) {
    // The group lies over the Arguments row as the <summary>'s sibling. It is
    // not placed inside it: a <summary> is itself a button, and a button
    // inside a button is not reachable with a screen reader. An invisible
    // copy of the label leads the group, so the buttons start exactly where
    // the label ends, whatever its text, font or size.
    const overlay = actionGroup(subject);
    const spacer = document.createElement("span");
    spacer.className = "toolCardActionsSpacer";
    spacer.setAttribute("aria-hidden", "true");
    spacer.textContent = summary.textContent;
    overlay.prepend(spacer);
    summary.insertAdjacentElement("afterend", overlay);
  }
  // Comfortable density shows no Arguments row, and some cards have none at
  // all, so the same buttons also sit in the header; the stylesheet shows
  // exactly one of the two groups.
  const header = card.querySelector<HTMLElement>(":scope > .toolCardHeader");
  header?.insertBefore(actionGroup(subject), header.querySelector(".toolCardProgress, .toolCardExpandToggle"));
  renderAnswer(subject);
}
