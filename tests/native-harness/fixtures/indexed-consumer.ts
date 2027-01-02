// Synthetic independent indexed driver. Imported types must resolve from the
// installed public SDK, without checkout aliases, private paths or Pi packages.
import type {
  HarnessDescriptorDto,
  HarnessPlugin,
  IndexedAdapter,
  IndexedMessageDto,
  IndexedSessionInfoDto,
  IndexedSessionPromptInput,
  IndexedSessionStateDto,
} from '@ashwin-pc/pi-web/harnesses';

class SyntheticIndex implements IndexedAdapter {
  readonly webIdentity = 'provider' as const;
  readonly harness: HarnessDescriptorDto = {
    id: 'synthetic-index',
    name: 'Synthetic indexed fixture',
    enabled: true,
    available: true,
    capabilities: { harness: 'synthetic-index', queue: false, steering: false,
      followUp: false, thinkingLevel: false, tree: false, compaction: false,
      retry: false, bash: false, extensions: false, interactions: false },
  };
  private sequence = 0;
  private readonly records = new Map<string, {
    state: IndexedSessionStateDto;
    messages: IndexedMessageDto[];
  }>();

  private record(id: string) {
    const record = this.records.get(id);
    if (!record) throw new Error('Unknown synthetic indexed session');
    return record;
  }

  async locate(id: string, _cwd?: string): Promise<{ cwd: string } | undefined> {
    const record = this.records.get(id);
    return record && { cwd: record.state.cwd };
  }

  async start(): Promise<{ sessionId: string }> {
    return { sessionId: (await this.create()).sessionId };
  }

  async create(_previousId?: string, cwd = '/synthetic/workspace'): Promise<IndexedSessionStateDto> {
    const sessionId = `synthetic-index-${++this.sequence}`;
    const state: IndexedSessionStateDto = {
      sessionId, sessionFile: `synthetic:${sessionId}`, cwd,
      sessionTitle: 'Synthetic indexed fixture', harnessId: this.harness.id,
      capabilities: this.harness.capabilities,
      isStreaming: false, isRetrying: false, isCompacting: false,
      stats: { userMessages: 0, assistantMessages: 0, toolResults: 0,
        totalMessages: 0, conversationMessages: 0 },
    };
    this.records.set(sessionId, { state, messages: [] });
    return structuredClone(state);
  }

  async open(id: string, _cwd?: string): Promise<IndexedSessionStateDto> {
    return this.state(id);
  }

  async state(id: string): Promise<IndexedSessionStateDto> {
    return structuredClone(this.record(id).state);
  }

  async messages(id: string, _scope?: 'branch'): Promise<IndexedMessageDto[]> {
    return structuredClone(this.record(id).messages);
  }

  async list(_extraCwds?: string[]): Promise<IndexedSessionInfoDto[]> {
    return [...this.records.values()].map(({ state, messages }) => ({
      id: state.sessionId, path: state.sessionFile, title: state.sessionTitle,
      cwd: state.cwd, harnessId: this.harness.id, isCurrent: false,
      created: new Date(0).toISOString(), modified: new Date(0).toISOString(),
      messageCount: messages.length,
    }));
  }

  async prompt(id: string, input: IndexedSessionPromptInput): Promise<{
    sessionId: string; admission: 'confirmed';
  }> {
    const record = this.record(id);
    record.messages.push({ role: 'user', text: input.message });
    record.messages.push({ role: 'assistant', text: 'Synthetic response, not inference.', isError: false });
    record.state.stats.userMessages++;
    record.state.stats.assistantMessages++;
    record.state.stats.totalMessages = record.state.stats.conversationMessages = record.messages.length;
    return { sessionId: id, admission: 'confirmed' };
  }

  async abort(id: string, _waitFor?: 'idle', _expectedExecutionId?: string): Promise<{
    sessionId: string; idle: true;
  }> {
    this.record(id);
    return { sessionId: id, idle: true };
  }
}

const plugin: HarnessPlugin = host => {
  const guidance: string = host.guidance;
  if (!guidance.includes('/api/artifacts/')) throw Error('Missing host guidance');
  return host.sessions(new SyntheticIndex());
};
export default plugin;
