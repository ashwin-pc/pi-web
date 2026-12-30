import type { GitCommit } from "../git/types.js";
import type { Shown, StandaloneImage, ViewerFile, ViewerMode } from "./viewer.js";

/** What the list shows: what this session made, everything on the machine, or what git sees as changed. */
export type FilesLens = "session" | "browse" | "changes";
export const lenses: readonly FilesLens[] = ["session", "browse", "changes"];
export type FilesView = "list" | "viewer";
/** Next and previous follow the list a file was chosen from, or the conversation it was opened from. */
export type StepsThrough = "list" | "conversation";

/** One place in the panel, as an entry of the browser's history holds it. */
export type FilesPlace = {
  lens: FilesLens;
  view: FilesView;
  from: StepsThrough;
  file?: ViewerFile;
  mode?: ViewerMode;
  /** A pasted image, by its id in `createImageRegistry`. */
  image?: string;
  commit?: GitCommit;
  repo?: string;
};

const historyKey = "piWebArtifactView";

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Images that have no file. The browser limits the size of a history entry, so an entry holds an id and not the image. */
export function createImageRegistry(limit = 32) {
  const images = new Map<string, StandaloneImage>();
  // An entry from before a reload must not match an image from after it.
  const prefix = `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  let next = 0;
  return {
    idOf(image: StandaloneImage) {
      for (const [id, known] of images) if (known.src === image.src && known.name === image.name) return id;
      const id = `${prefix}-${(++next).toString(36)}`;
      images.set(id, image);
      if (images.size > limit) images.delete(images.keys().next().value!);
      return id;
    },
    get: (id: string) => images.get(id),
  };
}
export type ImageRegistry = ReturnType<typeof createImageRegistry>;

export function placeOf(where: Pick<FilesPlace, "lens" | "view" | "from">, shown: Shown | undefined, images: ImageRegistry): FilesPlace {
  if (shown?.kind === "file") {
    const { name, path, url, change } = shown.file;
    return { ...where, file: { name, path, url, change }, mode: shown.mode };
  }
  if (shown?.kind === "image") return { ...where, image: images.idOf(shown.image) };
  if (shown?.kind === "commit") return { ...where, commit: shown.details.commit, repo: shown.details.repo };
  return where;
}

export function withPlace(state: unknown, place: FilesPlace) {
  const { image, ...rest } = place;
  return { ...record(state), [historyKey]: { ...rest, ...(image ? { id: image } : {}) } };
}

/** The place in a history entry. Entries can come from an older version of pi-web, so nothing in them is taken for granted. */
export function readPlace(entry: unknown): FilesPlace | undefined {
  const state = record(record(entry)[historyKey]);
  if (!lenses.includes(state.lens as FilesLens) || state.view !== "list" && state.view !== "viewer") return undefined;
  const file = record(state.file);
  const url = typeof file.url === "string" && /^\/api\/(?:artifacts|session-artifacts)\//.test(file.url) ? file.url : undefined;
  const path = typeof file.path === "string" ? file.path : undefined;
  return {
    lens: state.lens as FilesLens, view: state.view, from: state.from === "conversation" ? "conversation" : "list",
    ...(typeof file.name === "string" && (url || path) ? { file: { name: file.name, path, url, change: file.change as ViewerFile["change"] }, mode: state.mode as ViewerMode } : {}),
    ...(typeof state.id === "string" ? { image: state.id } : {}),
    ...(typeof record(state.commit).hash === "string" ? { commit: state.commit as GitCommit, repo: typeof state.repo === "string" ? state.repo : undefined } : {}),
  };
}

export function sameFile(shown: Shown | undefined, place: FilesPlace) {
  return shown?.kind === "file" && shown.mode === place.mode && shown.file.name === place.file?.name && shown.file.path === place.file.path && shown.file.url === place.file.url;
}
