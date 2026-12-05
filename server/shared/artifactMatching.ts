export type ArtifactFilter = { kinds?: unknown; extensions?: unknown };

export const artifactKinds = ["image", "markdown", "html", "video", "audio", "pdf", "file"] as const;
const validKinds = new Set<string>(artifactKinds);

// Undefined means unrestricted; an explicitly empty or invalid restriction matches
// nothing. Never erase a restriction into an unrestricted filter.
function normalizeList(value: unknown, clean: (item: unknown) => string | undefined, limit: number): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) return [];
  return [...new Set(value.flatMap(item => {
    const normalized = clean(item);
    return normalized === undefined ? [] : [normalized];
  }))].slice(0, limit);
}

export function normalizeArtifactFilter(filter: ArtifactFilter) {
  return {
    kinds: normalizeList(filter.kinds, item => typeof item === "string" && validKinds.has(item) ? item : undefined, artifactKinds.length),
    extensions: normalizeList(filter.extensions, item => {
      if (typeof item !== "string") return undefined;
      const extension = item.trim().toLowerCase();
      return extension.length <= 30 && /^\.[a-z0-9]+(?:\.[a-z0-9]+)*$/.test(extension) ? extension : undefined;
    }, 20),
  };
}

export function artifactFilterCanMatch(filter: ArtifactFilter): boolean {
  const normalized = normalizeArtifactFilter(filter);
  return normalized.kinds?.length !== 0 && normalized.extensions?.length !== 0;
}

export function artifactMatches(filter: ArtifactFilter, artifact: { name: string; kind: string }): boolean {
  const { kinds, extensions } = normalizeArtifactFilter(filter);
  return (kinds === undefined || kinds.includes(artifact.kind))
    && (extensions === undefined || extensions.some(extension => artifact.name.toLowerCase().endsWith(extension)));
}
