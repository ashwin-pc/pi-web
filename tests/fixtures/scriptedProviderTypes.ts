import { type ExtensionAPI, type ProviderConfig } from "@earendil-works/pi-coding-agent";
export type ScriptedRegistrationAPI = Pick<
  ExtensionAPI,
  "registerTool" | "on" | "setActiveTools" | "getActiveTools" | "getSessionName"
> &
  Partial<
    Pick<
      ExtensionAPI,
      "getAllTools" | "getCommands" | "setSessionName" | "setThinkingLevel" | "getThinkingLevel"
    >
  > & {
    registerProvider(name: string, config: ProviderConfig): void;
  };
