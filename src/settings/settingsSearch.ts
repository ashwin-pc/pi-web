/** Search destinations are actions, so status items can join settings without pretending to be forms. */
export type SettingsSearchResult = {
  id: string;
  kind: "setting" | "status";
  label: string;
  location: string;
  keywords?: string;
  activate: () => void;
};

/** A composite control resolves fields that are not mounted until an item opens. */
export type SettingsSearchFieldTarget = HTMLElement & {
  resolveSettingsSearchField?: (key: string) => HTMLElement;
};

export function normalizedSearchText(value: string): string {
  return value.toLocaleLowerCase().replace(/\s+/g, " ").trim();
}

export function matchSettingsResults(results: SettingsSearchResult[], query: string): SettingsSearchResult[] {
  const words = normalizedSearchText(query).split(" ").filter(Boolean);
  if (!words.length) return [];
  return results.filter(result => {
    const text = normalizedSearchText(`${result.label} ${result.location} ${result.keywords || ""}`);
    return words.every(word => text.includes(word));
  });
}
