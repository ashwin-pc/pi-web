import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  PROVIDER,
  ScriptedControl,
  scriptedProviderMetadataConfig,
} from "./scriptedProviderControl.js";
import { registerScriptedSessionEvents } from "./scriptedProviderSessionEvents.js";
import { makeScriptedStream } from "./scriptedProviderStream.js";
import { registerScriptedToolEvents } from "./scriptedProviderToolEvents.js";
import { registerScriptedTools } from "./scriptedProviderTools.js";
import type { ScriptedRegistrationAPI } from "./scriptedProviderTypes.js";
export * from "./scriptedProviderContexts.js";
export { fixtureInputGuard, observeNativeInputRefusal } from "./scriptedProviderInput.js";
export { makeScriptedStream } from "./scriptedProviderStream.js";
export type { ScriptedRegistrationAPI } from "./scriptedProviderTypes.js";
export function registerScriptedProvider(
  pi: ScriptedRegistrationAPI,
  control: ScriptedControl,
): void {
  pi.registerProvider(PROVIDER, {
    ...scriptedProviderMetadataConfig(),
    streamSimple: makeScriptedStream(control),
  });
  registerScriptedTools(pi, control);
  registerScriptedSessionEvents(pi, control);
  registerScriptedToolEvents(pi, control);
}

const controlSlot = Symbol.for("pi-web.scripted-control");
type FixtureHost = { [controlSlot]?: ScriptedControl };
export function createScriptedControlLookup(host: object): () => ScriptedControl {
  return () => {
    if (process.env.PI_WEB_SCRIPTED_PROVIDER !== "owned-fixture-v1")
      throw new Error("Fixture opt-in missing");
    const root = process.env.PI_WEB_SCRIPTED_ROOT;
    const nonce = process.env.PI_WEB_SCRIPTED_NONCE;
    if (!root || !nonce) throw new Error("Fixture journal environment missing");
    const previous = (host as FixtureHost)[controlSlot];
    if (previous) {
      if (previous.root !== root || previous.nonce !== nonce)
        throw new Error("Fixture environment changed");
      return previous;
    }
    const owner = new ScriptedControl(root, nonce);
    (host as FixtureHost)[controlSlot] = owner;
    return owner;
  };
}
const lookup = createScriptedControlLookup(globalThis);
export function scriptedControlFromEnvironment(): ScriptedControl {
  return lookup();
}

export default function scriptedModelProvider(pi: ExtensionAPI): void {
  registerScriptedProvider(pi, scriptedControlFromEnvironment());
}
