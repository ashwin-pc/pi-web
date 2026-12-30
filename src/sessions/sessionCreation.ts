import type { ApiClient } from '../app/api.js';
import type { SessionViewState } from '../app/types.js';
import { focusIfKeyboardFriendly } from '../app/focus.js';
import './sessionCreation.css';
export interface CreationHarness {
 id: string;
 name: string;
 available: boolean;
 enabled?: boolean;
 /** Whether the host owns an empty draft until the first prompt. */
 deferred?: boolean;
 unavailableReason?: string;
 capabilities?: { lifecycle?: { coldOpen?: { status: 'supported' | 'deferred' | 'unsupported'; reason?: string } } };
}
// Brand glyphs match the empty-session concept; unknown catalog entries use a terminal.
const agentGlyphs: Record<string, string> = {
 pi: '<path stroke-width="2.2" d="M2.7 8.2C4.2 5.4 5.4 5.2 8 5.2h13M9 5.6l-.6 6.8c-.3 3.5-1.2 5.3-3.3 7M16.1 5.5l-1.1 10c-.5 4.4 3.1 4.8 5.6 2.2"/>',
 codex: '<path d="M10.25 2.8a3.6 3.6 0 0 1 3.5 0l6.1 3.5a3.5 3.5 0 0 1 1.65 3V15a3.5 3.5 0 0 1-1.75 3l-6 3.35a3.6 3.6 0 0 1-3.5 0L4.2 18a3.5 3.5 0 0 1-1.7-3V9.3a3.5 3.5 0 0 1 1.7-3Z"/><path d="m7.3 9 3.35 3-3.35 3m5 .1h4.3" stroke-width="1.95"/>',
 antigravity: '<path stroke="none" fill="currentColor" d="M.9 18.3c3.2-2 5.1-5.3 6.5-9.8C8.4 5 9.9 3 12 3c2.3 0 3.6 2.1 4.6 5.5 1.4 4.6 3.5 7.9 6.5 9.8l-1.4 2.2c-3.8-1.4-6.5-4.9-8.6-10.8-.6-1.9-1.5-1.9-2.2 0-2.1 5.9-4.7 9.4-8.6 10.8Z"/>',
 terminal: '<rect x="2" y="4" width="20" height="16" rx="4"/><path d="m6 9 3 3-3 3m6 0h5"/>',
};
const choiceKey = 'pi-web.creation-harness.v1';
const selectable = (h: CreationHarness) => h.available && h.enabled !== false;
export function validCreationHarness(harnesses: readonly CreationHarness[], remembered?: string, defaultHarnessId?: string): string | undefined {
 const available = harnesses.filter(selectable);
 return available.find(h => h.id === remembered)?.id || available.find(h => h.id === defaultHarnessId)?.id || available[0]?.id;
}
/** The normal empty-screen picker edits only empty creation configuration. No modal or extra Create step. */
export function createSessionCreation(options: {
 api: ApiClient;
 view(): SessionViewState | undefined;
 configure(harnessId: string, cwd: string): Promise<void>;
 onError(error: string): void;
}) {
 let harnesses: CreationHarness[] = [], catalog: Promise<void> | undefined, initialized = false, busy = false;
 let remembered: string | undefined, defaultHarnessId: string | undefined;
 try { remembered = localStorage.getItem(choiceKey) || undefined; } catch {}
 const node = () => typeof document === 'undefined' ? undefined : document.getElementById?.('harnessSelect') as HTMLSelectElement | null;
 let rail: HTMLDivElement | undefined, returnFocus = false;
 const buttons = new Map<string, HTMLButtonElement>();
 // Only the pre-catalog legacy UI may infer Pi; a catalog is not session ownership.
 const owner = (view: SessionViewState | undefined) => view?.harnessId || view?.capabilities?.harness || (!harnesses.length ? 'pi' : undefined);
 function editable(view: SessionViewState | undefined) {
  const id = owner(view);
  const empty = view?.stats?.conversationMessages === 0 && !view.runtime?.isRunning && !view.runtime?.isStreaming;
  return !!id && !view?.creationLocked && empty && !!(view?.isCreationDraft || harnesses.find(h => h.id === id)?.deferred === false);
 }
 function focusPrompt() {
  // Pointer activation returns typing focus using the app's shared touch-keyboard policy.
  if (!rail || rail.hidden || (document.activeElement !== document.body && !rail.contains(document.activeElement))) return;
  const prompt = document.getElementById('prompt');
  if (prompt) focusIfKeyboardFriendly(prompt, { preventScroll: true });
 }
 function createPicker(select: HTMLSelectElement) {
  const workspace = document.getElementById('emptyCwdChooser')?.querySelector('.emptyWorkspaceControls');
  if (!workspace || rail) return;
  rail = document.createElement('div'); rail.id = 'sessionAgents';
  rail.setAttribute('role', 'group'); rail.setAttribute('aria-label', 'Session agent');
  workspace.before(rail, select);
  // Options and buttons are two presentations of the same catalog and change event.
  // The select remains the canonical value and the only configuration handler.
  for (const harness of harnesses) {
   const button = document.createElement('button'); button.type = 'button'; button.dataset.agent = harness.id;
   button.title = harness.unavailableReason || select.title || harness.name;
   const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
   icon.setAttribute('viewBox', '0 0 24 24'); icon.setAttribute('fill', 'none'); icon.setAttribute('stroke', 'currentColor'); icon.setAttribute('stroke-width', '1.7'); icon.setAttribute('stroke-linecap', 'round'); icon.setAttribute('stroke-linejoin', 'round'); icon.setAttribute('aria-hidden', 'true');
   icon.innerHTML = Object.hasOwn(agentGlyphs, harness.id) ? agentGlyphs[harness.id] : agentGlyphs.terminal;
   const label = document.createElement('span'); label.textContent = harness.name; button.append(icon, label);
   button.onclick = event => {
    if (busy || !editable(options.view()) || !selectable(harness)) return;
    returnFocus = event.detail > 0;
    if (select.value === harness.id) { if (returnFocus) focusPrompt(); returnFocus = false; return; }
    select.value = harness.id; select.dispatchEvent(new Event('change', { bubbles: true }));
   };
   buttons.set(harness.id, button); rail.append(button);
  }
 }
 function refresh() {
  const select = node(); if (!select) return;
  const view = options.view(), id = owner(view);
  const descriptor = harnesses.find(h => h.id === id);
  // Preserve the original lower-case Pi prompt, including for older servers.
  // The selected session, not the last New choice, owns this label.
  const prompt = document.getElementById('prompt') as HTMLTextAreaElement | null;
  const agent = id === 'pi' ? id : descriptor?.name;
  if (prompt) prompt.placeholder = agent ? `Ask ${agent}…` : 'Ask…';
  const canEdit = editable(view), show = canEdit && harnesses.filter(selectable).length >= 2;
  const segmented = !!rail && show && harnesses.length <= 3;
  select.hidden = !show || segmented;
  select.disabled = busy || !canEdit; select.value = id || '';
  if (rail) rail.hidden = !segmented;
  const notice = document.getElementById('harnessLifetime');
  if (notice) {
   const coldOpen = descriptor?.capabilities?.lifecycle?.coldOpen;
   // Conditional recovery depends on the conversation, not on the agent choice.
   notice.hidden = !canEdit || coldOpen?.status !== 'unsupported';
   if (notice.hidden) select.removeAttribute('aria-describedby');
   else {
    const explanation = coldOpen?.reason?.trim() || 'This conversation can’t be reopened after a server restart.';
    if (notice.textContent !== explanation) notice.textContent = explanation;
    select.setAttribute('aria-describedby', notice.id);
   }
  }
  for (const harness of harnesses) {
   const button = buttons.get(harness.id); if (!button) continue;
   button.disabled = select.disabled || !selectable(harness);
   button.setAttribute('aria-disabled', String(button.disabled));
   button.setAttribute('aria-pressed', String(harness.id === id));
   const description = select.getAttribute('aria-describedby');
   if (description) button.setAttribute('aria-describedby', description);
   else button.removeAttribute('aria-describedby');
  }
 }
 async function loadCatalog() {
  if (!catalog) catalog = (async () => {
   const res = await fetch('/api/harnesses', { headers: options.api.headers() });
   if (!res.ok) throw new Error('Could not load available agents. No session was created.');
   const data = await res.json(); if (!Array.isArray(data.harnesses) || !data.harnesses.length) throw new Error('No session agents are available.');
   // Older Pi-default servers did not advertise draft ownership.
   harnesses = data.harnesses.map((h: CreationHarness) => ({ ...h, deferred: h.deferred ?? (h.id !== 'pi') }));
   defaultHarnessId = typeof data.defaultHarnessId === 'string' ? data.defaultHarnessId : harnesses[0]?.id;
   remembered = validCreationHarness(harnesses, remembered, defaultHarnessId);
   const select = node();
   if (select) {
    select.replaceChildren(...harnesses.map(h => { const option = document.createElement('option'); option.value = h.id; option.textContent = h.name; option.disabled = !selectable(h); option.title = h.unavailableReason || ''; return option; }));
    select.onchange = () => {
     const view = options.view(), selected = select.value;
     if (busy || !editable(view) || !view?.cwd || selected === owner(view) || !harnesses.some(h => h.id === selected && selectable(h))) { refresh(); return; }
     remembered = selected; try { localStorage.setItem(choiceKey, selected); } catch {}
     busy = true; const form = document.getElementById('promptForm'); if (form) form.inert = true; refresh();
     void options.configure(selected, view.cwd).catch(error => options.onError(error instanceof Error ? error.message : String(error))).finally(() => {
      busy = false; if (form) form.inert = false; refresh();
      if (returnFocus) focusPrompt(); returnFocus = false;
     });
    };
    createPicker(select);
   }
   refresh();
  })().catch(error => { catalog = undefined; throw error; });
  await catalog;
 }
 return {
  refresh,
  initialize() { initialized = true; void loadCatalog().catch(() => {}); },
  creationRequest(harnessId: string): { harnessId?: string; deferred?: true } {
   const descriptor = harnesses.find(h => h.id === harnessId);
   // Only the legacy Pi-default wire protocol may omit the harness identity.
   // An explicitly remembered Pi choice must stay Pi on a non-Pi-default host.
   if (harnessId === 'pi' && (!defaultHarnessId || defaultHarnessId === 'pi')) return {};
   return { harnessId, ...(descriptor?.deferred === true ? { deferred: true as const } : {}) };
  },
  selectedHarness(): string | Promise<string> {
   if (!initialized) return 'pi'; // legacy embedded Pi controller
   const selected = () => {
    const id = validCreationHarness(harnesses, remembered, defaultHarnessId);
    if (!id) throw new Error('No session agent is currently available.');
    return id;
   };
   return harnesses.length ? selected() : loadCatalog().then(selected);
  },
 };
}
