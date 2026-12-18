/** Keep signed-in device names and live realtime client names consistent. */
export function deviceName(agent?: string) {
  if (!agent) return "Unknown browser";
  const device = /iPhone/i.test(agent) ? "iPhone" : /iPad/i.test(agent) ? "iPad" : /Android/i.test(agent) ? "Android" : /Macintosh|Mac OS/i.test(agent) ? "Mac" : /Windows/i.test(agent) ? "Windows" : /Linux/i.test(agent) ? "Linux" : "Device";
  const browser = /Edg\//.test(agent) ? "Edge" : /Firefox|FxiOS/.test(agent) ? "Firefox" : /Chrome|CriOS/.test(agent) ? "Chrome" : /Safari/.test(agent) ? "Safari" : "Browser";
  return `${device} · ${browser}`;
}

export type DeviceKind = "laptop" | "smartphone" | "tablet";

/** The shape of device a browser most likely runs on, for its icon. */
export function deviceKind(agent?: string): DeviceKind {
  if (!agent) return "laptop";
  if (/iPad|Tablet/i.test(agent) || (/Android/i.test(agent) && !/Mobile/i.test(agent))) return "tablet";
  if (/iPhone|Android|Mobile/i.test(agent)) return "smartphone";
  return "laptop";
}
