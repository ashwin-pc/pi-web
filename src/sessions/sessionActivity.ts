import type { WaitingInfo } from "./lineage.js";
export type SessionActivityIndicator = { kind: "running" | "unread" | "none" } | { kind: "waiting"; waiting: Pick<WaitingInfo, "count" | "names"> };
/** Shared status decoration for tabs and overview; precedence belongs to sessionIndicator. */
export function renderSessionActivity(host: HTMLElement, indicator: SessionActivityIndicator) {
  host.classList.add("sessionActivity");
  host.classList.toggle("running", indicator.kind === "running");
  host.classList.toggle("waiting", indicator.kind === "waiting");
  host.classList.toggle("unread", indicator.kind === "unread");
  const waiting = indicator.kind === "waiting" ? indicator.waiting : undefined;
  const key = JSON.stringify([indicator.kind, waiting?.count, waiting?.names]);
  if (host.dataset.activityKey === key) return;
  host.dataset.activityKey = key;
  host.querySelectorAll(":scope > .sessionBarTabSpark, :scope > .auroraRibbon").forEach(node => node.remove());
  if (indicator.kind === "running") for (let index = 1; index <= 12; index++) {
    const spark = document.createElement("span"); spark.className = `sessionBarTabSpark s${index}`; spark.setAttribute("aria-hidden", "true"); host.append(spark);
  }
  if (waiting) {
    const ribbon = document.createElement("span"); ribbon.className = "auroraRibbon";
    ribbon.title = `Waiting on ${waiting.count} spawned session${waiting.count === 1 ? "" : "s"}: ${waiting.names.join(", ")}`;
    ribbon.setAttribute("aria-label", ribbon.title); host.append(ribbon);
  }
}
