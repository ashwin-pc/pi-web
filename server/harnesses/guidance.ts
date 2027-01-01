import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Trusted system-level text. Resolve only against this installation, never a
// workspace, driver-supplied path, user message or environment override.
const installation = new URL('../../', import.meta.url);
export const webGuidance = [
  readFileSync(new URL('contexts/web-ui.md', installation), 'utf8'),
  'pi-web extension documentation (read when asked to build pi-web extensions or browser UI):',
  `- API + slots: ${fileURLToPath(new URL('docs/pi-web-extensions.md', installation))}`,
  `- Examples: ${fileURLToPath(new URL('examples/pi-web-extensions', installation))} (notepad.ts shows the current contribute() API)`,
].join('\n');
