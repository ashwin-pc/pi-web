import type { PiWebExtensionAPI } from "@ashwin-pc/pi-web/extensions";
import { gcodeContribution } from "./gcode.js";
import { stlContribution } from "./stl.js";
import { registerModelingTool } from "./tools.js";
import { slicingArtifactAction } from "./slicing/tools.js";

const GCODE_KEY = "gcode-viewer.preview";
const STL_KEY = "stl-viewer.preview";
const SLICE_KEY = "3d-modeling.slice";

export default function modelingViewers(pi: PiWebExtensionAPI) {
  registerModelingTool(pi);
  let cwd = "";
  const register = (ctx: any) => {
    cwd = ctx.cwd;
    const web = ctx.ui?.web;
    const caps = web?.capabilities;
    if (!web || typeof web.contribute !== "function" || !caps?.slots?.includes("artifact-preview") || !caps?.kinds?.includes("rendered")) return;
    web.contribute(GCODE_KEY, gcodeContribution(() => cwd));
    web.contribute(STL_KEY, stlContribution(() => cwd));
    // Capture the registering session's trusted workspace, not a process cwd or
    // a mutable value from a later session switch.
    const assemblyCwd = ctx.cwd;
    web.contribute("assembly-viewer.preview", stlContribution(() => assemblyCwd, true));
    if (caps.slots.includes("artifact-action")) web.contribute(SLICE_KEY, { slot: "artifact-action", kind: "rendered", ...slicingArtifactAction(pi, () => cwd) });
  };
  pi.on("session_start", (_event, ctx) => register(ctx));
  pi.on("session_before_switch", (_event, ctx) => register(ctx));
  pi.on("session_shutdown", (_event, ctx) => {
    if (typeof ctx.ui?.web?.contribute === "function") {
      ctx.ui.web.contribute(GCODE_KEY, undefined);
      ctx.ui.web.contribute(STL_KEY, undefined);
      ctx.ui.web.contribute("assembly-viewer.preview", undefined);
      ctx.ui.web.contribute(SLICE_KEY, undefined);
    }
    cwd = "";
  });
}
