import type { HarnessCapabilitiesDto, SessionSnapshotDto } from '@ashwin-pc/pi-web/harnesses';
const deferred = {
  status: 'deferred' as const,
  reason: 'Native discovery and unrestricted history replay are not supported',
};
const coldOpen = {
  status: 'deferred' as const,
  reason:
    'Only verified text and supported tool history can reopen. Some interrupted sessions cannot be recovered.',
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
    approvalModes: true,
    executionPhases: true,
    cwdChange: false,
    historyRemoval: 'binding',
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

export function initialSnapshot(cwd: string, sessionId: string, harnessId: string): SessionSnapshotDto {
  return {
    cwd: cwd,
    sessionId: sessionId,
    sessionTitle: 'Antigravity session',
    harnessId: harnessId,
    nativeSession: {
      harnessId: harnessId,
      persistence: 'persistent',
      status: 'live-only',
    },
    phase: 'starting',
    activity: 'idle',
    pendingInteractions: [],
    capabilities: capabilities(harnessId),
    isStreaming: false,
    outputStreaming: false,
    isRetrying: false,
    isCompacting: false,
    stats: {
      userMessages: 0,
      assistantMessages: 0,
      toolResults: 0,
      totalMessages: 0,
    },
  };
}
