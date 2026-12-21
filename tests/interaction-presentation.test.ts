import { expect, test } from 'vitest';
import { interactionPresentation } from '../src/realtime/interactionPresentation.js';
import { responseErrorMessage } from '../src/app/apiErrors.js';
import type { InteractionRequestDto } from '../server/session/dto.js';

const command = 'git status &&\ngit diff -- "a path/审批.ts"\n# exact trailing input  ';
const request = (values: Partial<InteractionRequestDto>): InteractionRequestDto => ({ id: 'owned', sessionId: 'session', source: 'approval', kind: 'native', payload: {}, ...values });
test('complete native scope is unchanged and command/body copies are not rendered again', () => {
  const scope = JSON.stringify({ command, cwd: '/workspace', permissions: { network: false } }, null, 2);
  const shown = interactionPresentation(request({ title: 'Allow command?', body: scope, presentation: { operation: 'command', command, sections: [{ label: 'Complete scope', format: 'json', text: scope }] } }));
  expect(shown).toEqual({ title: 'Allow command?', text: scope });
  expect(JSON.parse(shown.text).command).toBe(command);
});
test('native title already in complete input is not repeated as a giant header', () => {
  const scope = JSON.stringify({ title: command, rawInput: { details: 'Keep all input' } }, null, 2);
  const shown = interactionPresentation(request({ title: command, presentation: { operation: 'permissions', summary: 'Native permission', sections: [{ label: 'Native input', format: 'json', text: scope }] } }));
  expect(shown).toEqual({ title: 'Native permission', text: scope });
});
test('distinct additional scope is retained without trimming or substring deduplication', () => {
  const shown = interactionPresentation(request({ title: 'Review', body: 'git', presentation: { operation: 'command', command, sections: [{ label: 'Other', format: 'text', text: 'git diff' }] } }));
  expect(shown.text).toBe(`git diff\n\ngit\n\n${command}`);
});
test('failed session HTTP errors show the message, not its transport envelope', async () => {
  expect(await responseErrorMessage(new Response(JSON.stringify({ ok: false, error: 'Live-only session unavailable. Choose New session.' }), { status: 501 }))).toBe('Live-only session unavailable. Choose New session.');
  expect(await responseErrorMessage(new Response('{"error":{"unreadable":true}}', { status: 501 }), 'Unable to open session')).toBe('Unable to open session (501)');
  expect(await responseErrorMessage(new Response('Readable non-JSON error', { status: 503 }))).toBe('Readable non-JSON error');
});
