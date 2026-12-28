export type SceneMode = "lake" | "plain" | "photo";
export interface SceneSettings {
  version: 1;
  night: string;
  mountains: string;
  haze: string;
  horizon: string;
  firelight: string;
  stars: number;
  mist: number;
  embers: number;
  ripples: number;
  reflection: number;
  dim: number;
  motion: boolean;
  mascot: boolean;
  keepInChat: boolean;
}
export const defaults: Readonly<SceneSettings> = Object.freeze({
  version: 1,
  night: "#08132a",
  mountains: "#2e4367",
  haze: "#a396b0",
  horizon: "#ffb379",
  firelight: "#ff9e37",
  stars: 63,
  mist: 47,
  embers: 40,
  ripples: 46,
  reflection: 83,
  dim: 5,
  motion: true,
  mascot: true,
  keepInChat: true,
});
export function parseScene(text: string, base: Readonly<SceneSettings> = defaults): SceneSettings {
  if (typeof text !== "string" || text.length > 4096) throw Error("Use a scene file of at most 4,096 characters.");
  let source: unknown;
  try {
    source = JSON.parse(text.trim());
  } catch {
    throw Error("Paste just the settings JSON, or choose a .json file.");
  }
  if (
    !source ||
    Array.isArray(source) ||
    typeof source !== "object" ||
    !("version" in source) ||
    source.version !== 1 ||
    Object.keys(source).length < 2
  )
    throw Error('Expected Stillwater settings with "version": 1.');
  const result = { ...base };
  for (const [key, value] of Object.entries(source)) {
    if (!Object.hasOwn(defaults, key)) throw Error("Unknown setting: " + key.slice(0, 32));
    if (key === "version") continue;
    const field = key as keyof SceneSettings;
    switch (typeof defaults[field]) {
      case "boolean":
        if (typeof value !== "boolean") throw Error(key + " must be true or false.");
        break;
      case "string":
        if (typeof value !== "string" || !/^#[0-9a-fA-F]{6}$/.test(value))
          throw Error(key + " needs a color like #ffae50.");
        break;
      case "number":
        if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 100)
          throw Error(key + " must be a whole number from 0 to 100.");
        break;
    }
    Object.assign(result, { [key]: value });
  }
  return result;
}
export function brief(settings: SceneSettings): string {
  return (
    `Customize my Stillwater mountain lake. Ask what I want to change if I haven't said. Return only a JSON object or a file named scene.json. Keep version 1 and the same keys. Colors use #RRGGBB. Stars, mist, embers, ripples, reflection and dim are integers 0–100. Motion, mascot and keepInChat are booleans. Keep the flame the brightest point. No code, links or markdown. Current settings:\n` +
    JSON.stringify(settings, null, 2)
  );
}
export const STORAGE_KEY = "pi-web.stillwater.v1";
type SettingsStorage = Pick<Storage, "getItem" | "setItem">;
function browserStorage(): SettingsStorage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}
/** Photos are memory-only. A saved photo selection restores the built-in lake on reload. */
export function loadSettings(storage = browserStorage()): { style: SceneSettings; mode: SceneMode } {
  try {
    const text = storage?.getItem(STORAGE_KEY);
    if (text && text.length <= 8192) {
      const record = JSON.parse(text);
      if (record?.version === 1 && (record.mode === "lake" || record.mode === "plain"))
        return { style: parseScene(JSON.stringify(record.style)), mode: record.mode };
    }
  } catch {
    /* Disabled, malformed, or obsolete storage uses defaults. */
  }
  return { style: { ...defaults }, mode: "lake" };
}
export function saveSettings(style: SceneSettings, mode: SceneMode, storage = browserStorage()): boolean {
  try {
    if (!storage) return false;
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ version: 1, style: parseScene(JSON.stringify(style)), mode: mode === "photo" ? "lake" : mode }),
    );
    return true;
  } catch {
    return false;
  }
}
