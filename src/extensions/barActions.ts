import type { ApiHeaders } from "../app/api.js";
import { readBarActionAnswer, type BarActionAnswer } from "../../server/shared/barActions.js";
import type { BarPopover } from "./barPopover.js";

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
    if (answer.markdown) popover.show(owner, label, { markdown: answer.markdown }, target.anchored ? target.control : undefined);
    else if (popover.owner() === owner) popover.close();
    if (answer.panel) options.openPanel(answer.panel);
    if (answer.palette) options.openCommandPalette();
  }

  async function invoke(target: BarActionTarget) {
    const owner = barActionOwner(target);
    if (popover.owner() === owner) return popover.close();
    popover.close();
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
    const slow = window.setTimeout(() => {
      if (current()) popover.show(owner, target.title, { text: "Loading…" }, anchor);
    }, SLOW_MS);
    try {
      const res = await fetch("/api/web-contributions/invoke", {
        method: "POST",
        headers: options.headers(),
        body: JSON.stringify({ sessionId, slot: target.slot, key: target.key }),
      });
      const data = await res.json().catch(() => ({}));
      if (!current()) return;
      waiting = undefined;
      if (!res.ok || !data.ok) throw new Error(data.error || res.statusText);
      show(target, readBarActionAnswer(data));
    } catch (error) {
      if (!current()) return;
      waiting = undefined;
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
      if (popover.owner()?.startsWith(`${slot}:`)) popover.close();
    },
  };
}
