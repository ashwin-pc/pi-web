import { addressOf, artifactFile, conversationPreviews } from "./conversationFiles.js";
import type { StepsThrough } from "./filesHistory.js";
import type { FileViewer, ViewerFile } from "./viewer.js";

type Step = { name: string; key: string; open: () => void };

/** Which file is next and which is previous: in the list a file was chosen from, or in the conversation it was opened from. */
export function createFilesNavigation(options: {
  viewer: () => FileViewer;
  through: () => StepsThrough;
  /** The files of the list on screen, in its order. */
  listed: () => ViewerFile[];
  /** Files of this list open the way the current one is shown. */
  keepsMode: () => boolean;
  describe: (file: ViewerFile) => ViewerFile;
}) {
  const { through, listed, keepsMode, describe } = options;

  function neighbours(): { items: Step[]; index: number } {
    const viewer = options.viewer();
    const shown = viewer.shown();
    if (through() === "conversation") {
      const key = shown?.kind === "image" ? addressOf(shown.image.src) : shown?.kind === "file" && shown.file.url ? addressOf(shown.file.url) : "";
      const items = conversationPreviews().map(({ url, name }): Step => {
        const file = artifactFile(url);
        return { name: file?.name || name, key: addressOf(url), open: () => { if (file) viewer.showFile(describe(file)); else viewer.showImage({ src: url, name }); } };
      });
      return { items, index: items.findIndex((item) => item.key === key) };
    }
    const mode = shown?.kind === "file" && keepsMode() ? shown.mode : undefined;
    const items = listed().map((file): Step => ({ name: file.name, key: file.path || "", open: () => viewer.showFile(describe(file), mode) }));
    return { items, index: shown?.kind === "file" ? items.findIndex((item) => item.key === shown.file.path) : -1 };
  }
  function neighbour(direction: -1 | 1) {
    const { items, index } = neighbours();
    return items.length > 1 && index >= 0 ? items[(index + direction + items.length) % items.length] : undefined;
  }

  return {
    nameOf: (direction: -1 | 1) => neighbour(direction)?.name || "",
    /** Opens the next or the previous file. Says whether there was one. */
    step(direction: -1 | 1) {
      const target = neighbour(direction);
      target?.open();
      return Boolean(target);
    },
    update() { options.viewer().updateSteps(Boolean(neighbour(1))); },
  };
}
