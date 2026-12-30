import { expect, it, vi } from 'vitest';
import { HarnessSessionService } from '../../server/session/harnessService.js';
import { HarnessRegistry } from '../../server/session/harnessRegistry.js';
import { createHostSessionEventHandler } from '../../server/session/hostEvents.js';
import { SessionActivity } from '../../server/session/activity.js';
import type { LoadedHarnesses } from '../../server/harnesses/load.js';
import type { Provider, WebFeatures } from '../../server/harnesses/provider.js';
import type { BaseSessionStateDto, SessionServiceEvent } from '../../server/session/dto.js';
import type { PreviewSeeds, PreviewSequence } from '../../server/session/responsePreview.js';

const aId = '11111111-1111-4111-8111-111111111111';
const bId = '22222222-2222-4222-8222-222222222222';
const missingId = '33333333-3333-4333-8333-333333333333';
const cwd = '/synthetic/indexed-routing';
const approvalId = 'opaque-indexed-approval';
const sequence: PreviewSequence = { latest: () => 7, interval: () => 'clean' };

function indexed(id: string, ids: string[], options: Partial<Provider> = {}) {
  const listeners = new Set<(event: SessionServiceEvent) => void>();
  const capabilities = {
    harness: id,
    queue: false,
    steering: false,
    followUp: false,
    thinkingLevel: false,
    tree: false,
    compaction: false,
    retry: false,
    bash: false,
    extensions: false,
    interactions: true,
  };
  const state = async (sessionId: string): Promise<BaseSessionStateDto> => ({
    sessionId,
    harnessId: id,
    cwd,
    sessionFile: `${id}:${sessionId}`,
    sessionTitle: id,
    capabilities,
    isStreaming: false,
    isRetrying: false,
    isCompacting: false,
    stats: {
      userMessages: 0,
      assistantMessages: 0,
      toolResults: 0,
      totalMessages: 0,
      conversationMessages: 0,
    },
  });
  const subscribe = vi.fn((listener: (event: SessionServiceEvent) => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  });
  const provider: Provider = Object.freeze({
    harness: { id, name: id, enabled: true, available: true, capabilities },
    locate: vi.fn(async (sessionId: string) => (ids.includes(sessionId) ? { cwd } : undefined)),
    start: async () => ({ sessionId: ids[0]! }),
    list: async () =>
      ids.map((sessionId) => ({ id: sessionId, cwd, path: `${id}:${sessionId}`, modified: '2026-01-01' })),
    create: async () => state(ids[0]!),
    open: state,
    state,
    messages: async () => [],
    prompt: async (sessionId) => ({ sessionId }),
    abort: async (sessionId) => ({ sessionId }),
    subscribe,
    ...options,
  });
  return {
    provider,
    subscribe,
    emit(event: SessionServiceEvent) {
      for (const listener of listeners) listener(event);
    },
  };
}

function webFor(sessionId: string) {
  const respond = vi.fn(() => true);
  const read = vi.fn(async (ids: string[]): Promise<PreviewSeeds> => ({
    previews: Object.fromEntries(
      ids.map((id) => [id, { status: id === sessionId ? 'empty' : 'unavailable' }]),
    ),
    watermarks: Object.fromEntries(ids.map((id) => [id, 7])),
    retryIds: [],
  }));
  // Only the live-interaction and preview ports are exercised. No SDK runtime,
  // extension platform, files, provider process, credentials or model is used.
  const web = {
    sessionForId: (id: string) =>
      id === sessionId ? { sessionId, sessionFile: `web:${sessionId}` } : undefined,
    lifecycleSnapshot: () => ({ liveSessions: [{ sessionId }], viewerLeases: [] }),
    interactions: (id: string) => (id === sessionId ? [{ id: approvalId }] : []),
    respondInteraction: respond,
    responsePreviews: { read },
  } as unknown as WebFeatures;
  return { web, respond, read };
}

// Widen only the additive runtime hint so this RED test compiles before the
// optional second argument lands. This still invokes the real service method.
type RoutingService = Omit<HarnessSessionService, 'runtime'> & {
  runtime(id: string, harnessId?: string): ReturnType<HarnessSessionService['runtime']>;
};

function serviceFor(providers: Provider[], defaultProvider = providers[0]!) {
  const host: LoadedHarnesses = {
    registry: new HarnessRegistry([], '/synthetic/indexed-routing/unused-bindings.json'),
    harnesses: new Map(providers.map((provider) => [provider.harness.id, provider])),
    defaultHarness: defaultProvider,
    finalizeCreatedSession: async () => undefined,
  };
  const service: RoutingService = new HarnessSessionService(host);
  return service;
}

it.each(['legacy', 'explicit'] as const)(
  'R1: %s-first approval cannot bypass a cold indexed ownership conflict',
  async (first) => {
    const live = webFor(aId);
    const a = indexed('orchard', [aId], { web: live.web, respondInteraction: live.respond });
    const b = indexed('meadow', [aId]); // Cold index: no live session or web runtime.
    const service = serviceFor([a.provider, b.provider]);
    const explicit = { id: approvalId, sessionId: aId, choiceID: 'approve' };
    const legacy = { id: approvalId, choiceID: 'approve' };
    expect(await service.respondInteraction(first === 'legacy' ? legacy : explicit)).toBe(false);
    await expect(service.open(aId)).rejects.toMatchObject({ status: 409 });
    expect(service.web.live(aId)).toBeUndefined();
    expect(await service.respondInteraction(first === 'legacy' ? explicit : legacy)).toBe(false);
    expect(live.respond).not.toHaveBeenCalled();
  },
);

it('R1 positive control: a uniquely owned live approval still accepts explicit and legacy identities', async () => {
  const live = webFor(aId);
  const a = indexed('orchard', [aId], { web: live.web, respondInteraction: live.respond });
  const b = indexed('meadow', [bId]);
  const service = serviceFor([a.provider, b.provider]);
  expect(await service.respondInteraction({ id: approvalId, choiceID: 'approve' })).toBe(true);
  expect(await service.respondInteraction({ id: approvalId, sessionId: aId, choiceID: 'approve' })).toBe(
    true,
  );
  expect(live.respond).toHaveBeenCalledTimes(2);
});

function browserEvents(service: RoutingService) {
  const values: unknown[] = [];
  const barriers = new Map<string, () => void>();
  const handler = createHostSessionEventHandler({
    sessionForId: () => undefined,
    projectState: () => {
      throw new Error('Unexpected SDK state projection');
    },
    webUiEntries: () => ({ webContributions: [] }),
    sessionActivity: new SessionActivity(
      () => undefined,
      () => false,
      () => false,
    ),
    markSessionUnreadCompleted: () => {},
    broadcast(value) {
      values.push(value);
      if (value && typeof value === 'object' && 'barrier' in value && typeof value.barrier === 'string') {
        barriers.get(value.barrier)?.();
      }
    },
  });
  const unsubscribe = service.subscribe(handler);
  return {
    values,
    unsubscribe,
    barrier(key: string) {
      return new Promise<void>((resolve) => {
        barriers.set(key, resolve);
      });
    },
  };
}
const wire = (sessionId: string, barrier?: string): SessionServiceEvent => ({
  type: 'wire',
  value: { type: 'session_deleted', sessionId, ...(barrier ? { barrier } : {}) },
});

it('R2: disabled indexed providers are never subscribed and cannot broadcast', async () => {
  const a = indexed('orchard', [aId]);
  const disabled = indexed('disabled', [bId], {
    harness: {
      ...a.provider.harness,
      id: 'disabled',
      enabled: false,
      capabilities: { ...a.provider.harness.capabilities, harness: 'disabled' },
    },
  });
  const service = serviceFor([a.provider, disabled.provider]);
  const browser = browserEvents(service);
  try {
    const observed = browser.barrier('genuine');
    disabled.emit(wire(aId));
    a.emit(wire(aId, 'genuine'));
    await observed; // The genuine delivered event is the observable drain barrier.
    expect(disabled.subscribe).not.toHaveBeenCalled();
    expect(browser.values).toEqual([wire(aId, 'genuine').value]);
  } finally {
    browser.unsubscribe();
  }
});

it('R2: enabled issuers cannot broadcast another indexed owner’s ID; genuine owner events survive', async () => {
  const a = indexed('orchard', [aId]);
  const b = indexed('meadow', [bId]);
  const service = serviceFor([a.provider, b.provider]);
  await Promise.all([service.state(aId), service.state(bId)]);
  const browser = browserEvents(service);
  try {
    const observed = Promise.all([browser.barrier('a'), browser.barrier('b')]);
    a.emit(wire(bId));
    a.emit(wire(aId, 'a'));
    b.emit(wire(bId, 'b'));
    await observed;
    expect(browser.values).toHaveLength(2);
    expect(browser.values).toEqual(expect.arrayContaining([wire(aId, 'a').value, wire(bId, 'b').value]));
  } finally {
    browser.unsubscribe();
  }
});

it('R3: a missing member of a multi-index preview batch is unavailable without discarding valid previews', async () => {
  const live = webFor(aId);
  const a = indexed('orchard', [aId], { web: live.web });
  const b = indexed('meadow', [bId]);
  const service = serviceFor([a.provider, b.provider]);
  const result = await service.web.previews([aId, missingId], sequence);
  expect(result.previews[aId]).toEqual({ status: 'empty' });
  expect(result.watermarks[aId]).toBe(7);
  expect(result.previews[missingId]).toEqual({ status: 'unavailable' });
  expect(live.read).toHaveBeenCalledOnce();
  expect(live.read.mock.calls[0]![0]).toContain(aId);
});

it('R4: the real listing path retains the independent indexed owner’s runtime rather than the default peer', async () => {
  const running = {
    loaded: true,
    isRunning: true,
    isStreaming: true,
    isRetrying: false,
    isCompacting: false,
    pendingMessageCount: 2,
  };
  const runtime = vi.fn(() => running);
  const defaultRuntime = vi.fn(() => ({ ...running, isRunning: false }));
  const a = indexed('orchard', [aId], { runtime });
  const b = indexed('meadow', [bId], { runtime: defaultRuntime });
  const service = serviceFor([b.provider, a.provider], b.provider);
  const row = (await service.list()).find((row) => row.id === aId)!;
  expect(row.harnessId).toBe('orchard');
  expect(service.runtime(aId, row.harnessId)).toEqual(running);
  expect(runtime).toHaveBeenCalledExactlyOnceWith(aId);
  expect(defaultRuntime).not.toHaveBeenCalled();
});
