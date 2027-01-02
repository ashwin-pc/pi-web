import { realpathSync } from 'node:fs';
import type { SessionHandle } from '../session/native/adapter.js';
import type { SessionSnapshotDto } from '../session/native/dto.js';

export interface ExpectedIdentity { sessionId: string; harnessId: string; cwd: string; nativeId?: string }

/** Check before attaching or committing. A provider may canonicalize the working
 * directory but it cannot move the session, substitute a thread, or re-key it. */
export function validateHandle(handle: SessionHandle, expected: ExpectedIdentity): SessionSnapshotDto {
  const state = handle.state();
  const native = state.nativeSession;
  if (handle.sessionId !== expected.sessionId || state.sessionId !== expected.sessionId ||
      handle.harnessId !== expected.harnessId || state.harnessId !== expected.harnessId ||
      state.capabilities?.harness !== expected.harnessId || native?.harnessId !== expected.harnessId ||
      typeof native.sessionId !== 'string' || !native.sessionId.trim() ||
      (native.replayWitness !== undefined && (typeof native.replayWitness !== 'string' || !native.replayWitness || native.replayWitness.length > 128)) ||
      (expected.nativeId !== undefined && native.sessionId !== expected.nativeId) ||
      (state.cwd !== expected.cwd && realpathSync(state.cwd) !== realpathSync(expected.cwd))) {
    throw new Error('Harness returned a different session identity or working directory');
  }
  return state;
}
