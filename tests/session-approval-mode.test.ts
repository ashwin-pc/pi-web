import { afterEach, expect, it, vi } from 'vitest';
import { createAppState } from '../src/app/types.js';
import { activeSessionState, reduceSessionSnapshot, selectSession } from '../src/app/sessionState.js';

afterEach(() => vi.unstubAllGlobals());
function setup() {
  const location = new URL('http://frontend.invalid/?sessionId=a');
  const history = { state: {} };
  const localStorage = { getItem: () => null, setItem: vi.fn() };
  vi.stubGlobal('location', location); vi.stubGlobal('history', history); vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('window', { location, history, localStorage });
  return createAppState();
}
const mode = { revision: 'opaque-1', current: 'ask', choices: [{ id: 'ask', label: 'Ask', description: 'Ask before tools.' }], timing: 'next-turn', sandbox: 'workspace' };
it('keeps capability-provided approval modes session-local and retains them across partial model updates', () => {
  const state = setup();
  reduceSessionSnapshot(state, { sessionId: 'a', approvalMode: mode });
  reduceSessionSnapshot(state, { sessionId: 'b', approvalMode: null });
  selectSession(state, 'a');
  expect(activeSessionState(state)?.approvalMode).toEqual(mode);
  reduceSessionSnapshot(state, { sessionId: 'a', model: { provider: 'native', id: 'new' } });
  expect(activeSessionState(state)?.approvalMode).toEqual(mode);
  selectSession(state, 'b');
  expect(activeSessionState(state)?.approvalMode).toBeNull();
});
it('preserves inherited defaults, unknown observed modes, and pending next-turn choices without inferring policy', () => {
  const state = setup();
  reduceSessionSnapshot(state, { sessionId: 'a', approvalMode: { ...mode, current: undefined } });
  selectSession(state, 'a');
  expect(activeSessionState(state)?.approvalMode?.current).toBeUndefined();
  reduceSessionSnapshot(state, { sessionId: 'a', approvalMode: { ...mode, revision: 'opaque-2', current: 'legacy', pending: 'ask' } });
  expect(activeSessionState(state)?.approvalMode).toMatchObject({ current: 'legacy', pending: 'ask', sandbox: 'workspace' });
  expect(activeSessionState(state)?.approvalMode?.choices.map(choice => choice.id)).toEqual(['ask']);
  reduceSessionSnapshot(state, { sessionId: 'a', approvalMode: null });
  expect(activeSessionState(state)?.approvalMode).toBeNull();
});
