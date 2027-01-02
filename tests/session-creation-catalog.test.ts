import { afterEach, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { transpileModule } from 'typescript';
import { createSessionCreation, validCreationHarness } from '../src/sessions/sessionCreation.js';
import { validCreationIcon } from '../src/sessions/sessionCreationIcon.js';

afterEach(() => vi.unstubAllGlobals());
const pi = { id: 'pi', name: 'Pi', promptName: 'pi', available: true, deferred: false, legacyDefaultRequest: true };
const codex = { id: 'codex', name: 'Codex', available: true, deferred: true };
const fourAgents = [pi, codex, { ...codex, id: 'research', name: 'Research' }, { ...codex, id: 'workshop', name: 'Workshop' }];
const fifth = { ...codex, id: 'studio', name: 'Studio' };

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

// A small DOM double keeps controller tests independent of a browser or a DOM package.
function pickerDom() {
 class Element {
  id = ''; hidden = false; disabled = false; value = ''; textContent = ''; title = ''; type = ''; inert = false;
  placeholder = ''; dataset: Record<string, string> = {}; children: Element[] = []; parent?: Element;
  attributes = new Map<string, string>(); onclick?: (event: { detail: number }) => void; onchange?: () => void;
  className = ''; focus = vi.fn();
  dispatchEvent(_event: Event) { this.onchange?.(); return true; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  removeAttribute(name: string) { this.attributes.delete(name); }
  append(...nodes: Element[]) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  replaceChildren(...nodes: Element[]) { this.children = []; this.append(...nodes); }
  before(node: Element) { const parent = this.parent!; node.parent = parent; parent.children.splice(parent.children.indexOf(this), 0, node); }
  contains(node: Element) { return this === node || this.children.some(child => child.contains(node)); }
  querySelector(selector: string): Element | undefined { return this.children.find(child => selector === '.emptyWorkspaceControls' ? child.className === 'emptyWorkspaceControls' : child.id === selector.slice(1)) ?? this.children.map(child => child.querySelector(selector)).find(Boolean); }
 }
 const body = new Element(), chooser = new Element(), inner = new Element(), workspace = new Element(), select = new Element(), prompt = new Element(), form = new Element(), notice = new Element();
 chooser.id = 'emptyCwdChooser'; inner.className = 'emptyCwdInner'; workspace.className = 'emptyWorkspaceControls'; select.id = 'harnessSelect'; prompt.id = 'prompt'; form.id = 'promptForm'; notice.id = 'harnessLifetime';
 body.append(chooser, form); chooser.append(inner); inner.append(workspace, notice); workspace.append(select); form.append(prompt);
 const document = { body, activeElement: body, getElementById: (id: string) => body.querySelector(`#${id}`), createElement: () => new Element(), createElementNS: () => new Element() };
 vi.stubGlobal('document', document);
 vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
 vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
 vi.stubGlobal('navigator', { maxTouchPoints: 1 });
 vi.stubGlobal('HTMLElement', Element);
 vi.stubGlobal('HTMLInputElement', class extends Element {});
 vi.stubGlobal('HTMLTextAreaElement', Element);
 vi.stubGlobal('HTMLSelectElement', Element);
 return { document, chooser, inner, workspace, select, prompt, form, notice, rail: () => document.getElementById('sessionAgents') };
}
async function setupPicker(catalog: any[] = [pi, codex], defaultHarnessId = 'pi') {
 const dom = pickerDom();
 vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ defaultHarnessId, harnesses: catalog }) })));
 const view: any = { harnessId: 'pi', cwd: '/workspace', isCreationDraft: true, stats: { conversationMessages: 0 }, runtime: {} };
 const configure = vi.fn(async (id: string) => { view.harnessId = id; });
 const onError = vi.fn();
 const creation = createSessionCreation({ api: { headers: () => ({}) } as any, view: () => view, configure, onError });
 creation.initialize(); await creation.selectedHarness();
 return { ...dom, view, configure, onError, creation };
}

it.each([
 { name: 'one harness', catalog: [pi], hidden: true, segmented: false },
 { name: 'two harnesses', catalog: [pi, codex], hidden: false, segmented: true },
 { name: 'three harnesses', catalog: [pi, codex, { ...codex, id: 'external' }], hidden: false, segmented: true },
 { name: 'four harnesses', catalog: fourAgents, hidden: false, segmented: true },
 { name: 'five harnesses', catalog: [...fourAgents, fifth], hidden: false, segmented: false },
 { name: 'four enabled and one disabled', catalog: [...fourAgents, { ...fifth, enabled: false }], hidden: false, segmented: true },
 { name: 'four available and one missing', catalog: [...fourAgents, { ...fifth, available: false }], hidden: false, segmented: true },
 { name: 'unavailable second harness', catalog: [pi, { ...codex, available: false }], hidden: true, segmented: false },
 { name: 'disabled second harness', catalog: [pi, { ...codex, enabled: false }], hidden: true, segmented: false },
])('uses a single visible picker for $name', async ({ catalog, hidden, segmented }) => {
 const { rail, select, inner, workspace, creation, view } = await setupPicker(catalog);
 expect(rail()).toBeDefined();
 expect(inner.children.indexOf(rail()!)).toBeLessThan(inner.children.indexOf(workspace));
 expect(rail()!.hidden).toBe(!segmented);
 expect(select.hidden).toBe(hidden || segmented);
 expect(select.value).toBe('pi');
 view.creationLocked = true; creation.refresh();
 expect(rail()!.hidden).toBe(true); expect(select.hidden).toBe(true); expect(select.disabled).toBe(true);
});

it('configures once through the canonical select and preserves draft/cwd while busy', async () => {
 const { rail, prompt, form, select, view, configure, creation } = await setupPicker();
 prompt.value = 'Keep my draft';
 let finish!: () => void;
 configure.mockImplementationOnce(async id => { await new Promise<void>(resolve => { finish = resolve; }); view.harnessId = id; });
 const buttons = rail()!.children;
 expect(buttons[0].getAttribute('aria-pressed')).toBe('true');
 buttons[1].onclick!({ detail: 1 });
 expect(configure).toHaveBeenCalledExactlyOnceWith('codex', '/workspace');
 expect(select.disabled).toBe(true); expect(form.inert).toBe(true);
 expect(buttons.every(button => button.disabled)).toBe(true);
 buttons[0].onclick!({ detail: 1 }); expect(configure).toHaveBeenCalledTimes(1);
 finish(); await vi.waitFor(() => expect(form.inert).toBe(false));
 expect(select.value).toBe('codex'); expect(buttons[1].getAttribute('aria-pressed')).toBe('true');
 expect(prompt.value).toBe('Keep my draft'); expect(view.cwd).toBe('/workspace'); expect(prompt.focus).not.toHaveBeenCalled();
 view.runtime.isRunning = true; creation.refresh();
 expect(rail()!.hidden).toBe(true); expect(select.disabled).toBe(true);
 view.runtime.isRunning = false; view.runtime.isStreaming = true; creation.refresh();
 expect(rail()!.hidden).toBe(true); expect(select.disabled).toBe(true);
});

it('keeps unavailable choices discoverable and rejects locked, same-agent and unavailable clicks', async () => {
 const { rail, configure, creation, view } = await setupPicker([pi, codex, { id: 'external', name: 'External', available: false, unavailableReason: 'Install External first' }]);
 const [selected, , unavailable] = rail()!.children;
 expect(unavailable.disabled).toBe(true); expect(unavailable.title).toBe('Install External first');
 selected.onclick!({ detail: 0 }); unavailable.onclick!({ detail: 0 });
 expect(configure).not.toHaveBeenCalled();
 view.creationLocked = true; creation.refresh(); rail()!.children[1].onclick!({ detail: 0 });
 expect(configure).not.toHaveBeenCalled();
});

it.each(['deferred', 'supported', 'unsupported'] as const)('only warns accessibly for unsupported recovery (%s)', async status => {
 const reason = 'This agent cannot reopen conversations.';
 const { rail, notice, select } = await setupPicker([{ ...pi, capabilities: { lifecycle: { coldOpen: { status, reason } } } }, codex]);
 expect(notice.hidden).toBe(status !== 'unsupported');
 expect(select.getAttribute('aria-describedby')).toBe(status === 'unsupported' ? 'harnessLifetime' : null);
 expect(rail()!.children[0].getAttribute('aria-describedby')).toBe(status === 'unsupported' ? 'harnessLifetime' : null);
 if (status === 'unsupported') expect(notice.textContent).toBe(reason);
});

it('never lets an unavailable registration displace a selectable tab', async () => {
 const { select, rail } = await setupPicker([{ ...fifth, available: false }, ...fourAgents]);
 expect(rail()!.children.map(button => button.dataset.agent)).toEqual(fourAgents.map(agent => agent.id));
 expect(select.children[0].disabled).toBe(true);
});

it('uses the same configuration handler for the generic five-agent select', async () => {
 const { select, rail, configure, view, creation } = await setupPicker([...fourAgents, fifth]);
 expect(select.hidden).toBe(false); expect(rail()!.hidden).toBe(true);
 expect(select.children.map(option => option.value)).toEqual(['pi', 'codex', 'research', 'workshop', 'studio']);
 select.value = 'research'; select.onchange!();
 await vi.waitFor(() => expect(select.disabled).toBe(false));
 expect(configure).toHaveBeenCalledExactlyOnceWith('research', '/workspace');
 expect(select.value).toBe('research');
 view.creationLocked = true; creation.refresh(); select.value = 'pi'; select.onchange!();
 expect(configure).toHaveBeenCalledTimes(1); expect(select.value).toBe('research');
});

it('reports failed configuration, unlocks both controls and retains the prompt', async () => {
 const { rail, select, prompt, form, configure, onError } = await setupPicker();
 prompt.value = 'Keep even on error'; configure.mockRejectedValueOnce(new Error('Agent unavailable now'));
 rail()!.children[1].onclick!({ detail: 1 });
 await vi.waitFor(() => expect(form.inert).toBe(false));
 expect(onError).toHaveBeenCalledExactlyOnceWith('Agent unavailable now');
 expect(select.value).toBe('pi'); expect(rail()!.children[0].getAttribute('aria-pressed')).toBe('true');
 expect(prompt.value).toBe('Keep even on error'); expect(select.disabled).toBe(false);
});

it.each([0, 1])('returns desktop prompt focus only after pointer activation (detail %s)', async detail => {
 const { document, rail, prompt, select } = await setupPicker();
 vi.stubGlobal('window', { matchMedia: () => ({ matches: false }) });
 vi.stubGlobal('navigator', { maxTouchPoints: 0 });
 document.activeElement = rail()!.children[1];
 rail()!.children[1].onclick!({ detail });
 await vi.waitFor(() => expect(select.disabled).toBe(false));
 expect(prompt.focus).toHaveBeenCalledTimes(detail);
});

it.each([true, false])('does not assign Pi or edit an existing ownerless view with a Pi-free catalog (draft %s)', async isCreationDraft => {
 const external = { id: 'external', name: 'External', available: true, deferred: false };
 const { view, creation, select, rail, prompt, configure } = await setupPicker([codex, external], 'codex');
 delete view.harnessId; view.isCreationDraft = isCreationDraft;
 creation.refresh();
 expect(await creation.selectedHarness()).toBe('codex');
 expect(prompt.placeholder).toBe('Ask…');
 expect(select.disabled).toBe(true);
 expect(rail()!.hidden).toBe(true);
 rail()!.children[1].onclick!({ detail: 0 });
 expect(configure).not.toHaveBeenCalled();
 view.capabilities = { harness: 'codex' }; view.isCreationDraft = true;
 creation.refresh();
 expect(prompt.placeholder).toBe('Ask Codex…');
 expect(select.disabled).toBe(false);
});

it('retains the legacy Pi prompt without a catalog', () => {
 const { prompt } = pickerDom();
 const creation = createSessionCreation({ api: { headers: () => ({}) } as any, view: () => undefined, configure: async () => {}, onError: () => {} });
 creation.refresh();
 expect(prompt.placeholder).toBe('Ask pi…');
 expect(creation.selectedHarness()).toBe('pi');
});

it.each([undefined, 'codex'])('never substitutes Pi when changing the folder of a draft owned by %s', async harnessId => {
 const source = await readFile(new URL('../src/sessions/sessionDrawer.ts', import.meta.url), 'utf8');
 const body = source.slice(source.indexOf('  async function selectSessionCwd('), source.indexOf('  function openFolderPicker('));
 const javascript = transpileModule(body + '\nreturn selectSessionCwd;', {}).outputText;
 const configure = vi.fn(async () => {});
 const addMessage = vi.fn();
 const selectCwd = new Function('state', 'configureEmptySession', 'addMessage', javascript)({ currentSessionId: 'draft', sessionsById: { draft: { isCreationDraft: true, harnessId } } }, configure, addMessage);
 await selectCwd('/new-workspace');
 if (harnessId) {
  expect(configure).toHaveBeenCalledExactlyOnceWith(harnessId, '/new-workspace');
  expect(addMessage).not.toHaveBeenCalled();
 } else {
  expect(configure).not.toHaveBeenCalled();
  expect(addMessage).toHaveBeenCalledWith('system', expect.stringMatching(/agent.*refresh/i), 'error');
 }
});

it('uses descriptor glyphs and prompt names without trusting markup or matching agent IDs', async () => {
 const { rail, creation, view, prompt } = await setupPicker([
  { ...codex, id: 'garden', promptName: 'Gardener', icon: { path: 'M2 3h4v6Z', filled: true, weight: 2.2 } },
  { ...pi, icon: { path: '<script>unsafe()</script>' } },
 ], 'garden');
 view.harnessId = 'garden'; creation.refresh();
 expect(prompt.placeholder).toBe('Ask Gardener…');
 const icons = rail()!.children.map(b => b.children[0].children[0]);
 expect(icons[0]?.getAttribute('d')).toBe('M2 3h4v6Z');
 expect(icons[0]?.getAttribute('fill')).toBe('currentColor');
 expect(rail()!.children[0].children[0].getAttribute('stroke-width')).toBe('2.2');
 expect(icons[1]?.getAttribute('d')).toMatch(/^M/);
});

it('preserves the legacy Pi-default new-session wire shape', async () => {
 vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ defaultHarnessId: 'pi', harnesses: [pi] }) })));
 const creation = createSessionCreation({ api: { headers: () => ({}) } as any, view: () => undefined, configure: async () => {}, onError: () => {} });
 creation.initialize();
 expect(await creation.selectedHarness()).toBe('pi');
 expect(creation.creationRequest('pi')).toEqual({});
});

it('does not infer legacy wire omission or draft lifecycle from an adapter ID', async () => {
 const { creation, view, select, prompt } = await setupPicker([
  { id: 'pi', name: 'Renamed adapter', available: true }, codex,
 ]);
 expect(creation.creationRequest('pi')).toEqual({ harnessId: 'pi' });
 expect(prompt.placeholder).toBe('Ask Renamed adapter…');
 view.isCreationDraft = false; creation.refresh();
 expect(select.disabled).toBe(true);
});

it.each(['', ' '.repeat(2001), { unsafe: true }])('ignores malformed or oversized prompt names: %j', async promptName => {
 const { prompt } = await setupPicker([{ ...pi, promptName }, codex]);
 expect(prompt.placeholder).toBe('Ask Pi…');
});

it('allows any default descriptor to explicitly advertise legacy wire compatibility', async () => {
 const external = { id: 'external', name: 'External', available: true, deferred: false, legacyDefaultRequest: true };
 const { creation } = await setupPicker([external, pi], 'external');
 expect(creation.creationRequest('external')).toEqual({});
 expect(creation.creationRequest('pi')).toEqual({ harnessId: 'pi' });
});

it.each([
 { path: '<script>unsafe()</script>' }, { path: 'M0 0\" onload=\"unsafe()' },
 { path: 'M0 0L' }, { path: 'M0 0C1 2 3' }, { path: 'M0 0A1 1 0 2 0 4 4' },
 { path: 'M0 0A-1 1 0 0 0 4 4' }, { path: 'M0 0L1e999 2' },
 { path: 'M,0 0' }, { path: 'M0,,0' }, { path: 'M0 0,' },
 { path: 'L0 0' }, { path: 'M0 0' + ' '.repeat(2000) },
 { path: 'M0 0', filled: 'true' }, { path: 'M0 0', weight: NaN },
 { path: 'M0 0', weight: 0 }, { path: 'M0 0', weight: 25 },
])('rejects malformed/unbounded icon metadata and renders an inert terminal instead: %j', async icon => {
 expect(validCreationIcon(icon)).toBe(false);
 const { rail } = await setupPicker([{ ...pi, icon }, codex]);
 const svg = rail()!.children[0].children[0];
 expect(svg.children).toHaveLength(1);
 expect(svg.children[0].getAttribute('d')).toMatch(/^M6 9/);
 expect(svg.children[0].getAttribute('d')).not.toBe(icon.path);
 expect(Object.hasOwn(svg, 'innerHTML')).toBe(false);
});

it('keeps ownerless model operations distinct from real Pi ownership', async () => {
 const source = await readFile(new URL('../src/models/modelSettings.ts', import.meta.url), 'utf8');
 // Exercise the actual operation-key implementation, not a duplicated fallback expression.
 const declaration = source.match(/  function operationKey\([^\n]+/)!;
 const javascript = transpileModule(declaration[0] + '\nreturn operationKey;', {}).outputText;
 const state: any = { currentSessionId: 'session', sessionsById: { session: { cwd: '/workspace' } } };
 const operationKey = new Function('state', javascript)(state);
 const ownerless = operationKey();
 expect(JSON.parse(ownerless)[1]).toBeNull();
 state.sessionsById.session.harnessId = 'pi';
 expect(operationKey()).not.toBe(ownerless);
 delete state.sessionsById.session.harnessId;
 state.sessionsById.session.capabilities = { harness: 'external' };
 expect(JSON.parse(operationKey())[1]).toBe('external');
});

it.each([
 'M2 3h4v6Z', 'm.9 2.3c1 2 3 4 5 6s1 2 3 4q1 2 3 4t1 2',
 'M0 0A4 5 0 1 0 8 9Z', 'M0 0L1e-2 -3.4 5 6',
])('accepts valid SVG path syntax without parsing markup: %s', path => {
 expect(validCreationIcon({ path, filled: false, weight: 2.2 })).toBe(true);
});
