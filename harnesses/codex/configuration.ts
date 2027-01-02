import { CodexRpcError, object, type CodexTransport } from './transport.js';

/** Read the workspace's effective configuration only when the profile layers are
 * unambiguous. Never expose the raw response to clients or cache it across sessions. */
export async function workspaceConfig(rpc: CodexTransport, cwd: string) {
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
  // Unknown profile layering must not override instructions or suggest a false default.
  if (config.profile != null || config.default_profile != null) return undefined;
  if (config.profiles !== undefined && config.profiles !== null) {
    const profiles = object(config.profiles);
    if (!profiles || Object.keys(profiles).length) return undefined;
  }
  return config;
}

export async function newThreadGuidance(
  rpc: CodexTransport,
  cwd: string,
  guidance: string | undefined,
): Promise<string | undefined> {
  if (!guidance?.trim()) return undefined;
  const config = await workspaceConfig(rpc, cwd);
  if (!config) return undefined;
  const operator = config.developer_instructions;
  if (operator !== undefined && operator !== null && typeof operator !== 'string') return undefined;
  if (typeof operator !== 'string') return guidance;
  // Operators may already provide the complete shared block; preserve it without duplication.
  return operator.includes(guidance) ? operator : `${operator}\n\n--- pi-web guidance ---\n\n${guidance}`;
}
