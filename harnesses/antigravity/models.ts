import { AcpError, object, text } from './protocol.js';
import type { ModelDto } from '@ashwin-pc/pi-web/harnesses';

export interface ModelCatalog {
  current?: ModelDto;
  models: ModelDto[];
}
/** Consume only the advertised ACP select option. CLI defaults/IDs are not a catalog. */
export function modelCatalog(value: unknown, provider: string): ModelCatalog {
  if (value === undefined) return { models: [] };
  if (!Array.isArray(value) || value.length > 128) throw new AcpError('Invalid ACP configuration options');
  const matches = value.filter((row) => object(row)?.id === 'model');
  if (!matches.length) return { models: [] };
  if (matches.length !== 1) throw new AcpError('Duplicate ACP model option');
  const option = object(matches[0])!;
  if (option.type !== 'select') return { models: [] };
  if (!Array.isArray(option.options)) throw new AcpError('Invalid ACP model choices');
  const current = text(option.currentValue, 'current model', 4096);
  const models: ModelDto[] = [],
    seen = new Set<string>();
  const add = (value: unknown): void => {
    const row = object(value);
    const id = text(row?.value, 'model value', 4096);
    if (seen.has(id) || models.length >= 4096)
      throw new AcpError('Invalid ACP model catalog bounds or duplicate');
    seen.add(id);
    models.push({ id, provider, name: text(row?.name, 'model name', 4096), reasoning: false });
  };
  for (const value of option.options) {
    const row = object(value);
    if (row && Array.isArray(row.options)) for (const child of row.options) add(child);
    else add(value);
  }
  return {
    models,
    current: models.find((model) => model.id === current) ?? {
      id: current,
      provider,
      name: current,
      reasoning: false,
    },
  };
}
