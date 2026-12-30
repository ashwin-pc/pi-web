import type { AdapterOpenInput, SessionAdapter } from '@ashwin-pc/pi-web/harnesses';
import { captureLaunch, type AntigravityOptions } from './launch.js';
import { AcpError } from './protocol.js';
import { AntigravityHandle } from './handle.js';
import { capabilities } from './capabilities.js';
import { canRecoverInterrupted, verifyRecoveredMessages } from './recovery.js';
export type { AntigravityOptions } from './launch.js';
export function createAntigravityAdapter(options: AntigravityOptions = {}): SessionAdapter {
  const captured = {
    ...options,
    args: options.args ? [...options.args] : undefined,
  };
  const launch = captureLaunch(captured);
  const id = options.id ?? 'antigravity';
  const owners = new Set<string>();
  let setupRetirementUnconfirmed = false;
  const create: SessionAdapter['create'] = async (input) => {
    input.signal?.throwIfAborted();
    if (setupRetirementUnconfirmed)
      throw new AcpError(
        'Prior Antigravity setup retirement is unconfirmed; inspect the owned process before retrying',
      );
    if (input.persistence === 'ephemeral')
      throw new AcpError('Antigravity ephemeral persistence is not validated');
    let native: string | undefined;
    let claimed = false;
    const handle = new AntigravityHandle(
      input,
      captured,
      launch,
      () => {
        if (claimed) owners.delete(native!);
      },
      () => claimed,
    );
    try {
      await handle.start(input);
      native = handle.state().nativeSession.sessionId!;
      if (owners.has(native)) {
        await handle.dispose();
        throw new AcpError('Duplicate live Antigravity native session ownership');
      }
      owners.add(native);
      claimed = true;
      input.signal?.throwIfAborted();
      input.onRegistered?.(handle);
      return handle;
    } catch (error) {
      if (!handle.retirementConfirmed()) {
        try {
          await handle.dispose();
        } catch {}
      }
      if (!handle.retirementConfirmed()) {
        setupRetirementUnconfirmed = true;
        handle.nativeOwnershipUnconfirmed();
      }
      throw error;
    }
  };
  async function restore(input: AdapterOpenInput, lostPrompt?: string) {
    const ref = input.nativeSession;
    const eligible = lostPrompt
      ? ref.status === 'unavailable' && ref.replayWitness === undefined
      : ref.status === 'resumable' &&
        typeof ref.replayWitness === 'string' &&
        /^(?:v[12]|interrupted:v2):[0-9a-f]{64}$/.test(ref.replayWitness);
    if (
      ref.harnessId !== id ||
      ref.persistence !== 'persistent' ||
      !eligible ||
      typeof ref.sessionId !== 'string' ||
      !ref.sessionId ||
      ref.sessionId.length > 4096
    )
      throw new AcpError(
        'Antigravity cold open and complete history are deferred without verified replay witness',
      );
    if (setupRetirementUnconfirmed) throw new AcpError('Prior Antigravity setup retirement is unconfirmed');
    if (owners.has(ref.sessionId)) throw new AcpError('Duplicate live Antigravity native session ownership');
    const native = ref.sessionId;
    owners.add(native);
    const handle = new AntigravityHandle(
      { cwd: input.cwd, sessionId: input.sessionId },
      captured,
      launch,
      () => owners.delete(native),
      () => true,
    );
    try {
      await handle.start({ cwd: input.cwd, sessionId: input.sessionId }, ref, lostPrompt);
      if (lostPrompt) verifyRecoveredMessages(await handle.messages(), lostPrompt);
      return handle;
    } catch (error) {
      try {
        await handle.dispose();
      } catch {}
      if (!handle.retirementConfirmed()) {
        setupRetirementUnconfirmed = true;
        handle.nativeOwnershipUnconfirmed();
      }
      throw error;
    }
  }
  return {
    webIdentity: 'host',
    harness: {
      id,
      name: 'Antigravity',
      icon: {
        filled: true,
        path: 'M.9 18.3c3.2-2 5.1-5.3 6.5-9.8C8.4 5 9.9 3 12 3c2.3 0 3.6 2.1 4.6 5.5 1.4 4.6 3.5 7.9 6.5 9.8l-1.4 2.2c-3.8-1.4-6.5-4.9-8.6-10.8-.6-1.9-1.5-1.9-2.2 0-2.1 5.9-4.7 9.4-8.6 10.8Z',
      },
      enabled: true,
      available: launch.available,
      ...(!launch.available ? { unavailableReason: 'Antigravity executable not found' } : {}),
      capabilities: capabilities(id),
    },
    create,
    prepareDraft: create,
    canRecoverInterrupted,
    open: (input) => restore(input),
    recoverInterrupted: (input, firstMessage) => restore(input, firstMessage),
    async list() {
      throw new AcpError('Antigravity native discovery is deferred');
    },
  };
}
