import type { ViewerFile } from "./viewer.js";

/** The file behind the address of an artifact, or nothing when the address is something else. */
export function artifactFile(value: string): ViewerFile | undefined {
  let url: URL;
  try { url = new URL(value, location.href); } catch { return undefined; }
  const path = url.origin === location.origin ? /^\/api\/(?:artifacts|session-artifacts\/[^/]+)\/(.+)$/.exec(url.pathname)?.[1] : undefined;
  if (!path) return undefined;
  try {
    const parts = path.split("/").map(decodeURIComponent);
    return parts.some((part) => !part || part === "." || part === ".." || /[/\\\0]/.test(part)) ? undefined : { name: parts.at(-1)!, url: url.pathname };
  } catch { return undefined; }
}

/** What makes two addresses the same file: for pi-web's own, the path without its query. */
export function addressOf(value: string) {
  const url = new URL(value, location.href);
  return url.origin === location.origin && url.pathname.startsWith("/api/") ? url.pathname : value;
}

/** What the conversation shows, in its order: cards, images, and links to artifacts. */
export function conversationPreviews(): Array<{ url: string; name: string }> {
  const items = [...document.querySelectorAll<HTMLElement>("#messages :is(.artifactPreview[data-artifact-path], img[data-image-preview], .imageFrame > img, a[href^='/api/artifacts/'], a[href^='/api/session-artifacts/'])")]
    // A card stands for its link. Links inside the card belong to what it shows.
    .filter((element) => !(element instanceof HTMLAnchorElement && element.closest(".artifactPreview")))
    .map((element) => element instanceof HTMLImageElement ? { url: element.currentSrc || element.src, name: element.alt || "Image" }
      : element instanceof HTMLAnchorElement ? { url: element.getAttribute("href") || "", name: element.textContent?.trim() || "Artifact" }
        : { url: element.dataset.artifactPath || "", name: element.dataset.artifactName || "Artifact" })
    .filter((item) => item.url);
  return [...new Map(items.map((item) => [addressOf(item.url), item])).values()];
}
