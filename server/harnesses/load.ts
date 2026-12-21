import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Harness, HarnessHost, HarnessPlugin, SessionAdapter } from './index.js';
import { bundledHarnesses, harnessSpecifiers } from './config.js';
import { managedHarness } from './managed.js';
import { HarnessRegistry } from '../session/harnessRegistry.js';
import type { LocalSessionService, LocalSessionServiceDependencies } from '../session/service.js';
import type { WorkspaceExtensionTrust } from '../extensions/workspaceTrust.js';

// Compatibility services for the existing SDK-owned store. These are private,
// not requirements on an external driver or part of the public SDK graph.
export interface StoreServices {
  sessions: LocalSessionService;
  trust: WorkspaceExtensionTrust;
}
export interface HostDependencies extends Omit<LocalSessionServiceDependencies, 'modelRuntime' | 'additionalExtensionPaths'> {
  bindingsFile: string;
  agentDir: string;
  appDir: string;
}
export interface StoreHost extends HarnessHost {
  dependencies: HostDependencies;
  attachStore(services: StoreServices): void;
}

export async function loadHarnesses(deps: HostDependencies, env = process.env) {
  const adapters: SessionAdapter[] = [];
  const registry = new HarnessRegistry(adapters, deps.bindingsFile);
  const harnesses = new Map<string, Harness>();
  let store: StoreServices | undefined;
  let storeOwner: Harness | undefined;
  for (const specifier of harnessSpecifiers(env)) {
    const external = isAbsolute(specifier);
    const url = external ? pathToFileURL(specifier) : new URL(`../../examples/pi-web-harnesses/${specifier}/plugin.ts`, import.meta.url);
    const plugin: HarnessPlugin = (await import(url.href)).default;
    if (typeof plugin !== 'function') throw new Error(`Harness must default-export a factory: ${specifier}`);
    let driver: SessionAdapter | undefined;
    let managed: Harness | undefined;
    let accepting = true;
    const host: HarnessHost = {
      env,
      sessions(adapter) {
        if (!accepting || managed) throw new Error('A harness module must register exactly one driver at startup');
        if (env.PI_WEB_NO_SESSION === '1') adapter = { ...adapter, harness: { ...adapter.harness, enabled: false, available: false,
          unavailableReason: 'This harness needs persisted session identity; no-session mode is unsupported.' } };
        driver = adapter;
        return managed = managedHarness(adapter, registry, deps.globalCwd);
      },
    };
    const bundled: StoreHost = { ...host, dependencies: deps, attachStore(services) {
      if (store) throw new Error('Only one provider can own pre-existing unbound session IDs');
      store = services;
    } };
    const harness = await plugin(external ? host : bundled);
    accepting = false;
    const id = harness?.descriptor?.id;
    if (typeof id !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/.test(id) || harnesses.has(id) ||
        (external ? bundledHarnesses.some(name => name === id) : specifier !== id) ||
        harness.descriptor.capabilities.harness !== id || !harness.descriptor.name?.trim()) {
      throw new Error(`Invalid, reserved or duplicate harness identity: ${id}`);
    }
    if (driver && managed === harness) {
      if (driver.webIdentity !== 'host') throw new Error(`Expected host-owned web IDs for ${id}`);
      for (const method of ['create', 'open', 'list'] as const) {
        if (typeof driver[method] !== 'function') throw new Error(`Harness ${id} is missing ${method}()`);
      }
      adapters.push(driver);
    } else {
      if (external || managed || !store || storeOwner) throw new Error('External harnesses must return host.sessions(driver)');
      storeOwner = harness;
    }
    harnesses.set(id, harness);
  }
  const first = harnesses.values().next().value;
  if (!first?.descriptor.enabled || !first.descriptor.available) throw new Error(first?.descriptor.unavailableReason || 'Default harness unavailable');
  return { registry, harnesses, store: store as StoreServices | undefined, storeOwner, defaultHarness: first, deps };
}
export type LoadedHarnesses = Awaited<ReturnType<typeof loadHarnesses>>;
