import { AcpError, object, text } from './protocol.js';
/** Session config is authoritative only for the current model. Never infer other models' choices. */
export function thinkingConfig(value: unknown): { current?: string; levels: string[] } {
  if (value === undefined) return { levels: [] };
  if (!Array.isArray(value)) throw new AcpError('Invalid ACP configuration options');
  const matches = value.filter((row) => object(row)?.id === 'thought_level');
  if (matches.length > 1) throw new AcpError('Duplicate ACP thinking option');
  const option = object(matches[0]);
  if (!option || option.type !== 'select') return { levels: [] };
  if (!Array.isArray(option.options)) throw new AcpError('Invalid ACP thinking choices');
  const levels: string[] = [];
  const add = (value: unknown): void => {
    const row = object(value);
    if (Array.isArray(row?.options)) {
      for (const child of row.options) add(child);
      return;
    }
    const id = text(row?.value, 'thinking value', 4096);
    if (levels.includes(id) || levels.length >= 4096) throw new AcpError('Invalid ACP thinking choices');
    levels.push(id);
  };
  for (const row of option.options) add(row);
  const current = text(option.currentValue, 'current thinking level', 4096);
  return { current, levels };
}
