import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// GHSA-p4f5-76q4-ffq7 / CVE-2026-140097 (CISA KEV): code injection through
// Vite's __vite-browser-external and __vite-optional-peer-dep virtual modules.
// Affected ranges from the upstream advisory (published 2026-11-10).
const affected: Record<string, Array<[string, string]>> = {
  vite: [["4.0.0", "6.4.5"], ["7.0.0", "7.3.7"], ["8.0.0", "8.1.6"], ["8.2.0", "8.2.4"], ["8.3.0", "8.3.6"]],
  "vite-plus": [["0.0.0", "1.5.0"]],
};

function parts(version: string): number[] {
  return version.split("-")[0].split(".").map(Number);
}
function compare(a: string, b: string): number {
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  // A prerelease of the first patched version is still unpatched.
  return (a.includes("-") ? -1 : 0) - (b.includes("-") ? -1 : 0);
}

const lockfiles = ["package-lock.json", "examples/pi-web-extensions/wavy/package-lock.json"];

describe("dependency advisories", () => {
  for (const lockfile of lockfiles) {
    it(`${lockfile} contains no Vite affected by CVE-2026-140097`, () => {
      const packages = JSON.parse(readFileSync(new URL(`../${lockfile}`, import.meta.url), "utf8")).packages as Record<string, { version?: string }>;
      const found: string[] = [];
      for (const [path, entry] of Object.entries(packages)) {
        const name = path.split("node_modules/").pop()!;
        const ranges = affected[name];
        if (!ranges || !entry.version) continue;
        found.push(`${path}@${entry.version}`);
        const vulnerable = ranges.some(([low, high]) => compare(entry.version!, low) >= 0 && compare(entry.version!, high) <= 0);
        expect(vulnerable, `${path}@${entry.version}`).toBe(false);
      }
      expect(found.length).toBeGreaterThan(0);
    });
  }

  it("classifies the advisory boundaries correctly", () => {
    const isAffected = (version: string) => affected.vite.some(([low, high]) => compare(version, low) >= 0 && compare(version, high) <= 0);
    for (const version of ["7.3.2", "7.3.7", "8.2.1", "8.2.4", "8.3.6", "6.4.5", "8.1.6"]) expect(isAffected(version), version).toBe(true);
    for (const version of ["7.3.8", "8.2.5", "8.2.6", "8.3.7", "8.4.4", "6.4.6", "8.1.7", "3.2.0"]) expect(isAffected(version), version).toBe(false);
  });
});
