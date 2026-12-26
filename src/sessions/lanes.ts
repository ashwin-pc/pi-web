import { laneIcon, sessionLaneIcons, type SessionLaneDefinition, type SessionLaneIcon } from "../../server/shared/sessionLanes.js";
import { iconElement } from "../app/icons.js";

const iconLabels: Record<SessionLaneIcon, string> = {
  "app-window": "Window", pin: "Pin", pause: "Pause", bookmark: "Bookmark", star: "Star", flag: "Flag", bell: "Bell", heart: "Heart",
  zap: "Bolt", rocket: "Rocket", brain: "Brain", "flask-conical": "Flask", code: "Code", "book-open": "Book", archive: "Archive", search: "Search",
};

/** The icon of a window. An unknown window (one deleted meanwhile) shows the plain window icon. */
export function sessionLaneIcon(lane: SessionLaneDefinition | undefined) {
  const icon = iconElement(laneIcon(lane));
  icon.setAttribute("data-window-icon", laneIcon(lane));
  return icon;
}

/** A row of icon choices for a window, one selected. Arrow keys move the selection, as in any radio group. */
export function windowIconChooser(selected: SessionLaneIcon) {
  let value = selected;
  const group = document.createElement("div"); group.className = "windowIconChooser"; group.setAttribute("role", "radiogroup"); group.setAttribute("aria-label", "Icon");
  const choices = sessionLaneIcons.map(icon => {
    const choice = document.createElement("button"); choice.type = "button"; choice.setAttribute("role", "radio"); choice.dataset.icon = icon;
    choice.title = iconLabels[icon]; choice.setAttribute("aria-label", iconLabels[icon]); choice.append(iconElement(icon));
    choice.addEventListener("click", () => select(icon, false));
    return choice;
  });
  function select(icon: SessionLaneIcon, focus: boolean) {
    value = icon;
    for (const choice of choices) { const on = choice.dataset.icon === icon; choice.setAttribute("aria-checked", String(on)); choice.tabIndex = on ? 0 : -1; if (on && focus) choice.focus(); }
  }
  group.addEventListener("keydown", event => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    select(sessionLaneIcons[(sessionLaneIcons.indexOf(value) + step + sessionLaneIcons.length) % sessionLaneIcons.length], true);
  });
  group.append(...choices); select(selected, false);
  return { element: group, value: () => value };
}
