import { laneIcon, type SessionLaneDefinition } from "../../server/shared/sessionLanes.js";
import { iconElement } from "../app/icons.js";

/** The icon of a window. An unknown window (one deleted meanwhile) shows the plain window icon. */
export function sessionLaneIcon(lane: SessionLaneDefinition | undefined) {
  const icon = iconElement(laneIcon(lane));
  icon.setAttribute("data-window-icon", laneIcon(lane));
  return icon;
}
