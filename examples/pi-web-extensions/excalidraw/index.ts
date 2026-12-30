import type { PiWebExtensionAPI } from "@ashwin-pc/pi-web/extensions";
import { excalidrawPreview } from "./preview.js";
import { registerExcalidrawTool } from "./tool.js";

const PREVIEW_KEY = "excalidraw.preview";

/**
 * Excalidraw for pi-web.
 *
 * - The `excalidraw` tool lets pi create, read and update diagrams stored as
 *   `.excalidraw` artifacts.
 * - An artifact preview shows any `.excalidraw` artifact in chat as a
 *   read-only Excalidraw canvas: pan, zoom and theme, but no editing. Only
 *   pi changes a diagram. Editing waits for proper app support in pi-web.
 */
export default function excalidraw(pi: PiWebExtensionAPI) {
  registerExcalidrawTool(pi);

  const register = (ctx: any) => {
    const web = ctx.ui?.web;
    const caps = web?.capabilities;
    if (!web || typeof web.contribute !== "function" || !caps?.slots?.includes("artifact-preview") || !caps?.kinds?.includes("rendered")) return;
    // Bind previews to the registering session's workspace, not a later switch.
    const cwd = ctx.cwd;
    web.contribute(PREVIEW_KEY, excalidrawPreview(() => cwd));
  };
  pi.on("session_start", (_event, ctx) => register(ctx));
  pi.on("session_shutdown", (_event, ctx) => {
    if (typeof ctx.ui?.web?.contribute === "function") ctx.ui.web.contribute(PREVIEW_KEY, undefined);
  });
}
