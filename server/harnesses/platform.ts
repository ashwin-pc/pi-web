import type { LocalSessionConfiguration, LocalSessionFactory } from '../session/service.js';
import type { ExtensionHttpRegistry } from '../auth/extensionHttp.js';

/** Application composition. None of this object is on the plugin host. */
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

/** The application wires extension ports after registration. There is no
 * plugin token to unwrap into a store, registry or startup dependencies. */
export class WebExtensionPorts {
  #connected?: Pick<PlatformOptions, 'sessionFactory' | 'clientCount' | 'invalidateArtifactPreview'> &
    LocalSessionConfiguration &
    Partial<NonNullable<PlatformOptions['extensionHttp']>>;

  static attach(ports: WebExtensionPorts, options: PlatformOptions) {
    if (ports.#connected) throw new Error('Web extension runtime already attached');
    const { settingsStore, defaultsFor, finalizeCreatedSession } = options.sessionConfig;
    const { sessionFactory, clientCount, invalidateArtifactPreview, extensionHttp } = options;
    ports.#connected = {
      sessionFactory,
      clientCount,
      invalidateArtifactPreview,
      defaultsFor,
      finalizeCreatedSession,
      settingsStore: settingsStore && {
        read: settingsStore.read,
        patchExtension: settingsStore.patchExtension,
      },
      createClient: extensionHttp?.createClient.bind(extensionHttp),
      revokeOwner: extensionHttp?.revokeOwner.bind(extensionHttp),
    };
  }

  get #runtime() {
    if (!this.#connected) throw new Error('Web extension runtime is not connected');
    return this.#connected;
  }
  get #settings() {
    if (!this.#runtime.settingsStore) throw new Error('Extension settings unavailable');
    return this.#runtime.settingsStore;
  }
  get sessionFactory() {
    return this.#runtime.sessionFactory;
  }
  readonly clientCount = () => this.#runtime.clientCount();
  readonly invalidateArtifactPreview = (id: string, key?: string) =>
    this.#runtime.invalidateArtifactPreview?.(id, key);
  readonly sessionConfig: LocalSessionConfiguration = {
    settingsStore: {
      read: () => this.#settings.read(),
      patchExtension: (...args) => this.#settings.patchExtension(...args),
    },
    defaultsFor: (cwd) => this.#runtime.defaultsFor(cwd),
    finalizeCreatedSession: (id) => this.#runtime.finalizeCreatedSession(id),
  };
  readonly extensionHttp: NonNullable<PlatformOptions['extensionHttp']> = {
    createClient: (...args) => {
      if (!this.#runtime.createClient) throw new Error('Extension HTTP is unavailable');
      return this.#runtime.createClient(...args);
    },
    revokeOwner: (owner) => this.#runtime.revokeOwner?.(owner),
  };
}
