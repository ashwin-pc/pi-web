import { CodexRpcError, object, type CodexTransport } from './transport.js';

/** Optional read only: never replace native instructions unless their effective value is known.
 * ConfigReadResponse (0.155/0.166) requires config + origins; Config is open-ended.
 * In particular profile/profile(s) are not typed by that schema, so a profile selection
 * cannot establish that the returned developer_instructions is the effective value.
 */
export async function newThreadGuidance(
  rpc: CodexTransport,
  cwd: string,
  guidance: string | undefined,
): Promise<string | undefined> {
  if (!guidance?.trim()) return undefined;
  let result: unknown;
  try {
    result = await rpc.request('config/read', { cwd, includeLayers: false });
  } catch (error) {
    // A conclusive optional RPC rejection is safe to ignore without exposing diagnostics.
    // Transport/protocol/deadline failures retain the normal bootstrap failure path.
    if (error instanceof CodexRpcError && typeof error.code === 'number' && !error.ambiguous)
      return undefined;
    throw error;
  }
  const response = object(result);
  const config = object(response?.config);
  if (!response || !config || !object(response.origins)) return undefined;
  if (response.layers !== undefined && response.layers !== null && !Array.isArray(response.layers))
    return undefined;
  // Unknown profile layering must not silently overwrite operator instructions.
  if (config.profile !== undefined && config.profile !== null) return undefined;
  if (config.profiles !== undefined && config.profiles !== null) {
    const profiles = object(config.profiles);
    if (!profiles || Object.keys(profiles).length) return undefined;
  }
  const operator = config.developer_instructions;
  if (operator !== undefined && operator !== null && typeof operator !== 'string') return undefined;
  if (typeof operator !== 'string') return guidance;
  // Operators may already provide the complete shared block; preserve it without duplication.
  return operator.includes(guidance) ? operator : `${operator}\n\n--- pi-web guidance ---\n\n${guidance}`;
}
