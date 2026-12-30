import type { HarnessCapabilitiesDto } from "@ashwin-pc/pi-web/harnesses";
const deferred = {
  status: "deferred" as const,
  reason: "Native discovery and unrestricted history replay are not supported",
};
const coldOpen = {
  status: "deferred" as const,
  reason:
    "Only verified text and supported tool history can reopen. Some interrupted sessions cannot be recovered.",
};
export function capabilities(id: string): HarnessCapabilitiesDto {
  return {
    harness: id,
    queue: false,
    steering: false,
    followUp: false,
    thinkingLevel: false,
    tree: false,
    compaction: false,
    retry: false,
    bash: false,
    extensions: false,
    interactions: true,
    executionPhases: true,
    cwdChange: false,
    historyRemoval: "binding",
    models: false,
    context: false,
    attachments: false,
    historyFork: false,
    lifecycle: {
      discovery: { ...deferred },
      coldOpen: { ...coldOpen },
      completeHistory: { ...deferred },
    },
  };
}
