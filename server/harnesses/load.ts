import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { installedHarnesses } from '../bundled/manifest.js';
import { harnessSpecifiers } from './config.js';
import type { HarnessHost, HarnessPlugin, SessionAdapter, IndexedAdapter } from './index.js';
import type { Provider } from './provider.js';
import { WebExtensionPlatform, type PlatformOptions } from './platform.js';
import { bindDriver } from './bindDriver.js';
import { HarnessRegistry } from '../session/harnessRegistry.js';

type Driver = SessionAdapter | IndexedAdapter;
type HostDependencies = PlatformOptions & { bindingsFile: string };

/** Every module gets the same frozen host and must return its own receipt.
 * The default selects New, never an owner for an existing ID. */
async function register(specifier: string, context: Omit<HarnessHost, 'sessions'>): Promise<Driver> {
  const url = isAbsolute(specifier) ? pathToFileURL(specifier) : installedHarnesses.get(specifier)?.module;
  if (!url) throw new Error(`Unknown harness: ${specifier}`);
  const plugin: HarnessPlugin = (await import(url.href)).default;
  if (typeof plugin !== 'function') throw new Error(`Harness must default-export a factory: ${specifier}`);
  const receipt = Symbol();
  let registration: Driver | undefined;
  let accepting = true;
  const host: HarnessHost = Object.freeze({
    ...context,
    sessions(driver: Driver) {
      if (!accepting || registration)
        throw new Error('A harness must register exactly one driver at startup');
      registration = driver;
      return receipt;
    },
  });
  try {
    if ((await plugin(host)) !== receipt || !registration)
      throw new Error('A harness must return host.sessions(driver)');
    return registration;
  } finally {
    accepting = false;
  }
}

function validate(driver: Driver, specifier: string, providers: Map<string, Provider>) {
  const id = driver.harness?.id;
  if (
    typeof id !== 'string' ||
    !/^[a-z][a-z0-9_-]{0,63}$/.test(id) ||
    providers.has(id) ||
    (isAbsolute(specifier) ? installedHarnesses.has(id) : specifier !== id) ||
    driver.harness.capabilities?.harness !== id ||
    !driver.harness.name?.trim()
  ) {
    throw new Error(`Invalid, reserved or duplicate harness identity: ${id}`);
  }
  if (driver.webIdentity !== 'provider' && driver.webIdentity !== 'host')
    throw new Error(`Invalid identity policy: ${id}`);
  const required = ['create', 'open', 'list'];
  if (driver.webIdentity === 'provider')
    required.push('locate', 'start', 'state', 'messages', 'prompt', 'abort');
  for (const method of required) {
    if (typeof Reflect.get(driver, method) !== 'function')
      throw new Error(`Harness ${id} is missing ${method}()`);
  }
}

export async function loadHarnesses(deps: HostDependencies, env = process.env) {
  const adapters: SessionAdapter[] = [];
  const registry = new HarnessRegistry(adapters, deps.bindingsFile);
  const harnesses = new Map<string, Provider>();
  const context = {
    env: Object.freeze({ ...env }),
    globalCwd: deps.globalCwd,
    appDir: deps.appDir,
    agentDir: deps.agentDir,
    extensions: Object.freeze(new WebExtensionPlatform(deps)),
  };
  for (const specifier of harnessSpecifiers(env)) {
    const driver = await register(specifier, context);
    validate(driver, specifier, harnesses);
    const id = driver.harness.id;
    if (driver.webIdentity === 'provider') {
      // Keep the receiver intact for class-based adapters and private fields.
      const descriptor = { ...driver.harness, deferred: false };
      harnesses.set(id, Object.assign(driver, { descriptor }));
    } else {
      const provider = bindDriver(driver, registry, deps.globalCwd);
      if (env.PI_WEB_NO_SESSION === '1') {
        provider.descriptor.enabled = provider.descriptor.available = false;
        provider.descriptor.unavailableReason =
          'This harness needs persisted session identity; no-session mode is unsupported.';
      } else adapters.push(driver);
      harnesses.set(id, provider);
    }
  }
  const first = harnesses.values().next().value;
  if (!first?.descriptor.enabled || !first.descriptor.available)
    throw new Error(first?.descriptor.unavailableReason || 'Default harness unavailable');
  return {
    registry,
    harnesses,
    defaultHarness: first,
    finalizeCreatedSession: deps.sessionConfig.finalizeCreatedSession,
  };
}
export type LoadedHarnesses = Awaited<ReturnType<typeof loadHarnesses>>;
