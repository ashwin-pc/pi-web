import type { ApprovalModeDto } from '@ashwin-pc/pi-web/harnesses';
import { AcpError, object, text } from './protocol.js';

const known = new Map([
  ['default', ['Default', 'Ask before edits and commands according to your Antigravity permissions.']],
  [
    'accept-edits',
    ['Accept edits', 'Allow workspace file edits without asking. Commands may still require approval.'],
  ],
  ['plan', ['Plan', 'Plan before acting. This is not a read-only sandbox.']],
]);

/** Only native, advertised mode values with known semantics. Never launch flags. */
export function modeConfig(options: unknown): ApprovalModeDto | undefined {
  if (!Array.isArray(options)) return;
  const matches = options.filter((value) => object(value)?.id === 'mode');
  if (!matches.length) return;
  const option = object(matches[0])!;
  if (
    matches.length !== 1 ||
    option.type !== 'select' ||
    !Array.isArray(option.options) ||
    option.options.length > 64
  )
    throw new AcpError('Invalid ACP mode choices');
  const current = text(option.currentValue, 'mode', 128),
    seen = new Set<string>();
  const choices: ApprovalModeDto['choices'] = [];
  for (const row of option.options) {
    const id = text(object(row)?.value, 'mode option', 128);
    if (seen.has(id)) throw new AcpError('Duplicate ACP mode');
    seen.add(id);
    const choice = known.get(id);
    if (choice) choices.push({ id, label: choice[0]!, description: choice[1]! });
  }
  if (!seen.has(current)) throw new AcpError('Unadvertised ACP mode');
  return { current, choices, timing: 'immediate' };
}
