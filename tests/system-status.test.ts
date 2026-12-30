import { describe, expect, it } from "vitest";
import { shouldDismissStatusDrag, systemStatusDestination } from "../src/settings/systemStatus.js";

describe("System status destinations", () => {
  it.each([
    ["overview", "server"], ["server", "server"], ["extension-health", "extensions"],
    ["extensions", "extensions"], ["connection", "connection"], ["devices", "devices"], ["diagnostics", "diagnostics"],
  ])("routes %s to %s", (page, item) => expect(systemStatusDestination(page)).toBe(item));
  it("does not invent a status item for settings or unknown pages", () => {
    for (const page of [undefined, "security", "access", "appearance", "unknown", "toString", "__proto__"]) expect(systemStatusDestination(page)).toBeUndefined();
  });
});

describe("System status drag dismissal", () => {
  it("requires a downward drag of at least 80 pixels", () => {
    for (const distance of [-100, 0, 30, 79]) expect(shouldDismissStatusDrag(distance, false)).toBe(false);
    for (const distance of [80, 200]) expect(shouldDismissStatusDrag(distance, false)).toBe(true);
  });
  it("never dismisses on a cancelled pointer", () => {
    for (const distance of [0, 79, 80, 200]) expect(shouldDismissStatusDrag(distance, true)).toBe(false);
  });
});
