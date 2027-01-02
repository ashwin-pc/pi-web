import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { startAntigravityHostApp } from '../../tests/native-harness/fixtures/antigravityHostApp.js';

/** Normal Pi loader and disposable global extensions directory shared by every harness. */
export function extensionHost() {
  return startAntigravityHostApp({ PI_WEB_MOCK: '0' }, async home => {
    const directory = join(home, 'extensions');
    await mkdir(directory, { recursive: true });
    for (const name of ['notepad', 'session-orchestrator']) {
      const source = resolve(import.meta.dirname, `../../examples/pi-web-extensions/${name}.ts`);
      await writeFile(join(directory, `${name}.ts`), `export { default } from ${JSON.stringify(source)};\n`);
    }
  });
}
