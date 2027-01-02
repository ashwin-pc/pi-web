export interface CreationIcon { path: string; filled?: boolean; weight?: number }

const terminal: CreationIcon = { path: 'M6 9l3 3-3 3m6 0h5M6 4h12a4 4 0 0 1 4 4v8a4 4 0 0 1-4 4H6a4 4 0 0 1-4-4V8a4 4 0 0 1 4-4Z' };
const parameters: Record<string, number> = { m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0 };

/** Accept bounded SVG path data, never markup, URLs, styles or arbitrary SVG attributes. */
export function validCreationIcon(value: unknown): value is CreationIcon {
 if (!value || typeof value !== 'object') return false;
 const icon = value as Partial<CreationIcon>;
 if (typeof icon.path !== 'string' || !icon.path.length || icon.path.length > 2000
  || (icon.filled !== undefined && typeof icon.filled !== 'boolean')
  || (icon.weight !== undefined && (typeof icon.weight !== 'number' || !Number.isFinite(icon.weight) || icon.weight <= 0 || icon.weight > 24))) return false;
 const path = icon.path.trim();
 if (!/^[Mm]/.test(path) || /,$/.test(path) || /[a-z]\s*,|,\s*[a-z]|,\s*,/i.test(path)) return false;
 const tokens: string[] = [];
 const token = /\s*([MmLlHhVvCcSsQqTtAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)\s*,?\s*/y;
 let offset = 0;
 while (offset < path.length) {
  token.lastIndex = offset;
  const match = token.exec(path);
  if (!match) return false;
  tokens.push(match[1]); offset = token.lastIndex;
 }
 let index = 0;
 while (index < tokens.length) {
  const command = tokens[index++].toLowerCase(), count = parameters[command];
  if (count === undefined) return false;
  const start = index;
  while (index < tokens.length && !/^[a-z]$/i.test(tokens[index])) index++;
  const length = index - start;
  if (count === 0 ? length !== 0 : !length || length % count !== 0) return false;
  for (let number = start; number < index; number++) if (!Number.isFinite(Number(tokens[number]))) return false;
  if (command === 'a') for (let arc = start; arc < index; arc += count) {
   if (Number(tokens[arc]) < 0 || Number(tokens[arc + 1]) < 0 || !/^[01]$/.test(tokens[arc + 3]) || !/^[01]$/.test(tokens[arc + 4])) return false;
  }
 }
 return true;
}

export function creationIcon(value: unknown) {
 const descriptor = validCreationIcon(value) ? value : terminal;
 const namespace = 'http://www.w3.org/2000/svg';
 const icon = document.createElementNS(namespace, 'svg');
 icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('fill', 'none'); icon.setAttribute('stroke', 'currentColor');
 icon.setAttribute('stroke-width', String(descriptor.weight ?? 1.7)); icon.setAttribute('stroke-linecap', 'round'); icon.setAttribute('stroke-linejoin', 'round'); icon.setAttribute('aria-hidden', 'true');
 const path = document.createElementNS(namespace, 'path');
 path.setAttribute('d', descriptor.path);
 if (descriptor.filled) { path.setAttribute('fill', 'currentColor'); path.setAttribute('stroke', 'none'); }
 icon.append(path);
 return icon;
}
