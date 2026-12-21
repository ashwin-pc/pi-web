import { afterEach, expect, it, vi } from 'vitest';
import { createAppState } from '../src/app/types.js';
import { activeSessionState, reduceSessionSnapshot, selectSession } from '../src/app/sessionState.js';

afterEach(() => vi.unstubAllGlobals());
it('pending model belongs to its session and clearing it does not replace observed model', () => {
 const location = new URL('http://frontend.invalid/?sessionId=a');
 const history = { state: {} };
 const localStorage = { getItem: () => null, setItem: vi.fn() };
 vi.stubGlobal('location', location); vi.stubGlobal('history', history); vi.stubGlobal('localStorage', localStorage);
 vi.stubGlobal('window', { location, history, localStorage });
 const state = createAppState();
 const observed = { provider: 'native', id: 'old' }, pending = { provider: 'native', id: 'new' };
 reduceSessionSnapshot(state, { sessionId: 'a', model: observed, pendingModel: pending });
 reduceSessionSnapshot(state, { sessionId: 'b', model: { provider: 'pi', id: 'other' }, pendingModel: null });
 selectSession(state, 'a');
 expect(activeSessionState(state)?.model?.id).toBe('old');
 expect(activeSessionState(state)?.pendingModel?.id).toBe('new');
 selectSession(state, 'b');
 expect(activeSessionState(state)?.pendingModel).toBeNull();
 selectSession(state, 'a');
 expect(activeSessionState(state)?.pendingModel?.id).toBe('new');
 reduceSessionSnapshot(state, { sessionId: 'a', model: pending, pendingModel: null });
 expect(activeSessionState(state)?.model?.id).toBe('new');
 expect(activeSessionState(state)?.pendingModel).toBeNull();
});
