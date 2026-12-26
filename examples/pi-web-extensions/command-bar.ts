/**
 * Opt-in command bar for the installed desktop app.
 *
 * When pi-web runs as an installed Chrome or Edge app with its title bar
 * hidden (Window Controls Overlay), it adds a title bar row above the app.
 * This extension puts a search box in the centre of that row. A click, or
 * Ctrl/Cmd+K, opens pi-web's command palette in the box's place. The box shows
 * nowhere else: a browser tab or a phone has no title bar row, and Ctrl/Cmd+K
 * opens the palette in the middle of the window as usual.
 *
 * Install it for every workspace:
 *   ln -s "$(pwd)/examples/pi-web-extensions/command-bar.ts" ~/.pi/web/extensions/command-bar.ts
 */
import type { PiWebExtensionAPI } from "@ashwin-pc/pi-web/extensions";

export const COMMAND_BAR_KEY = "command-bar.search";

export default function commandBarExtension(pi: PiWebExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    const capabilities = ctx.ui.web?.capabilities;
    // Older hosts have no title bar slot, or cannot open the palette from it.
    if (!capabilities?.slots.includes("title-bar") || !capabilities.effects.includes("open-command-palette")) return;
    ctx.ui.web.contribute(COMMAND_BAR_KEY, {
      slot: "title-bar",
      kind: "static",
      title: "Search actions and sessions",
      view: { type: "search", text: "Search actions and sessions" },
      effect: { type: "open-command-palette" },
    });
  });
}
