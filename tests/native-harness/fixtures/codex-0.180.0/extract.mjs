// Usage: node extract.mjs PUBLIC_SCHEMA_DIR EXPERIMENTAL_SCHEMA_DIR [OUTPUT_DIR]
// Inputs: official @openai/codex@0.180.0-darwin-arm64 app-server generate-json-schema
// output, respectively without flags and with --experimental. No CLI is run here.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const [publicDir, experimentalDir, out = dirname(fileURLToPath(import.meta.url))] = process.argv.slice(2);
if (!publicDir || !experimentalDir) throw new Error('Expected public and experimental schema directories');
const files = [
  'ClientRequest.json', 'v1/InitializeParams.json', 'v1/InitializeResponse.json',
  'v2/ThreadStartParams.json', 'v2/ThreadStartResponse.json', 'v2/ThreadResumeParams.json',
  'v2/ThreadResumeResponse.json', 'v2/ThreadReadParams.json', 'v2/ThreadRevertParams.json',
  'v2/ThreadTurnsListParams.json', 'v2/ThreadTurnsListResponse.json', 'v2/TurnStartParams.json',
  'v2/TurnInterruptParams.json', 'v2/ModelListParams.json', 'v2/ModelListResponse.json',
  'CommandExecutionRequestApprovalParams.json', 'CommandExecutionRequestApprovalResponse.json',
  'FileChangeRequestApprovalParams.json', 'FileChangeRequestApprovalResponse.json',
  'PermissionsRequestApprovalParams.json', 'PermissionsRequestApprovalResponse.json',
  'ToolRequestUserInputParams.json', 'ToolRequestUserInputResponse.json',
  'v2/ThreadSettingsUpdatedNotification.json', 'v2/ThreadStatusChangedNotification.json',
  'v2/TurnStartedNotification.json', 'v2/TurnCompletedNotification.json',
  'v2/ServerRequestResolvedNotification.json', 'v2/ConfigReadParams.json', 'v2/ConfigReadResponse.json',
];
const selectedDefinitions = {
  'CommandExecutionRequestApprovalResponse.json': ['CommandExecutionApprovalDecision'],
  'PermissionsRequestApprovalParams.json': ['AdditionalFileSystemPermissions', 'RequestPermissionProfile'],
  'PermissionsRequestApprovalResponse.json': ['PermissionGrantScope'],
  'ToolRequestUserInputParams.json': ['ToolRequestUserInputQuestion'],
  'ToolRequestUserInputResponse.json': ['ToolRequestUserInputAnswer'],
  'v2/ThreadSettingsUpdatedNotification.json': ['ThreadSettings'],
  'v2/ThreadTurnsListParams.json': ['TurnItemsView'],
  'v2/ConfigReadResponse.json': ['Config', 'ConfigLayer', 'ConfigLayerSource', 'AbsolutePathBuf'],
};
// Retain validation keywords only, never titles/documentation/default examples.
const keywords = new Set(['type', '$ref', 'required', 'enum', 'minimum', 'maximum', 'additionalProperties',
  'properties', 'items', 'oneOf', 'anyOf', 'allOf']);
function shape(value) {
  if (Array.isArray(value)) return value.map(shape);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => keywords.has(key)).map(([key, child]) =>
    [key, key === 'properties' ? Object.fromEntries(Object.entries(child).map(([name, field]) => [name, shape(field)])) : shape(child)]));
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
// One naturally reviewable line per source file or selected named definition.
const writeRows = (file, rows) => {
  const bytes = '{\n' + rows.map(([key, value]) => `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(',\n') + '\n}\n';
  writeFileSync(join(out, file), bytes);
  return hash(bytes);
};
const schemaPins = [], bundlePins = [], contractPins = [];
for (const [mode, dir] of [['public', publicDir], ['experimental', experimentalDir]]) {
  const rows = [];
  const selectedFiles = [...files, ...(mode === 'experimental' ? ['v2/ThreadSettingsUpdateParams.json', 'v2/TurnSettingsUpdateParams.json'] : [])];
  for (const file of selectedFiles) {
    const bytes = readFileSync(join(dir, file)), schema = JSON.parse(bytes);
    schemaPins.push([`${mode}/${file}`, hash(bytes)]);
    rows.push([file, file === 'ClientRequest.json'
      ? { methods: schema.oneOf.map(row => row.properties.method.enum[0]) }
      : { required: schema.required ?? [], properties: Object.keys(schema.properties ?? {}) }]);
    for (const name of selectedDefinitions[file] ?? []) rows.push([`${file}#${name}`, shape(schema.definitions[name])]);
  }
  bundlePins.push([mode, hash(readFileSync(join(dir, 'codex_app_server_protocol.schemas.json')))]);
  contractPins.push([`${mode}-contract.json`, writeRows(`${mode}-contract.json`, rows)]);
}
const oldPin = JSON.parse(readFileSync(join(out, 'pin.json')));
writeRows('pin.json', [
  ['source', '@openai/codex@0.180.0-darwin-arm64; app-server generate-json-schema (public and --experimental)'],
  ['package', { tarball: oldPin.package.tarball, integrity: oldPin.package.integrity }],
  ['recipe', 'extract.mjs: source required/properties name lists and selected definitions with validation keywords only; no semantic inference'],
  ['bundleSha256', Object.fromEntries(bundlePins)],
  ['contractSha256', Object.fromEntries(contractPins)],
  ...schemaPins,
]);
