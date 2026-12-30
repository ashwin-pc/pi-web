import { Columns2, createElement, Rows2 } from "lucide";
import { renderUnifiedPatch, setDiffLayout } from "../components/diff.js";
import type { GitFileStatus } from "./types.js";

const imageExtensions = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]);

function isImagePath(path: string) {
  const lower = path.toLowerCase();
  return [...imageExtensions].some((extension) => lower.endsWith(extension));
}

function imageFileName(path: string) {
  return path.split("/").filter(Boolean).at(-1) || path;
}

function gitImageUrl(file: GitFileStatus, root: string, version: "before" | "after", sessionId?: string) {
  const query = new URLSearchParams({
    path: file.path,
    version,
    staged: file.staged && file.worktreeStatus === " " ? "1" : "0",
  });
  if (file.oldPath) query.set("oldPath", file.oldPath);
  query.set("root", root);
  if (sessionId) query.set("sessionId", sessionId);
  return `/api/git/image?${query}`;
}

async function loadPreviewImage(container: HTMLElement, url: string, headers: HeadersInit, alt: string) {
  try {
    const response = await fetch(url, { headers });
    if (!response.ok) throw new Error(await response.text());
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const image = document.createElement("img");
    image.src = objectUrl;
    image.alt = alt;
    image.addEventListener("load", () => container.classList.add("loaded"), { once: true });
    container.textContent = "";
    container.append(image);
  } catch {
    container.textContent = "No image";
  }
}

function renderImageDiff(options: { file: GitFileStatus; root: string; apiHeaders: () => HeadersInit; sessionId?: string }) {
  const { file, root, apiHeaders, sessionId } = options;
  const wrapper = document.createElement("div");
  wrapper.className = "gitImageDiff";

  const before = createImagePane("Before", file.oldPath ? imageFileName(file.oldPath) : imageFileName(file.path));
  const after = createImagePane("After", imageFileName(file.path));
  wrapper.append(before.pane, after.pane);

  void loadPreviewImage(before.preview, gitImageUrl(file, root, "before", sessionId), apiHeaders(), `Before ${file.path}`);
  void loadPreviewImage(after.preview, gitImageUrl(file, root, "after", sessionId), apiHeaders(), `After ${file.path}`);
  return wrapper;
}

function createImagePane(titleText: string, fileName: string) {
  const pane = document.createElement("section");
  pane.className = "gitImagePane";
  const title = document.createElement("h4");
  title.textContent = titleText;
  const name = document.createElement("div");
  name.className = "gitImageName";
  name.textContent = fileName;
  const preview = document.createElement("div");
  preview.className = "gitImagePreview";
  preview.textContent = "Loading image…";
  pane.append(title, name, preview);
  return { pane, preview };
}

/** Two columns need room: below this width of the viewer, a change is shown as one. */
const sideBySideWidth = 700;

export function renderUnifiedDiff(diff: string, width: number) {
  const wrapper = document.createElement("div");
  const toolbar = document.createElement("div");
  toolbar.className = "diffToolbar gitDiffToolbar";
  const label = document.createElement("span");
  const fileCount = (diff.match(/^diff --git /gm) || []).length;
  label.textContent = `${fileCount || 1} file${fileCount === 1 ? "" : "s"}`;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "diffLayoutToggle";

  let stacked = width < sideBySideWidth;
  const patch = renderUnifiedPatch(diff, { stacked });
  const updateToggle = () => {
    toggle.replaceChildren(createElement(stacked ? Columns2 : Rows2, { "aria-hidden": "true" }));
    const text = stacked ? "Switch to side-by-side diff view" : "Switch to top/bottom diff view";
    toggle.title = text;
    toggle.setAttribute("aria-label", text);
  };
  toggle.addEventListener("click", () => {
    stacked = !stacked;
    setDiffLayout(patch, stacked);
    updateToggle();
  });
  updateToggle();
  toolbar.append(label, toggle);
  wrapper.append(toolbar, patch);
  return wrapper;
}

/** What changed in one file: its lines, or for an image the picture before and after. */
export function renderChange(options: { container: HTMLElement; file: GitFileStatus; root: string; diff: string; apiHeaders: () => HeadersInit; sessionId?: string }) {
  const { container, file, root, diff, apiHeaders, sessionId } = options;
  if (isImagePath(file.path) || Boolean(file.oldPath && isImagePath(file.oldPath))) {
    container.replaceChildren(renderImageDiff({ file, root, apiHeaders, sessionId }));
    return;
  }
  if (!diff) {
    const empty = document.createElement("div");
    empty.className = "gitEmpty";
    empty.textContent = "No diff available.";
    container.replaceChildren(empty);
    return;
  }
  container.replaceChildren(renderUnifiedDiff(diff, container.clientWidth));
}
