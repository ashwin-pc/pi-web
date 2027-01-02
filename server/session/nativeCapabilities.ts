import type { SessionSnapshotDto } from './native/dto.js';

export function projectNativeCapabilities(capabilities: SessionSnapshotDto['capabilities']) {
  const { historyRemoval: _unsupported, ...supported } = capabilities;
  return {
    ...supported,
    modelScopedThinking: true,
    queue: true,
    followUp: true,
    steering: false,
    attachments: false,
    context: false,
    interactionChoices: true,
  };
}
