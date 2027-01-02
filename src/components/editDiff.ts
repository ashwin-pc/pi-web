import type { ToolDiffDto } from '../../server/session/dto.js';
import { Columns2, createElement, Rows2 } from "lucide";
import { diffHunkLineCount, renderDiffHunks, renderNumberedDiff, renderUnifiedPatch, setDiffLayout } from "./diff.js";

const editArgsByCard = new WeakMap<HTMLDivElement, Record<string, unknown>>();

function resultDiff(result: unknown) {
  if (!result || typeof result !== "object") return undefined;
  const value = result as Record<string, unknown>;
  const raw = value.raw && typeof value.raw === "object" ? value.raw as Record<string, unknown> : undefined;
  const details = (value.details && typeof value.details === "object" ? value.details : raw?.details) as Record<string, unknown> | undefined;
  return typeof details?.diff === "string" ? details.diff : undefined;
}

function normalizeEditHunks(args: Record<string, unknown>) {
  let edits = args.edits;
  if (typeof edits === "string") {
    try {
      edits = JSON.parse(edits) as unknown;
    } catch {
      edits = undefined;
    }
  }
  if (!Array.isArray(edits) && ("oldText" in args || "newText" in args)) {
    edits = [{ oldText: args.oldText, newText: args.newText }];
  }
  if (!Array.isArray(edits)) return [];
  return edits
    .filter((hunk): hunk is Record<string, unknown> => !!hunk && typeof hunk === "object")
    .map((hunk) => ({ oldText: hunk.oldText, newText: hunk.newText }));
}

function updateLayoutToggle(button: HTMLButtonElement, stacked: boolean) {
  button.replaceChildren(createElement(stacked ? Columns2 : Rows2, { "aria-hidden": "true" }));
  const label = stacked ? "Switch to side-by-side diff view" : "Switch to top/bottom diff view";
  button.setAttribute("aria-label", label);
  button.title = label;
}

function updateCollapseToggle(button: HTMLButtonElement, collapsed: boolean) {
  button.textContent = "";
  button.setAttribute("aria-label", collapsed ? "Show more" : "Show less");
  button.title = collapsed ? "Show more" : "Show less";
  button.setAttribute("aria-expanded", String(!collapsed));
}

export function renderEditDiff(card: HTMLDivElement, args: Record<string, unknown>, result?: unknown) {
  if (Object.keys(args).length > 0) editArgsByCard.set(card, args);
  const toolDiff = (result as { toolDiff?: ToolDiffDto } | undefined)?.toolDiff;
  if (toolDiff?.format === 'edit') {
    // Entire-file ACP snapshots can be much larger than an individual edit.
    // Keep the original text instead of allocating an unbounded LCS table.
    const { oldText, newText } = toolDiff.change;
    if (((oldText?.length ?? 0) + 1) * (newText.length + 1) > 2_000_000) return;
  }
  const edits = normalizeEditHunks(toolDiff?.format === 'edit' ? toolDiff.change : editArgsByCard.get(card) || args);
  const diff = toolDiff?.format === 'edit' ? undefined : resultDiff(result);
  if (edits.length === 0 && !diff) return;

  card.querySelectorAll(":scope > .diffToolbar, :scope > .diffContainer, :scope > .toolCardCollapseToggle").forEach((element) => element.remove());
  const toolbar = document.createElement("div");
  toolbar.className = "diffToolbar";
  const label = document.createElement("span");
  label.textContent = edits.length ? `${edits.length} edit${edits.length === 1 ? "" : "s"}` : 'Changes';
  const layout = document.createElement("button");
  layout.type = "button";
  layout.className = "diffLayoutToggle";

  let stacked = window.matchMedia("(max-width: 700px)").matches;
  const renderDiff = toolDiff?.format === 'unified' ? renderUnifiedPatch : renderNumberedDiff;
  const container = diff ? renderDiff(diff, { stacked }) : renderDiffHunks(edits, { stacked });
  updateLayoutToggle(layout, stacked);
  layout.addEventListener("click", () => {
    stacked = !stacked;
    setDiffLayout(container, stacked);
    updateLayoutToggle(layout, stacked);
  });
  toolbar.append(label, layout);

  const collapsible = diff ? diff.split("\n").length > 20 : diffHunkLineCount(edits) > 20;
  if (collapsible) container.classList.add("collapsed");
  card.append(toolbar, container);

  if (collapsible) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "toolCardCollapseToggle";
    const setCollapsed = (collapsed: boolean) => {
      container.classList.toggle("collapsed", collapsed);
      updateCollapseToggle(toggle, collapsed);
    };
    setCollapsed(true);
    container.addEventListener("click", () => setCollapsed(!container.classList.contains("collapsed")));
    toggle.addEventListener("click", (event) => {
      event.stopPropagation();
      setCollapsed(!container.classList.contains("collapsed"));
    });
    card.append(toggle);
  }
}
