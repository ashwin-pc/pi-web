import { isAbsolute } from 'node:path';

// Only the operator's process environment selects executable code. Never search
// workspace paths, process.cwd(), PATH or the browser's saved picker choice.
export const bundledHarnesses = ['pi', 'codex', 'antigravity'] as const;

export function harnessSpecifiers(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.PI_WEB_HARNESSES;
  if (raw === undefined) return env.PI_WEB_MULTI_HARNESS === '1' ? [...bundledHarnesses] : ['pi'];
  let entries: unknown;
  try { entries = JSON.parse(raw); } catch { throw new Error('PI_WEB_HARNESSES must be a JSON array'); }
  if (!Array.isArray(entries) || !entries.length || new Set(entries).size !== entries.length ||
      !entries.every(value => typeof value === 'string' && (bundledHarnesses.some(id => id === value) || (isAbsolute(value) && !value.includes('\0'))))) {
    throw new Error('PI_WEB_HARNESSES must contain unique bundled names or absolute module paths, default first');
  }
  return entries;
}
