import { readFileSync } from 'node:fs';

interface Installation {
  readonly module: URL;
  readonly onboarding?: URL;
  readonly mock?: boolean;
  readonly dependencies?: readonly string[];
  readonly instance?: { forwardEnv: readonly string[]; seedFiles?: readonly string[] };
}

// Only packaged data is read here. In particular, the supervisor never imports
// drivers, onboarding code, optional dependencies or operator-supplied modules.
const root = new URL('../../', import.meta.url);
const index = 'harnesses/installed.json';
const read = (path: string): unknown => JSON.parse(readFileSync(new URL(path, root), 'utf8'));

function strings(value: unknown, pattern: RegExp): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && pattern.test(item));
}

function installation(directory: string, data: unknown): Installation {
  const invalid = () => new Error(`Invalid harness installation metadata: ${directory}`);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalid();
  const { dependencies, onboarding, mock, instance } = data as Record<string, unknown>;
  if (mock !== undefined && typeof mock !== 'boolean') throw invalid();
  if (onboarding !== undefined && typeof onboarding !== 'boolean') throw invalid();
  if (dependencies !== undefined && !strings(dependencies, /^(?:@[\w-]+\/)?[\w-][\w.-]*$/)) throw invalid();
  const entry: Installation = {
    module: new URL(`${directory}/plugin.ts`, root),
    onboarding: onboarding ? new URL(`${directory}/onboard.ts`, root) : undefined,
    mock,
    dependencies,
  };
  if (instance === undefined) return entry;
  if (!instance || typeof instance !== 'object') throw invalid();
  const { forwardEnv, seedFiles } = instance as Record<string, unknown>;
  if (!strings(forwardEnv, /^PI_WEB_[A-Z][A-Z0-9_]+$/)) throw invalid();
  if (seedFiles !== undefined && !strings(seedFiles, /^[a-z0-9][a-z0-9_-]*\.json$/)) throw invalid();
  return { ...entry, instance: { forwardEnv, seedFiles } };
}

// An ordered allowlist prevents an extra directory in a workspace, checkout or
// node_modules from registering code. The directory name is the reserved ID.
const directories = read(index);
if (!strings(directories, /^(?:[a-z][a-z0-9_-]*\/)+[a-z][a-z0-9_-]{0,63}$/) || !directories.length) {
  throw new Error('Invalid harness installation index');
}
const entries = new Map<string, Installation>();
export const installationFiles = [index];
for (const directory of directories) {
  const name = directory.split('/').at(-1)!;
  if (entries.has(name)) throw new Error(`Duplicate installed harness: ${name}`);
  const path = `${directory}/install.json`;
  installationFiles.push(path);
  entries.set(name, installation(directory, read(path)));
}
export const installedHarnesses: ReadonlyMap<string, Installation> = entries;
export const defaultHarness = entries.keys().next().value!;
