import type { LocalSessionFactory, LocalSessionConfiguration } from '../session/service.js';
import type { ExtensionHttpRegistry } from '../auth/extensionHttp.js';

/** Application composition, never passed to a plugin. */
export interface PlatformOptions {
  appDir: string;
  agentDir: string;
  globalCwd(): string;
  clientCount(): number;
  sessionConfig: LocalSessionConfiguration;
  sessionFactory?: LocalSessionFactory;
  invalidateArtifactPreview?(sessionId: string, key?: string): void;
  extensionHttp?: Pick<ExtensionHttpRegistry, 'createClient' | 'revokeOwner'>;
}

/** Services used by the existing web extension runtime. No registry, router,
 * other providers, or raw auth registry. Bind only the methods the bridge uses. */
function extensionRuntime(options: PlatformOptions) {
  const { extensionHttp: http, sessionConfig, sessionFactory } = options;
  return {
    sessionConfig,
    sessionFactory,
    clientCount: options.clientCount,
    invalidateArtifactPreview: options.invalidateArtifactPreview,
    extensionHttp: http && {
      createClient: http.createClient.bind(http),
      revokeOwner: http.revokeOwner.bind(http),
    },
  };
}

/** The extension implementation consumes this context. It is not a bag of
 * dependencies for the driver factory to inspect or replace. */
export class WebExtensionPlatform {
  readonly #runtime: ReturnType<typeof extensionRuntime>;
  constructor(options: PlatformOptions) {
    this.#runtime = extensionRuntime(options);
  }
  static connect(context: object) {
    if (!(context instanceof WebExtensionPlatform)) throw new Error('Missing web extension runtime');
    return context.#runtime;
  }
}
