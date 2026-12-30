/** Consumed ACP v1 subset, not a universal SDK. Documentation provenance lives in
 * tests/fixtures/antigravity-acp-peer.mjs. Version 2 lifecycle is incompatible. */
export type RpcId = string | number;
export type Row = Record<string, unknown>;
export function object(value: unknown): Row | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : undefined;
}
export function text(value: unknown, label: string, limit = 65536): string {
  if (typeof value !== 'string' || !value || value.length > limit) throw new AcpError(`Invalid ACP ${label}`);
  return value;
}
export class AcpError extends Error {
  constructor(
    message = 'Antigravity protocol failure',
    readonly code: number | string = 'protocol',
  ) {
    super(message);
    this.name = 'AcpError';
  }
}
export function bounded(value: unknown): void {
  let nodes = 0;
  const visit = (v: unknown, depth: number): void => {
    if (++nodes > 20000 || depth > 24) throw new AcpError('ACP JSON complexity exceeded');
    if (v && typeof v === 'object') for (const child of Object.values(v)) visit(child, depth + 1);
  };
  visit(value, 0);
}
export function id(value: unknown): value is RpcId {
  return (
    (typeof value === 'string' && value.length > 0 && value.length <= 256) ||
    (typeof value === 'number' && Number.isSafeInteger(value))
  );
}
export type Envelope = {
  jsonrpc: '2.0';
  id?: RpcId;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: unknown;
};
export function envelope(value: unknown): Envelope {
  bounded(value);
  const v = object(value);
  if (!v || v.jsonrpc !== '2.0' || ('id' in v && !id(v.id))) throw new AcpError('Invalid ACP envelope');
  if ('method' in v) {
    text(v.method, 'method', 256);
    if ('result' in v || 'error' in v || ('params' in v && !object(v.params)))
      throw new AcpError('Invalid ACP request');
  } else if (!('id' in v) || 'result' in v === 'error' in v) throw new AcpError('Invalid ACP response');
  return v as Envelope;
}
export function initializeResult(value: unknown): void {
  const v = object(value);
  const caps = object(v?.agentCapabilities);
  if (!v || v.protocolVersion !== 1 || !caps) throw new AcpError('Antigravity requires ACP version 1');
  for (const key of ['loadSession'])
    if (key in caps && typeof caps[key] !== 'boolean') throw new AcpError('Invalid ACP capabilities');
}
export function stopReason(
  value: unknown,
): 'end_turn' | 'max_tokens' | 'max_turn_requests' | 'refusal' | 'cancelled' {
  const reason = object(value)?.stopReason;
  if (!['end_turn', 'max_tokens', 'max_turn_requests', 'refusal', 'cancelled'].includes(String(reason)))
    throw new AcpError('Invalid ACP prompt terminal');
  return reason as ReturnType<typeof stopReason>;
}
