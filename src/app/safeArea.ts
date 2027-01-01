import { appTop } from "./elements.js";

/** The visible, unobscured box for viewport-fixed controls. Read on placement,
 * not once at startup: rotating an iPhone changes which edges have insets. */
export function safeAreaBounds(edge = 0) {
  const style = getComputedStyle(document.documentElement);
  const inset = (side: string) => Math.max(edge, Number.parseFloat(style.getPropertyValue(`--safe-${side}`)) || 0);
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft || 0;
  const top = viewport?.offsetTop || 0;
  return {
    left: left + inset("left"),
    top: Math.max(appTop(), top) + inset("top"),
    right: left + (viewport?.width || window.innerWidth) - inset("right"),
    bottom: top + (viewport?.height || window.innerHeight) - inset("bottom"),
  };
}
