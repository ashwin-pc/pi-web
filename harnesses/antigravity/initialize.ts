import type { AcpTransport } from './transport.js';
import { initializeResult, object } from './protocol.js';

/** ACP v1: an object (including {}) advertises append on both new and load.
 * The vendor append can persist and stack on reload. Use it only on creation,
 * never in addition to standard ACP, and never fall back to a user turn. */
export function guidanceParams(initialized: unknown, guidance: string | undefined, loading: boolean) {
  if (!guidance?.trim()) return {};
  const caps = object(object(initialized)?.agentCapabilities);
  const standard = object(object(caps?.sessionCapabilities)?.systemPrompt);
  if (standard && (standard.mode == null || object(standard.mode))) {
    return { systemPrompt: { mode: 'append', content: [{ type: 'text', text: guidance }] } };
  }
  const vendor = object(object(caps?._meta)?.antigravity);
  if (!loading && object(vendor?.systemPrompt)?.append === true) {
    return { _meta: { antigravity: { systemPrompt: { append: guidance } } } };
  }
  return {};
}

/** Advertise only the client facilities implemented by this driver. */
export async function initialize(rpc: AcpTransport, timeoutMs: number): Promise<unknown> {
  const init = rpc.request(
    'initialize',
    {
      protocolVersion: 1,
      clientInfo: { name: 'pi-web', version: '0.7.0' },
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: false },
        elicitation: { form: {} },
      },
    },
    timeoutMs,
  );
  await init.sent;
  const initialized = await init.result;
  initializeResult(initialized);
  return initialized;
}
