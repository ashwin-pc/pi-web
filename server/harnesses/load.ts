import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { harnessSpecifiers, installedHarnesses } from './config.js';
import type { HarnessHost, HarnessPlugin, SessionAdapter, IndexedAdapter } from './index.js';
import type { Provider } from './provider.js';
import { WebExtensionPorts, type PlatformOptions } from './platform.js';
import { bindDriver } from './bindDriver.js';
import { webGuidance } from './guidance.js';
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
    guidance: webGuidance,
  };
  for (const specifier of harnessSpecifiers(env)) {
    const driver = await register(specifier, context);
    validate(driver, specifier, harnesses);
    const provider =
      driver.webIdentity === 'host'
        ? bindDriver(driver, registry, deps.globalCwd, env.PI_WEB_NO_SESSION === '1')
        : driver;
    if (driver.webIdentity === 'host' && provider.harness.enabled) adapters.push(driver);
    harnesses.set(driver.harness.id, provider);
  }
  const first = harnesses.values().next().value;
  if (!first?.harness.enabled || !first.harness.available)
    throw new Error(first?.harness.unavailableReason || 'Default harness unavailable');
  for (const provider of harnesses.values()) {
    if (provider.harness.available && provider.harness.enabled && provider.web?.ports)
      WebExtensionPorts.attach(provider.web.ports, deps);
  }
  return {
    registry,
    harnesses,
    defaultHarness: first,
    finalizeCreatedSession: deps.sessionConfig.finalizeCreatedSession,
  };
}
export type LoadedHarnesses = Awaited<ReturnType<typeof loadHarnesses>>;
