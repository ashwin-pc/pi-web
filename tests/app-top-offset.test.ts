import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/*
 * pi-web can put something above the app: the installed app's title bar row.
 * Its height is --app-top (src/styles/base.css), and 0 everywhere else. A
 * surface that is pinned to the top of the window, or sized by the window's
 * height, has to start from it, or it ends up under that row. This test reads
 * the stylesheets so that a new surface cannot forget.
 */

/** Rules that are allowed to ignore --app-top, and why. */
const allowed: Record<string, string> = {
  ":root": "defines --app-height's starting value, which a script replaces",
  ".quoteReplyLayer": "an invisible layer; what it holds is placed in window coordinates",
  ".webPanelDragGhost": "follows the pointer by transform from the window's corner",
  "html.windowControlsOverlay .titleBar": "the title bar row is what --app-top makes room for",
  ".commandPalette.commandPalette--anchored": "opens in the title bar row itself, placed in window coordinates",
  ".commandPalette--anchored .commandPaletteList": "sized from where the palette was placed in the window",
};

function stylesheets(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? stylesheets(path) : path.endsWith(".css") ? [path] : [];
  });
}

/** Every rule of a stylesheet as its selector and declarations; at-rules are looked into, not listed. */
function rules(css: string) {
  const found: Array<{ selector: string; declarations: string[] }> = [];
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = match[1].trim().replace(/\s+/g, " ");
    if (selector.startsWith("@")) continue;
    found.push({ selector, declarations: match[2].split(";").map((declaration) => declaration.trim()).filter(Boolean) });
  }
  return found;
}

describe("the app's top offset", () => {
  const problems: string[] = [];
  for (const path of stylesheets("src")) {
    for (const { selector, declarations } of rules(readFileSync(path, "utf8"))) {
      if (selector in allowed) continue;
      const fixed = declarations.some((declaration) => /^position:\s*fixed\b/.test(declaration));
      for (const declaration of declarations) {
        const usesOffset = declaration.includes("var(--app-top)");
        // Pinned to the window's top edge: `top: 0`, or an `inset` whose first value is 0.
        if (fixed && /^(top|inset):\s*0(px)?\b/.test(declaration) && !usesOffset) problems.push(`${path}: ${selector} { ${declaration} }`);
        // Sized by the whole window's height.
        if (/\b100d?vh\b/.test(declaration) && !usesOffset) problems.push(`${path}: ${selector} { ${declaration} }`);
      }
    }
  }

  it("is where every window-pinned or window-sized surface starts from", () => {
    // To fix an entry: use `top: var(--app-top)` or `inset: var(--app-top) 0 0`,
    // and `calc(100dvh - var(--app-top))`. If the surface really must ignore
    // the offset, add it to `allowed` above with the reason.
    expect(problems).toEqual([]);
  });

  it("is zero unless something is above the app", () => {
    expect(readFileSync("src/styles/base.css", "utf8")).toMatch(/--app-top:\s*0px;/);
    expect(readFileSync("src/styles/windowControlsOverlay.css", "utf8")).toMatch(/html\.windowControlsOverlay\s*\{\s*--app-top:\s*var\(--wco-height\);/);
  });
});
