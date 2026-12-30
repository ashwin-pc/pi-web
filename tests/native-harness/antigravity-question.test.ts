import { expect, it } from 'vitest';
import { Projection } from '../../examples/pi-web-harnesses/antigravity/projection.js';
import { replayWitness } from '../../examples/pi-web-harnesses/antigravity/replay.js';

// Recorded sequence from agy 1.5.14 ACP with a scripted provider. In particular,
// there is no permission RPC and no separate tool_call when answering.
const fruit = { question: 'Which fruit?', options: ['Apple', 'Plum'], is_multi_select: false };
const color = { question: 'Which color?', options: ['Red', 'Blue'], is_multi_select: true };
const args = { questions: [fruit, color] };
const text = '\nWhich fruit?\n- [1] Apple\n- [2] Plum\n\nWhich color?\n- [1] Red\n- [2] Blue\n';
const frame = (status: string, sessionUpdate = 'tool_call_update') => ({
  sessionUpdate, toolCallId: 'native-question', name: 'ask_question', kind: 'other', title: 'Run ask_question', status, args, rawInput: args,
});
const prose = (value: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } });
function question(options: { extra?: boolean; pending?: boolean; body?: string; name?: string } = {}) {
  const p = new Projection(); p.begin('one', 'Ask me');
  p.update({ sessionUpdate: 'tool_call', toolCallId: 'read', name: 'read_file', status: options.extra ? 'in_progress' : 'completed' }, 'one');
  const name = options.name ?? 'ask_question';
  p.update({ ...frame('in_progress', 'tool_call'), name }, 'one');
  if (options.pending !== false) p.update({ ...frame('pending'), name }, 'one');
  const value = options.body ?? text;
  if (value) { p.update(prose(value.slice(0, 8)), 'one'); p.update(prose(value.slice(8)), 'one'); }
  return p;
}

it('keeps the native question across exactly one prompt and revises the original tool in place', () => {
  const p = question(); const waiting = p.finish('end_turn')!;
  expect(waiting).toMatchObject({ status: 'completed', text, stopReason: 'end_turn' });
  expect(waiting.errorMessage).toBeUndefined();
  expect(waiting.parts[1]).toMatchObject({ type: 'toolCall', status: 'pending', args, toolCallId: 'native-question' });
  expect(waiting.parts[1]).not.toHaveProperty('result');
  p.begin('two', 'Plum, red and blue');
  const running = p.update(frame('in_progress'), 'two')!;
  expect(running).toMatchObject({ id: waiting.id, executionId: 'one', text });
  expect(running.parts[1]).toMatchObject({ status: 'running' });
  const done = p.update(frame('completed'), 'two')!;
  expect(done.parts[1]).toMatchObject({ status: 'completed', toolCallId: 'native-question', args });
  expect(done.parts[1]).not.toHaveProperty('result');
  expect(waiting.parts[1]).toMatchObject({ status: 'pending' }); // previous revision immutable
  expect(p.messages).toHaveLength(3);
  p.update(prose('Thank you'), 'two'); expect(p.finish('end_turn')!.status).toBe('completed');
  expect(p.messages.map(m => [m.role, m.text])).toEqual([['user','Ask me'], ['assistant',text], ['user','Plum, red and blue'], ['assistant','Thank you']]);
  expect(replayWitness(p.messages, { harnessId: 'antigravity', sessionId: 'n', cwd: '/' })).toBeUndefined();
  p.begin('three', 'Next'); expect(() => p.update(frame('in_progress'), 'three')).toThrow();
});

it.each([{ extra: true }, { pending: false }, { body: '' }, { body: text.replace('Apple','Banana') }, { name: 'run_command' }])('does not hide an unfinished tool or unmatched question: %j', options => {
  const p = question(options);
  expect(p.finish('end_turn')).toMatchObject({ status: 'error', errorMessage: 'Native turn ended with unfinished tools' });
  p.begin('two', 'Next'); expect(() => p.update(frame('in_progress'), 'two')).toThrow();
});
it.each(['refusal','transport_failure','max_tokens','max_turn_requests','cancelled'])('a %s terminal cannot arm the question', reason => {
  const p = question(); expect(p.finish(reason)?.status).toBe(reason === 'cancelled' ? 'interrupted' : 'error');
  p.begin('two', 'Next'); expect(() => p.update(frame('in_progress'), 'two')).toThrow();
});
it.each([{toolCallId: 'read'}, {name: 'run_command'}, {sessionUpdate: 'tool_call'}, {status: 'invalid'}, {args: {}, rawInput: {different: true}}, {sessionUpdate: 'agent_thought_chunk', content: {type: 'image'}}, {sessionUpdate: 'unknown'}])('still refuses corrupt answer updates: %j', patch => {
  const p = question(); p.finish('end_turn'); p.begin('two', 'Plum');
  const before = structuredClone(p.messages);
  expect(() => p.update({ ...frame('in_progress'), ...patch }, 'two')).toThrow();
  expect(p.messages).toEqual(before);
});
it.each([{status: 'completed'}, {args: {}, rawInput: {}}])('accepts valid native drift without inventing a result: %j', patch => {
  const p = question(); const original = p.finish('end_turn')!; p.begin('two', 'Plum');
  const revised = p.update({ ...frame('in_progress'), ...patch }, 'two')!;
  expect(revised.id).toBe(original.id);
  expect(revised.status).toBe('interrupted');
  expect(revised.parts[1]).not.toHaveProperty('result');
  expect(p.questionDrifted).toBe(true);
});
it('does not strand a late running question at the terminal or certify the turn as complete', () => {
  const p = question(); p.finish('end_turn'); p.begin('two', 'Plum');
  p.update(prose('Checking'), 'two');
  p.update(frame('in_progress'), 'two');
  expect(p.hasUnfinishedTools()).toBe(true);
  p.finish('end_turn');
  expect(p.messages[1]!.parts[1]).toMatchObject({ toolName: 'ask_question', status: 'cancelled' });
  expect(p.messages[1]!.parts[1]).not.toHaveProperty('result');
});
it('expires degraded ownership at the next prompt and preserves previous revisions', () => {
  const p = question(); const waiting = p.finish('end_turn')!; p.begin('two', 'Plum');
  p.update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking' } }, 'two');
  expect(waiting.parts[1]).toMatchObject({ status: 'pending' });
  expect(p.takeRevisions()[0]).toMatchObject({ id: waiting.id, status: 'interrupted' });
  const completed = p.update(frame('completed'), 'two')!;
  expect(completed.parts[1]).toMatchObject({ status: 'completed' });
  expect(p.finish('end_turn')).toMatchObject({ executionId: 'two', parts: [{type: 'thinking', text: 'Thinking'}] });
  p.begin('three', 'Next');
  expect(() => p.update(frame('completed'), 'three')).toThrow('ACP tool update before creation');
});
it('does not transfer a cancelled answer to another prompt', () => {
  const p = question(); p.finish('end_turn'); p.begin('two', 'Plum'); p.update(frame('in_progress'), 'two');
  expect(p.finish('cancelled')).toMatchObject({ stopped: true });
  expect(p.messages[1]!.parts[1]).toMatchObject({ status: 'cancelled' });
  p.begin('three', 'Next'); expect(() => p.update(frame('completed'), 'three')).toThrow();
});
