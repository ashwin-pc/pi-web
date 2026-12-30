import type { SessionAdapter } from './index.js';
import type { Provider } from './provider.js';
import type { HarnessRegistry } from '../session/harnessRegistry.js';
import { projectNativeCapabilities } from '../session/nativeCapabilities.js';
import { ArtifactMentions } from '../session/sessionArtifacts.js';
import { SessionServiceError } from '../session/errors.js';

/** Host-assigned IDs share one ledger, one writer and one admission scheduler. */
export function bindDriver(
  adapter: SessionAdapter,
  registry: HarnessRegistry,
  globalCwd: () => string,
  noSession: boolean,
): Provider {
  const { id, capabilities } = adapter.harness;
  return {
    harness: {
      ...adapter.harness,
      capabilities: projectNativeCapabilities(capabilities),
      ...(noSession
        ? {
            enabled: false,
            available: false,
            unavailableReason:
              'This harness needs persisted session identity; no-session mode is unsupported.',
          }
        : {}),
    },
    drafts: registry,
    start: () => registry.initialDraft(id, globalCwd()),
    create: (previousId, cwd = globalCwd(), deferred) =>
      deferred ? registry.createDraft(id, cwd, previousId) : registry.create(id, cwd),
    identity: async (session) => registry.identity(session),
    open: (session) => registry.open(session),
    state: (session) => registry.state(session),
    view: (session) => registry.view(session),
    runtime: (session) => registry.runtime(session),
    settlementRuntime: (session) => registry.settlementRuntime(session),
    artifactMentions: async (session, cwd) => {
      // A Files read may consult a live owner, never launch a provider.
      const found = new ArtifactMentions(cwd);
      for (const message of await registry.messages(session, true)) {
        if (message.role !== 'user' && message.role !== 'assistant') continue;
        found.add({
          type: 'message',
          id: message.entryId,
          timestamp: message.timestamp,
          message: {
            role: message.role,
            content: [
              { type: 'text', text: message.text || '' },
              ...(message.role === 'assistant'
                ? (message.toolCalls || []).map((tool) => ({ type: 'toolCall', arguments: tool.args }))
                : []),
            ],
          },
        });
      }
      return found;
    },
    messages: async (session, scope) => {
      if (scope) throw new SessionServiceError('Branch history is unsupported', 501);
      return registry.messages(session);
    },
    notices: async () => [],
    commands: async () => [],
    models: (session) => registry.models(session),
    setModel: (...args) => registry.setModel(...args),
    setApprovalMode: (...args) => registry.setApprovalMode(...args),
    prompt: (session, input) => registry.prompt(session, input),
    abort: async (session, waitFor, expected) => {
      if (waitFor) throw new SessionServiceError('Wait for idle is not supported; observe completion', 501);
      return registry.stop(session, expected);
    },
    interactions: async (session) => {
      const { sessionFile } = registry.identity(session);
      return (await registry.interactions(session)).map((request) => ({ ...request, sessionFile }));
    },
    respondInteraction: (response) => registry.respond(response),
    rename: (session, name) => registry.rename(session, name),
    delete: async (session) => {
      if (!registry.isDraft(session))
        throw new SessionServiceError('Native history removal is not supported', 501);
      return registry.discardDraft(session);
    },
    list: async () => registry.list().filter((row) => row.harnessId === id),
  };
}
