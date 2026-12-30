import { isAbsolute } from 'node:path';
import { defaultHarness, installedHarnesses } from './installations.js';

export { installedHarnesses };

// Only the operator's process environment selects executable code. Never search
// workspace paths, process.cwd(), PATH or the browser's saved picker choice.
export function harnessSpecifiers(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = env.PI_WEB_HARNESSES;
  if (raw === undefined) return [defaultHarness];
  let entries: unknown;
  try { entries = JSON.parse(raw); } catch { throw new Error('PI_WEB_HARNESSES must be a JSON array'); }
  if (!Array.isArray(entries) || !entries.length || new Set(entries).size !== entries.length ||
      !entries.every(value => typeof value === 'string' && (installedHarnesses.has(value) || (isAbsolute(value) && !value.includes('\0'))))) {
    throw new Error('PI_WEB_HARNESSES must contain unique installed names or absolute module paths, default first');
  }
  return entries;
}
