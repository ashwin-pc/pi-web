export type FileKind = "image" | "html" | "markdown" | "video" | "audio" | "pdf" | "file";

export const artifactRootPath = ".pi/web/artifacts";

export function fileKind(path: string): FileKind {
  const lower = path.toLowerCase();
  if (/\.(?:png|jpe?g|gif|webp|svg|bmp)$/.test(lower)) return "image";
  if (/\.(?:html?|xhtml)$/.test(lower)) return "html";
  if (/\.(?:md|markdown)$/.test(lower)) return "markdown";
  if (/\.(?:mp4|webm|mov|ogv)$/.test(lower)) return "video";
  if (/\.(?:mp3|m4a|wav|ogg|opus|flac)$/.test(lower)) return "audio";
  if (lower.endsWith(".pdf")) return "pdf";
  return "file";
}

/** Whether the file can be read as text. An SVG is both an image and text. */
export function hasSource(path: string) {
  return path.toLowerCase().endsWith(".svg") || !["image", "video", "audio", "pdf"].includes(fileKind(path));
}

const mimeTypes: Record<string, string> = {
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", ogv: "video/ogg",
  mp3: "audio/mpeg", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", opus: "audio/ogg", flac: "audio/flac",
};
export function mediaMimeType(path: string) {
  return mimeTypes[fileExtension(path)] || "application/octet-stream";
}

export function fileExtension(name: string) {
  const base = baseName(name);
  return base.lastIndexOf(".") > 0 ? base.slice(base.lastIndexOf(".") + 1).toLowerCase() : "";
}

export function formatFileSize(size?: number) {
  if (!Number.isFinite(size)) return "";
  const bytes = Number(size);
  if (bytes < 1_024) return `${bytes} B`;
  if (bytes < 1_024 * 1_024) return `${Math.round(bytes / 1_024)} KB`;
  return `${(bytes / 1_024 / 1_024).toFixed(bytes < 10 * 1_024 * 1_024 ? 1 : 0)} MB`;
}

export function shortAge(value?: string, now = Date.now()) {
  const time = value ? Date.parse(value) : Number.NaN;
  if (!Number.isFinite(time)) return "";
  const minutes = Math.max(0, Math.floor((now - time) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h`;
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / 60 / 24)}d`;
  return new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", ...(now - time > 300 * 86_400_000 ? { year: "numeric" } : {}) }).format(time);
}

// Paths. The server sends absolute paths with "/", so no platform rules are needed here.
export function baseName(path: string) { return path.split("/").filter(Boolean).at(-1) || path || "/"; }
export function parentPath(path: string) {
  const parts = path.split("/").filter(Boolean).slice(0, -1).join("/");
  return path.startsWith("/") ? `/${parts}` : parts;
}
export function joinPath(directory: string, name: string) { return !directory ? name : directory.endsWith("/") ? `${directory}${name}` : `${directory}/${name}`; }
export function isWithin(directory: string, path: string) {
  return !directory || path === directory || path.startsWith(directory.endsWith("/") ? directory : `${directory}/`);
}
/** The path below `directory`, or the whole path when it is somewhere else. */
export function relativePath(directory: string, path: string) {
  if (!directory || !isWithin(directory, path)) return path;
  return path === directory ? "." : path.slice(directory.endsWith("/") ? directory.length : directory.length + 1);
}
