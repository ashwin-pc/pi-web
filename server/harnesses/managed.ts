import type { Harness, SessionAdapter } from './index.js';
import { HarnessRegistry, projectNativeCapabilities } from '../session/harnessRegistry.js';
import { SessionServiceError } from '../session/errors.js';

/** Lift a per-session driver into the same service used by an existing session
 * store. All managed drivers share a single writer and admission scheduler. */
export function managedHarness(adapter: SessionAdapter, registry: HarnessRegistry, globalCwd: () => string): Harness {
  const { id, capabilities } = adapter.harness;
  return {
    descriptor: { ...adapter.harness, capabilities: projectNativeCapabilities(capabilities), deferred: true },
    start: () => registry.initialDraft(id, globalCwd()),
    create: (previousId, cwd = globalCwd(), deferred) => deferred
      ? registry.createDraft(id, cwd, previousId) : registry.create(id, cwd),
    identity: async session => registry.identity(session),
    open: session => registry.open(session),
    state: session => registry.state(session),
    messages: async (session, scope) => {
      if (scope) throw new SessionServiceError('Branch history is unsupported', 501);
      return registry.messages(session);
    },
    notices: async () => [],
    commands: async () => [],
    models: session => registry.models(session),
    setModel: (...args) => registry.setModel(...args),
    setApprovalMode: (...args) => registry.setApprovalMode(...args),
    prompt: (session, input) => registry.prompt(session, input),
    abort: async (session, waitFor, expected) => {
      if (waitFor) throw new SessionServiceError('Wait for idle is not supported; observe completion', 501);
      return registry.stop(session, expected);
    },
    interactions: async session => {
      const { sessionFile } = registry.identity(session);
      return (await registry.interactions(session)).map(request => ({ ...request, sessionFile }));
    },
    respondInteraction: response => registry.respond(response),
    rename: (session, name) => registry.rename(session, name),
    delete: async session => {
      if (!registry.isDraft(session)) throw new SessionServiceError('Native history removal is not supported', 501);
      return registry.discardDraft(session);
    },
    list: async () => registry.list().filter(row => row.harnessId === id),
  };
}
