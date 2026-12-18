// Test-only Node loader probe. Load with NODE_OPTIONS="--import <this file>"
// and PI_WEB_TEST_IMPORT_PROBE=<output file>. Every bare "vite" specifier that
// the process resolves is appended to the output file, so tests can prove
// that production processes never load Vite's development server.
import { register } from "node:module";

const file = process.env.PI_WEB_TEST_IMPORT_PROBE;
if (file) {
  const hooks = `
    import { appendFileSync } from "node:fs";
    let output;
    export function initialize(data) { output = data.file; }
    export async function resolve(specifier, context, next) {
      if (specifier === "vite" || specifier.startsWith("vite/")) appendFileSync(output, specifier + "\\n");
      return next(specifier, context);
    }
  `;
  register(`data:text/javascript,${encodeURIComponent(hooks)}`, { data: { file } });
}
