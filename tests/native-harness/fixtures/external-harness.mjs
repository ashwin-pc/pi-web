// Synthetic installed-style plugin: deterministic disk-backed replies, not an AI provider.
// Only Node builtins; no host implementation imports or provider credentials.
import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export default function (host) {
  const id = 'external-example';
  const capabilities = { harness: id, queue: false, steering: false, followUp: false,
    thinkingLevel: false, tree: false, compaction: false, retry: false, bash: false,
    extensions: false, interactions: false, executionPhases: true, models: false,
    operationSupport: { edit: { status: 'supported' } },
    lifecycle: { discovery: { status: 'supported' }, coldOpen: { status: 'supported' }, completeHistory: { status: 'supported' } } };
  const directory = cwd => join(cwd, '.external-example');
  const file = (cwd, nativeId) => join(directory(cwd), `${nativeId}.json`);
  const load = async (cwd, nativeId) => JSON.parse(await readFile(file(cwd, nativeId), 'utf8'));
  function handle(input, record) {
    const listeners = new Set();
    let phase = 'idle', activeExecution;
    const nativeSession = { harnessId: id, sessionId: record.id, persistence: 'persistent', status: 'resumable' };
    const emit = event => { for (const listener of listeners) listener(event); };
    const state = () => ({ sessionId: input.sessionId, cwd: input.cwd, sessionTitle: 'External example',
      harnessId: id, nativeSession, capabilities, phase, activity: phase === 'idle' ? 'idle' : 'working',
      activeExecution, pendingInteractions: [], isStreaming: phase !== 'idle', isRetrying: false, isCompacting: false,
      stats: { userMessages: record.messages.filter(m => m.role === 'user').length,
        assistantMessages: record.messages.filter(m => m.role === 'assistant').length, toolResults: 0, totalMessages: record.messages.length } });
    return { sessionId: input.sessionId, harnessId: id, state,
      messages: async () => structuredClone(record.messages).map(row => row.role !== 'user' ? row : {
        ...row, operationTargets: { edit: { sessionId: input.sessionId, reference: row.id } },
      }),
      async rewind(reference) {
        const index = record.messages.findIndex(row => row.role === 'user' && row.id === reference);
        if (phase !== 'idle' || index < 0) throw Error('Edit target is unavailable');
        const prefix = record.messages.slice(0, index);
        await writeFile(file(record.cwd, record.id), JSON.stringify({ ...record, messages: prefix }));
        record.messages = prefix;
      },
      subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      async prompt(input) {
        phase = 'running'; activeExecution = { id: input.executionId, owner: 'host' };
        emit({ type: 'runtime_observed', state: state() });
        const previous = record.messages.find(m => m.role === 'user')?.text;
        const answer = previous ? `Remembered from disk: ${previous}` : `External response: ${input.message}`;
        for (const [role, text] of [['user', input.message], ['assistant', answer]]) {
          const messageId = randomUUID();
          const message = { id: messageId, role, text, isError: false, status: 'completed',
            parts: [{ id: `${messageId}:text`, type: 'text', text }], executionId: input.executionId,
            ...(role === 'user' ? { clientMessageId: input.clientMessageId } : {}) };
          record.messages.push(message);
          emit({ type: 'message_replace', sessionId: this.sessionId, executionId: input.executionId, message, final: true });
        }
        await writeFile(file(record.cwd, record.id), JSON.stringify(record));
        phase = 'idle'; activeExecution = undefined;
        emit({ type: 'execution_terminal', terminal: { sessionId: this.sessionId, executionId: input.executionId, outcome: 'succeeded', observedAt: new Date().toISOString() } });
        emit({ type: 'runtime_observed', state: state() });
        return { sessionId: this.sessionId, executionId: input.executionId, acknowledgement: 'accepted' };
      },
      async interrupt(executionId) { return { sessionId: this.sessionId, executionId, acknowledged: false }; },
      respondInteraction() { return false; }, cancelInteractions() {},
      async dispose() { listeners.clear(); }, retirementConfirmed() { return true; } };
  }
  const adapter = { webIdentity: 'host', harness: { id, name: 'External example', enabled: true, available: true, capabilities },
    async create(input) {
      const record = { id: randomUUID(), cwd: input.cwd, messages: [] };
      await mkdir(directory(input.cwd), { recursive: true });
      await writeFile(file(input.cwd, record.id), JSON.stringify(record));
      const session = handle(input, record); input.onRegistered?.(session); return session;
    },
    async open(input) { return handle(input, await load(input.cwd, input.nativeSession.sessionId)); },
    async list(cwd) {
      let names; try { names = await readdir(directory(cwd)); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      return Promise.all(names.map(async name => {
        const record = await load(cwd, name.replace(/\.json$/, ''));
        return { nativeSession: { harnessId: id, sessionId: record.id, persistence: 'persistent', status: 'resumable' },
          cwd, modified: new Date(0).toISOString(), messageCount: record.messages.length, firstMessage: record.messages[0]?.text };
      }));
    } };
  // Registration must work without host mutation of the driver or its descriptor.
  Object.freeze(adapter.harness);
  return host.sessions(Object.freeze(adapter));
}
