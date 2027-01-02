import { expect, it, vi } from 'vitest';
import { checkSessionAdapter } from '../../server/harnesses/testing.js';
import type {
  AdapterPromptInput,
  ModelDto,
  PromptReceiptDto,
  SessionAdapter,
  SessionHandle,
  SessionSnapshotDto,
} from '../../server/harnesses/index.js';

const model: ModelDto = { provider: 'fake', id: 'effective', name: 'Effective', reasoning: false };
function fixture(current: ModelDto | undefined = model) {
  const state: SessionSnapshotDto = {
    sessionId: 'harness-contract-check',
    sessionTitle: 'Contract fixture',
    harnessId: 'fake',
    cwd: '/isolated',
    nativeSession: {
      harnessId: 'fake',
      sessionId: 'native',
      persistence: 'persistent',
      status: 'unmaterialized',
    },
    capabilities: {
      harness: 'fake',
      queue: false,
      steering: false,
      followUp: false,
      thinkingLevel: false,
      tree: false,
      compaction: false,
      retry: false,
      bash: false,
      extensions: false,
      interactions: false,
    },
    isRetrying: false,
    isCompacting: false,
    stats: { userMessages: 0, assistantMessages: 0, toolResults: 0, totalMessages: 0 },
    phase: 'idle',
    activity: 'idle',
    isStreaming: false,
    pendingInteractions: [],
    model: { ...model },
  };
  const unsubscribe = vi.fn();
  const handle = {
    sessionId: state.sessionId,
    harnessId: 'fake',
    state: () => state,
    messages: vi.fn(async () => []),
    subscribe: vi.fn(() => unsubscribe),
    dispose: vi.fn(async () => {}),
    prompt: vi.fn(async (input: AdapterPromptInput): Promise<PromptReceiptDto> => ({
      sessionId: state.sessionId,
      executionId: input.executionId,
      acknowledgement: 'accepted',
    })),
  } satisfies Partial<SessionHandle>;
  const adapter = {
    webIdentity: 'host',
    harness: { id: 'fake' },
    modelCatalog: vi.fn(async () => ({
      cwd: '/isolated',
      current,
      models: [],
      thinkingLevel: '',
      thinkingLevels: [],
    })),
    create: vi.fn(async () => handle),
    open: vi.fn(),
    list: vi.fn(async () => []),
  } as unknown as SessionAdapter;
  return { adapter, handle, state, unsubscribe };
}
const options = { cwd: '/isolated', firstTurn: { message: 'Scripted input only', timeoutMs: 100 } };

it('checks confirmed admission and identity, not full DTO or completion', async () => {
  const f = fixture();
  f.state.model = { ...model, reasoning: true, thinkingLevels: ['high'] };
  await checkSessionAdapter(f.adapter, options);
  expect(f.adapter.modelCatalog).toHaveBeenCalledExactlyOnceWith('/isolated');
  expect(f.handle.prompt).toHaveBeenCalledOnce();
  expect(f.handle.prompt).toHaveBeenCalledWith(
    expect.objectContaining({ message: options.firstTurn.message, attachments: [], mode: 'prompt' }),
  );
  expect(f.unsubscribe).toHaveBeenCalledOnce();
  expect(f.handle.dispose).toHaveBeenCalledOnce();
});
it.each(['provider', 'id', 'name'] as const)('rejects a mismatching %s', async (key) => {
  const f = fixture();
  f.state.model = { ...model, [key]: 'different' };
  await expect(checkSessionAdapter(f.adapter, options)).rejects.toThrow(`model.${key}`);
  expect(f.handle.dispose).toHaveBeenCalledOnce();
});
it('allows an unknown draft current to resolve at admission', async () => {
  const f = fixture();
  vi.mocked(f.adapter.modelCatalog!).mockResolvedValue({
    cwd: '/isolated',
    models: [],
    thinkingLevel: '',
    thinkingLevels: [],
  });
  await checkSessionAdapter(f.adapter, options);
});
it('reuses the prepared owner when there is no standalone catalog', async () => {
  const f = fixture();
  delete f.adapter.modelCatalog;
  f.adapter.prepareDraft = vi.fn(async () => f.handle as unknown as SessionHandle);
  await checkSessionAdapter(f.adapter, options);
  expect(f.adapter.prepareDraft).toHaveBeenCalledOnce();
  expect(f.adapter.create).not.toHaveBeenCalled();
  expect(f.handle.prompt).toHaveBeenCalledOnce();
});
it('checks the initial preview even when the adapter also prepares a retained draft', async () => {
  const f = fixture({ ...model, id: 'catalog-default' });
  f.adapter.prepareDraft = vi.fn(async () => f.handle as unknown as SessionHandle);
  await expect(checkSessionAdapter(f.adapter, options)).rejects.toThrow('model.id');
  expect(f.adapter.modelCatalog).toHaveBeenCalledOnce();
  expect(f.adapter.create).not.toHaveBeenCalled();
  expect(f.handle.dispose).toHaveBeenCalledOnce();
});
it('checks the prepared catalog current rather than silently trusting state', async () => {
  const f = fixture();
  const list = vi.fn(async () => ({
    cwd: '/isolated',
    current: { ...model, name: 'Different preview' },
    models: [],
    thinkingLevel: '',
    thinkingLevels: [],
  }));
  Object.assign(f.handle, { modelOperations: { list } });
  f.adapter.prepareDraft = vi.fn(async () => f.handle as unknown as SessionHandle);
  await expect(checkSessionAdapter(f.adapter, options)).rejects.toThrow('model.name');
  expect(list).toHaveBeenCalledOnce();
  expect(f.handle.dispose).toHaveBeenCalledOnce();
});
it.each([null, {}, { ...model, provider: '' }, { ...model, id: null }, { ...model, name: '  ' }])(
  'rejects malformed supplied current %j without prompting',
  async (current) => {
    const f = fixture(current as ModelDto);
    await expect(checkSessionAdapter(f.adapter, options)).rejects.toThrow('draft current.');
    expect(f.adapter.create).not.toHaveBeenCalled();
    expect(f.handle.prompt).not.toHaveBeenCalled();
  },
);
it.each(['pending', 'not-exposed'] as const)(
  'does not treat %s as confirmed admission',
  async (acknowledgement) => {
    const f = fixture();
    f.handle.prompt.mockImplementation(async (input) => ({
      sessionId: f.state.sessionId,
      executionId: input.executionId,
      acknowledgement,
    }));
    await expect(checkSessionAdapter(f.adapter, options)).rejects.toThrow('confirmed native admission');
    expect(f.handle.prompt).toHaveBeenCalledOnce();
    expect(f.handle.dispose).toHaveBeenCalledOnce();
  },
);
it.each(['sessionId', 'executionId'] as const)('rejects an unrelated receipt %s', async (key) => {
  const f = fixture();
  f.handle.prompt.mockImplementation(async (input) => ({
    sessionId: f.state.sessionId,
    executionId: input.executionId,
    acknowledgement: 'accepted',
    [key]: 'other',
  }));
  await expect(checkSessionAdapter(f.adapter, options)).rejects.toThrow(`match ${key}`);
  expect(f.handle.dispose).toHaveBeenCalledOnce();
});
it('cleans up after definitive refusal without retrying', async () => {
  const f = fixture();
  f.handle.prompt.mockRejectedValue(new Error('scripted refusal'));
  await expect(checkSessionAdapter(f.adapter, options)).rejects.toThrow('scripted refusal');
  expect(f.handle.prompt).toHaveBeenCalledOnce();
  expect(f.handle.dispose).toHaveBeenCalledOnce();
});
it('bounds an uncertain prompt and still cleans up', async () => {
  const f = fixture();
  f.handle.prompt.mockImplementation(() => new Promise(() => {}));
  await expect(
    checkSessionAdapter(f.adapter, { ...options, firstTurn: { message: 'Scripted input', timeoutMs: 10 } }),
  ).rejects.toThrow('timed out');
  expect(f.unsubscribe).toHaveBeenCalledOnce();
  expect(f.handle.dispose).toHaveBeenCalledOnce();
});
it('retires a late-created owner after timeout without prompting it', async () => {
  const f = fixture();
  let resolve!: (handle: SessionHandle) => void;
  vi.mocked(f.adapter.create).mockImplementation(
    () =>
      new Promise<SessionHandle>((done) => {
        resolve = done;
      }),
  );
  await expect(
    checkSessionAdapter(f.adapter, { ...options, firstTurn: { message: 'Scripted input', timeoutMs: 10 } }),
  ).rejects.toThrow('timed out');
  resolve(f.handle as unknown as SessionHandle);
  await vi.waitFor(() => expect(f.handle.dispose).toHaveBeenCalledOnce());
  expect(f.handle.prompt).not.toHaveBeenCalled();
});
it('default mode creates one empty owner without discovery, preparation or a prompt', async () => {
  const f = fixture();
  f.adapter.prepareDraft = vi.fn();
  await checkSessionAdapter(f.adapter, { cwd: '/isolated' });
  expect(f.adapter.create).toHaveBeenCalledOnce();
  expect(f.adapter.modelCatalog).not.toHaveBeenCalled();
  expect(f.adapter.prepareDraft).not.toHaveBeenCalled();
  expect(f.handle.prompt).not.toHaveBeenCalled();
  expect(f.handle.dispose).toHaveBeenCalledOnce();
});
it('uses the validated fixture message even if the caller changes options during discovery', async () => {
  const f = fixture();
  const firstTurn = { ...options.firstTurn };
  const checking = checkSessionAdapter(f.adapter, { cwd: options.cwd, firstTurn });
  firstTurn.message = 'Replacement';
  await checking;
  expect(f.handle.prompt).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: options.firstTurn.message }),
  );
});
it.each([
  {},
  { message: '' },
  { message: '  ' },
  { message: 'probe', timeoutMs: 0 },
  { message: 'probe', timeoutMs: Infinity },
  null,
])('rejects invalid opt-in %j before adapter calls', async (firstTurn) => {
  const f = fixture();
  await expect(checkSessionAdapter(f.adapter, { cwd: '/isolated', firstTurn } as never)).rejects.toThrow();
  expect(f.adapter.create).not.toHaveBeenCalled();
  expect(f.adapter.modelCatalog).not.toHaveBeenCalled();
  expect(f.handle.prompt).not.toHaveBeenCalled();
});
