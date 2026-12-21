import { afterEach, expect, it, vi } from 'vitest';
import { createSessionCreation, validCreationHarness } from '../src/sessions/sessionCreation.js';

afterEach(() => vi.unstubAllGlobals());
const pi = { id: 'pi', name: 'Pi', available: true, deferred: false };
const codex = { id: 'codex', name: 'Codex', available: true, deferred: true };

it('uses catalog order instead of preferring Pi when no valid choice remains', () => {
 expect(validCreationHarness([codex, pi])).toBe('codex');
 expect(validCreationHarness([codex, pi], 'removed')).toBe('codex');
 expect(validCreationHarness([codex, pi], 'pi')).toBe('pi');
});

it('honors the configured default independently of catalog order', async () => {
 vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ defaultHarnessId: 'codex', harnesses: [pi, codex] }) })));
 const creation = createSessionCreation({ api: { headers: () => ({}) } as any, view: () => undefined, configure: async () => {}, onError: () => {} });
 creation.initialize();
 expect(await creation.selectedHarness()).toBe('codex');
 expect(creation.creationRequest('codex')).toEqual({ harnessId: 'codex', deferred: true });
 // Explicit Pi selection must not silently route to the server's Codex default.
 expect(creation.creationRequest('pi')).toEqual({ harnessId: 'pi' });
});

it('uses descriptor lifecycle rather than a special native harness name', async () => {
 const external = { id: 'external', name: 'External', available: true, deferred: false };
 vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ defaultHarnessId: 'external', harnesses: [external] }) })));
 const creation = createSessionCreation({ api: { headers: () => ({}) } as any, view: () => undefined, configure: async () => {}, onError: () => {} });
 creation.initialize();
 expect(await creation.selectedHarness()).toBe('external');
 expect(creation.creationRequest('external')).toEqual({ harnessId: 'external' });
});

it.each(['pi', 'removed', 'disabled'])('validates remembered %s against the configured default', async remembered => {
 vi.stubGlobal('localStorage', { getItem: () => remembered });
 vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ defaultHarnessId: 'codex', harnesses: [pi, codex, { id: 'disabled', name: 'Disabled', available: true, enabled: false }] }) })));
 const creation = createSessionCreation({ api: { headers: () => ({}) } as any, view: () => undefined, configure: async () => {}, onError: () => {} });
 creation.initialize();
 const selected = await creation.selectedHarness();
 expect(selected).toBe(remembered === 'pi' ? 'pi' : 'codex');
 expect(creation.creationRequest(selected)).toEqual(remembered === 'pi' ? { harnessId: 'pi' } : { harnessId: 'codex', deferred: true });
});

it.each([
 { name: 'one harness', catalog: [codex], hidden: true },
 { name: 'two harnesses', catalog: [codex, pi], hidden: false },
 { name: 'unavailable second harness', catalog: [codex, { ...pi, available: false }], hidden: true },
 { name: 'disabled second harness', catalog: [codex, { ...pi, enabled: false }], hidden: true },
])('only shows a picker for multiple selectable harnesses ($name)', async ({ catalog, hidden }) => {
 const select = { hidden: true, disabled: false, value: '', replaceChildren: vi.fn() };
 vi.stubGlobal('document', { getElementById: (id: string) => id === 'harnessSelect' ? select : undefined, createElement: () => ({}) });
 vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ defaultHarnessId: 'codex', harnesses: catalog }) })));
 const view: any = { harnessId: 'codex', isCreationDraft: true, stats: { conversationMessages: 0 }, runtime: {} };
 const creation = createSessionCreation({ api: { headers: () => ({}) } as any, view: () => view, configure: async () => {}, onError: () => {} });
 creation.initialize(); await creation.selectedHarness();
 expect(select.hidden).toBe(hidden);
 expect(select.value).toBe('codex');
 view.creationLocked = true; creation.refresh();
 expect(select.hidden).toBe(true); expect(select.disabled).toBe(true);
});

it('preserves the legacy Pi-default new-session wire shape', async () => {
 vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ defaultHarnessId: 'pi', harnesses: [pi] }) })));
 const creation = createSessionCreation({ api: { headers: () => ({}) } as any, view: () => undefined, configure: async () => {}, onError: () => {} });
 creation.initialize();
 expect(await creation.selectedHarness()).toBe('pi');
 expect(creation.creationRequest('pi')).toEqual({});
});
