import type { ApiHeaders } from "../app/api.js";
import type { PiWebBarActionEvent } from "../extensions.js";
import { readBarActionAnswer, type BarActionAnswer } from "../../server/shared/barActions.js";
import { openAnchoredMenu, type AnchoredMenu } from "./anchoredMenu.js";
import type { BarPopover } from "./barPopover.js";
import { formFields, parsePayload } from "./webPanels.js";

/** An extension's control in one of pi-web's bars, as its bar describes it for a click. */
export type BarActionTarget = {
  slot: "header-action" | "title-bar";
  key: string;
  /** Heading of what opens, until the extension names one. */
  title: string;
  /** The control on screen now, asked again whenever it is needed; nothing when it is not showing. */
  control: () => HTMLElement | undefined;
  /**
   * Whether its popover hangs under the control and follows it (title bar),
   * or sits in the status bar's fixed corner (header actions).
   */
  anchored: boolean;
};

export type BarActions = {
  /** A click on the control: ask its extension, and show the answer. A second click closes what the first opened. */
  invoke: (target: BarActionTarget) => void;
  /** Close whatever a control of this slot opened, and drop any answer it is waiting for. */
  close: (slot: BarActionTarget["slot"]) => void;
  /**
   * Keep an open menu of choices with its control, after the bar was redrawn
   * or refitted. It closes only when its control is gone.
   */
  sync: () => void;
};

type Options = {
  popover: BarPopover;
  headers: ApiHeaders;
  getSessionId: () => string;
  openPanel: (key: string) => void;
  openCommandPalette: () => void;
};

/** Who a popover belongs to, as `BarPopover.owner()` reports it. */
export const barActionOwner = (target: Pick<BarActionTarget, "slot" | "key">) => `${target.slot}:${target.key}`;

/** A handler slower than this gets a "Loading…" popover; a quick one never flashes it. */
const SLOW_MS = 300;

/**
 * Calling an extension for a bar action and showing what it answers. Status
 * bar header actions and title bar items both go through here, so a click
 * behaves the same in either bar:
 *
 * - The answer is text in a popover, a menu of choices, or the extension's own
 *   HTML in the popover. A pick, or a control in that HTML, calls the
 *   extension again with what the user did.
 * - A quick answer is shown at once. A slow one gets a "Loading…" popover in
 *   the meantime, and a failing one shows its error there.
 * - Closing what is showing drops the answer it was waiting for.
 * - Only the latest click counts; an older answer that arrives late is dropped.
 */
export function createBarActions(options: Options): BarActions {
  const { popover } = options;
  let requests = 0;
  /** The request in flight: whose it is, and the control marked busy for it. */
  let waiting: { slot: BarActionTarget["slot"]; busy?: HTMLElement } | undefined;
  /** The menu of choices that is open, and whose it is. */
  let choices: { target: BarActionTarget; menu: AnchoredMenu } | undefined;

  /** Drop the answer in flight: the user dismissed it, moved on, or its bar went away. */
  function cancel() {
    requests += 1;
    waiting?.busy?.removeAttribute("aria-busy");
    waiting = undefined;
  }

  // Closing the popover says "never mind", so an answer still on its way must not reopen it.
  popover.onChange((owner) => {
    if (!owner) cancel();
  });

  function show(target: BarActionTarget, answer: BarActionAnswer) {
    const owner = barActionOwner(target);
    const label = answer.label || target.title;
    const anchor = target.anchored ? target.control : undefined;
    const control = target.control();
    choices?.menu.close();
    if (answer.menu && control) {
      popover.close();
      const menu = openAnchoredMenu(control, answer.menu.map((entry) => ({
        label: entry.label, icon: entry.icon, checked: entry.checked, disabled: entry.disabled,
        run: () => void invoke(target, { action: "pick", payload: { value: entry.value } }),
      })), { label, heading: label, onClose: () => { if (choices?.menu === menu) choices = undefined; } });
      choices = { target, menu };
    } else if (answer.html) wire(popover.show(owner, label, { html: answer.html }, anchor), target);
    else if (answer.markdown) popover.show(owner, label, { markdown: answer.markdown }, anchor);
    else if (popover.owner() === owner) popover.close();
    if (answer.panel) options.openPanel(answer.panel);
    if (answer.palette) options.openCommandPalette();
  }

  /** An extension's own HTML: its `data-web-action` controls and forms call the handler, as in a panel. */
  function wire(body: HTMLElement, target: BarActionTarget) {
    body.querySelector<HTMLElement>("[autofocus]")?.focus({ preventScroll: true });
    body.addEventListener("click", (event) => {
      const control = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-web-action]") : null;
      if (!control || !body.contains(control)) return;
      // A form's own action runs when the form is submitted, never from a click
      // inside it: a click on one of its fields must do nothing, and a submit
      // button goes through the browser's validation first.
      if (control instanceof HTMLFormElement) return;
      if ((control instanceof HTMLButtonElement || control instanceof HTMLInputElement) && control.type === "submit" && control.form) return;
      event.preventDefault();
      void invoke(target, { action: control.dataset.webAction || "", payload: parsePayload(control.dataset.webPayload), fields: formFields(control.closest("form")) });
    });
    body.addEventListener("submit", (event) => {
      if (!(event.target instanceof HTMLFormElement)) return;
      event.preventDefault();
      const submitter = event.submitter instanceof HTMLElement ? event.submitter : undefined;
      void invoke(target, {
        action: submitter?.dataset.webAction || event.target.dataset.webAction || "submit",
        payload: parsePayload(submitter?.dataset.webPayload || event.target.dataset.webPayload),
        fields: formFields(event.target),
      });
    });
  }

  /**
   * Ask the extension. With no event the user clicked the control, and a
   * second click closes what the first one opened. With an event the user
   * picked a menu entry or used a control in the extension's HTML.
   */
  async function invoke(target: BarActionTarget, event?: PiWebBarActionEvent) {
    const owner = barActionOwner(target);
    if (!event) {
      if (popover.owner() === owner) return popover.close();
      if (choices && barActionOwner(choices.target) === owner) return choices.menu.close();
      popover.close();
      choices?.menu.close();
    }
    cancel();
    const generation = requests;
    const sessionId = options.getSessionId();
    // Still wanted: the same session, nothing newer, and the control still in its bar.
    // An answer for a control that has gone is dropped, not shown somewhere else.
    const current = () => options.getSessionId() === sessionId && generation === requests && Boolean(target.control());
    const anchor = target.anchored ? target.control : undefined;
    const busy = target.control();
    busy?.setAttribute("aria-busy", "true");
    waiting = { slot: target.slot, busy };
    // A slow handler always gets something to look at. The extension's own
    // HTML stays up, dimmed, so nothing typed into it is lost; a click or a
    // pick, which have nothing showing, get a "Loading…" popover.
    const slow = window.setTimeout(() => {
      if (!current()) return;
      if (popover.owner() === owner) popover.busy(true);
      else popover.show(owner, target.title, { text: "Loading…" }, anchor);
    }, SLOW_MS);
    try {
      const res = await fetch("/api/web-contributions/invoke", {
        method: "POST",
        headers: options.headers(),
        body: JSON.stringify({ sessionId, slot: target.slot, key: target.key, ...(event ? { event } : {}) }),
      });
      const data = await res.json().catch(() => ({}));
      if (!current()) return;
      waiting = undefined;
      if (!res.ok || !data.ok) throw new Error(data.error || res.statusText);
      show(target, readBarActionAnswer(data));
    } catch (error) {
      if (!current()) return;
      waiting = undefined;
      choices?.menu.close();
      popover.show(owner, target.title, { text: error instanceof Error ? error.message : String(error) }, anchor);
    } finally {
      window.clearTimeout(slow);
      busy?.removeAttribute("aria-busy");
    }
  }

  return {
    invoke: (target) => void invoke(target),
    close(slot) {
      if (waiting?.slot === slot) cancel();
      if (choices?.target.slot === slot) choices.menu.close();
      if (popover.owner()?.startsWith(`${slot}:`)) popover.close();
    },
    sync() {
      if (!choices) return;
      const control = choices.target.control();
      if (!control) return choices.menu.close();
      choices.menu.setAnchor(control);
      choices.menu.reposition();
    },
  };
}
