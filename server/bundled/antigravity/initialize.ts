import type { AcpTransport } from './transport.js';
import { initializeResult } from './protocol.js';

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
