import type { FileAttachment } from "../app/types.js";

/** Current composer draft only: retain the opener and its one source load across renders. */
export function createAttachmentPreviews(options: {
  images: () => readonly FileAttachment[];
  load: (image: FileAttachment) => Promise<string>;
  open: (preview: HTMLImageElement) => void;
}) {
  type Preview = { image: FileAttachment; element: HTMLImageElement; loaded: boolean };
  const previews = new Map<string, Preview>();
  let pending: Preview | undefined;
  // Draft reads may deserialize equal descriptors. Identity includes every source/presentation field.
  const sameAttachment = (a: FileAttachment, b: FileAttachment) => a.id === b.id && a.type === b.type
    && a.name === b.name && a.mediaType === b.mediaType && a.bytes === b.bytes && a.path === b.path && a.contentUrl === b.contentUrl;
  const isCurrent = (preview: Preview) => previews.get(preview.image.id) === preview
    && options.images().some(image => sameAttachment(image, preview.image));

  function openReady(preview: Preview) {
    if (pending !== preview || !preview.loaded) return;
    pending = undefined;
    if (isCurrent(preview) && preview.element.isConnected) options.open(preview.element);
  }

  return {
    reset() { pending = undefined; previews.clear(); },
    reconcile() {
      for (const [id, preview] of previews) {
        if (isCurrent(preview)) continue;
        if (pending === preview) pending = undefined;
        previews.delete(id);
      }
    },
    image(image: FileAttachment): HTMLImageElement {
      const retained = previews.get(image.id);
      if (retained && sameAttachment(retained.image, image)) return retained.element;
      if (pending === retained) pending = undefined;
      const element = document.createElement("img");
      element.alt = image.name;
      element.tabIndex = 0;
      element.setAttribute("role", "button");
      element.setAttribute("aria-label", `Preview ${image.name}`);
      const preview: Preview = { image: { ...image }, element, loaded: false };
      previews.set(image.id, preview);
      const activate = () => {
        if (!isCurrent(preview) || !element.isConnected) return;
        pending = preview; // A newer activation supersedes any still-loading attachment.
        openReady(preview);
      };
      element.addEventListener("click", activate);
      element.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); activate(); }
      });
      // Activation joins this existing load; it never fetches again or substitutes a URL.
      void options.load(image).then((source) => {
        if (!isCurrent(preview)) return;
        element.src = source;
        preview.loaded = true;
        openReady(preview);
      }).catch(() => {
        if (pending === preview) pending = undefined;
        if (previews.get(preview.image.id) === preview) {
          element.hidden = true;
          previews.delete(preview.image.id); // A later normal render may retry a failed load; activation never does.
        }
      });
      return element;
    },
  };
}
