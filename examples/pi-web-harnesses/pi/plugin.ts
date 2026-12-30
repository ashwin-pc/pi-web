import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { resolveBundledExtensionPaths, resolveGlobalPiWebExtensionPaths } from '../../../server/extensions.js';
import { WorkspaceExtensionTrust } from '../../../server/extensions/workspaceTrust.js';
import { LocalSessionService } from '../../../server/session/service.js';
import type { Harness } from '@ashwin-pc/pi-web/harnesses';
import type { StoreHost } from '../../../server/harnesses/load.js';

/** Preserve the original SDK store, including its IDs, live leases, extensions
 * and JSONL history. Only this plugin initializes the SDK and its settings. */
class PiHarness extends LocalSessionService implements Harness {
  readonly descriptor = {
    id: 'pi', name: 'Pi', enabled: true, available: true, deferred: false,
    capabilities: { harness: 'pi', models: true, attachments: true, queue: true, steering: true, followUp: true,
      thinkingLevel: true, tree: true, compaction: true, retry: true, bash: true, extensions: true, interactions: true, interactionChoices: true },
  };
  start() { return this.initialize(); }
  async identity(id: string) {
    const session = await this.require(id);
    return { sessionId: session.sessionId, sessionFile: session.sessionFile, cwd: this.cwdForSession(session) };
  }
}

export default async function pi(host: StoreHost): Promise<Harness> {
  const { appDir, agentDir } = host.dependencies;
  const bundled = resolveBundledExtensionPaths({ bundledExtensionsDir: join(appDir, '.pi', 'extensions') });
  const trust = new WorkspaceExtensionTrust(agentDir, bundled);
  const modelRuntime = await ModelRuntime.create();
  if (modelRuntime.getError()) console.warn(`[models] ${modelRuntime.getError()}`);
  const sessions = new PiHarness({
    ...host.dependencies,
    modelRuntime,
    additionalExtensionPaths: (cwd, trusted) => [
      ...bundled, ...resolveGlobalPiWebExtensionPaths(), ...trust.extensionPaths(cwd, trusted),
    ],
  });
  host.attachStore({ sessions, trust });
  return sessions;
}
