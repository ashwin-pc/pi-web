export type ExtensionInventoryStatus = {
  /** Absent when talking to a server predating the loaded-extension inventory. */
  loadedExtensions?: Array<{ path: string }>;
  errors: Array<{ path: string; error: string }>;
  runtimeErrors?: Array<{ path: string }>;
};

export function extensionDisplayName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  const name = (parts.at(-1) || path).replace(/\.[cm]?[jt]sx?$/, "");
  return name === "index" ? parts.at(-2) || name : name;
}

/** Only exact file paths establish identity. Schema ids are not extension paths. */
export function extensionInventoryRows(status: ExtensionInventoryStatus) {
  const runtimePaths = new Set(status.runtimeErrors?.map(error => error.path));
  const rows = new Map<string, { path: string; name: string; state: string }>();
  for (const { path } of status.loadedExtensions || []) {
    rows.set(path, { path, name: extensionDisplayName(path), state: runtimePaths.has(path) ? "Runtime error" : "Loaded" });
  }
  for (const { path } of status.errors) {
    rows.set(path, { path, name: extensionDisplayName(path), state: "Failed to load" });
  }
  return [...rows.values()];
}
