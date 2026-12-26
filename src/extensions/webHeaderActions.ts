import { iconElement, isIconName } from "../app/icons.js";
import { barActionOwner, type BarActions } from "./barActions.js";
import type { BarPopover } from "./barPopover.js";

type HeaderAction = { key?: unknown; icon?: unknown; title?: unknown; label?: unknown };

type Options = {
  container: HTMLElement;
  /** The popover shared with the title bar row; opening it here closes it there. */
  popover: BarPopover;
  /** Calls the extension and shows its answer, the same way for every bar. */
  actions: BarActions;
  getSessionId: () => string;
};

/** The status bar's extension buttons (slot "header-action"). */
export function createWebHeaderActions({ container, popover, actions, getSessionId }: Options) {
  let drawn = "";
  const buttonFor = (key: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((button) => button.dataset.key === key);

  popover.onChange((owner) => {
    for (const button of container.querySelectorAll<HTMLButtonElement>("button")) {
      button.classList.toggle("active", owner === barActionOwner({ slot: "header-action", key: button.dataset.key || "" }));
    }
  });

  /** Close what a header action opened. */
  function close() {
    actions.close("header-action");
  }

  function render(list: unknown) {
    // Session state is re-published often. Only another session or a real
    // change to the buttons redraws them and closes what one of them opened.
    const next = `${getSessionId()}\n${JSON.stringify(Array.isArray(list) ? list : [])}`;
    if (next === drawn) return;
    drawn = next;
    close();
    container.textContent = "";
    if (!Array.isArray(list)) return;
    for (const raw of list) {
      const action = raw as HeaderAction;
      if (typeof action.key !== "string" || !action.key) continue;
      const key = action.key;
      const title = typeof action.title === "string" && action.title.trim() ? action.title.trim() : key;
      const label = typeof action.label === "string" && action.label.trim() ? action.label.trim() : title;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "iconButton statusBarButton webHeaderActionButton";
      button.dataset.key = key;
      button.title = title;
      button.setAttribute("aria-label", title);
      // Any icon pi-web ships; a name it does not know falls back to a star.
      button.append(iconElement(isIconName(action.icon) ? action.icon : "star"));
      button.addEventListener("click", () => actions.invoke({ slot: "header-action", key, title: label, control: () => buttonFor(key), anchored: false }));
      container.append(button);
    }
  }

  return { render, close };
}
