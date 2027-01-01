import { join } from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import type { HarnessHost, IndexedAdapter } from '@ashwin-pc/pi-web/harnesses';
import { resolveBundledExtensionPaths, resolveGlobalPiWebExtensionPaths } from '../../extensions.js';
import { WorkspaceExtensionTrust } from '../../extensions/workspaceTrust.js';
import { WebExtensionPorts } from '../../harnesses/platform.js';
import { LocalSessionService } from '../../session/service.js';

/** The SDK already has a durable index. Do not mirror session IDs, history or
 * turns into the host ledger. Index probes never instantiate an SDK session. */
export async function createPiAdapter(host: HarnessHost) {
  const bundled = resolveBundledExtensionPaths({
    bundledExtensionsDir: join(host.appDir, '.pi', 'extensions'),
  });
  const trust = new WorkspaceExtensionTrust(host.agentDir, bundled);
  const modelRuntime = await ModelRuntime.create();
  if (modelRuntime.getError()) console.warn(`[models] ${modelRuntime.getError()}`);
  const ports = new WebExtensionPorts();
  const sessions = new LocalSessionService({
    get sessionFactory() {
      return ports.sessionFactory;
    },
    sessionConfig: ports.sessionConfig,
    clientCount: ports.clientCount,
    invalidateArtifactPreview: ports.invalidateArtifactPreview,
    extensionHttp: ports.extensionHttp,
    guidance: host.guidance,
    globalCwd: host.globalCwd,
    modelRuntime,
    additionalExtensionPaths: (cwd, trusted) => [
      ...bundled,
      ...resolveGlobalPiWebExtensionPaths(),
      ...trust.extensionPaths(cwd, trusted),
    ],
  });
  const web = Object.assign(sessions, { trust, ports });
  return {
    webIdentity: 'provider',
    harness: {
      id: 'pi',
      name: 'Pi',
      promptName: 'pi',
      legacyDefaultRequest: true,
      enabled: true,
      available: true,
      icon: {
        path: 'M2.7 8.2C4.2 5.4 5.4 5.2 8 5.2h13M9 5.6l-.6 6.8c-.3 3.5-1.2 5.3-3.3 7M16.1 5.5l-1.1 10c-.5 4.4 3.1 4.8 5.6 2.2',
        weight: 2.2,
      },
      capabilities: {
        harness: 'pi',
        models: true,
        attachments: true,
        queue: true,
        steering: true,
        followUp: true,
        thinkingLevel: true,
        tree: true,
        compaction: true,
        retry: true,
        bash: true,
        extensions: true,
        interactions: true,
      },
    },
    start: () => sessions.initialize(),
    locate: (id, cwd) => sessions.locate(id, cwd),
    create: sessions.create.bind(sessions),
    open: sessions.open.bind(sessions),
    list: sessions.list.bind(sessions),
    state: sessions.state.bind(sessions),
    messages: sessions.messages.bind(sessions),
    prompt: sessions.prompt.bind(sessions),
    abort: sessions.abort.bind(sessions),
    disposeAll: sessions.disposeAll.bind(sessions),
    models: sessions.models.bind(sessions),
    setModel: sessions.setModel.bind(sessions),
    commands: sessions.commands.bind(sessions),
    notices: sessions.notices.bind(sessions),
    interactions: sessions.interactions.bind(sessions),
    respondInteraction: sessions.respondInteraction.bind(sessions),
    rename: sessions.rename.bind(sessions),
    delete: sessions.delete.bind(sessions),
    subscribe: sessions.subscribe.bind(sessions),
    artifactMentions: sessions.artifactMentions.bind(sessions),
    web,
  } satisfies IndexedAdapter & { web: typeof web } & Pick<
      LocalSessionService,
      | 'models'
      | 'setModel'
      | 'commands'
      | 'notices'
      | 'interactions'
      | 'respondInteraction'
      | 'rename'
      | 'delete'
      | 'subscribe'
      | 'artifactMentions'
    >;
}
