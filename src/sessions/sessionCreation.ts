import type { ApiClient } from '../app/api.js';
import type { SessionViewState } from '../app/types.js';
import { focusIfKeyboardFriendly } from '../app/focus.js';
import './sessionCreation.css';
import { creationIcon, type CreationIcon } from './sessionCreationIcon.js';
import { legacySessionCreation } from './legacySessionCreation.js';
export interface CreationHarness {
 id: string;
 name: string;
 promptName?: string;
 icon?: CreationIcon;
 available: boolean;
 enabled?: boolean;
 /** Whether the host owns an empty draft until the first prompt. */
 deferred?: boolean;
 /** The default adapter accepts the legacy creation body without an explicit identity. */
 legacyDefaultRequest?: boolean;
 unavailableReason?: string;
 capabilities?: { lifecycle?: { coldOpen?: { status: 'supported' | 'deferred' | 'unsupported'; reason?: string } } };
}
const choiceKey = 'pi-web.creation-harness.v1';
const maxAgentTabs = 4;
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
 let choices: CreationHarness[] = [];
 let remembered: string | undefined, defaultHarnessId: string | undefined;
 try { remembered = localStorage.getItem(choiceKey) || undefined; } catch {}
 const node = () => typeof document === 'undefined' ? undefined : document.getElementById?.('harnessSelect') as HTMLSelectElement | null;
 let rail: HTMLDivElement | undefined, returnFocus = false;
 const buttons = new Map<string, HTMLButtonElement>();
 // Catalog defaults and remembered New choices are never evidence of session ownership.
 const owner = (view: SessionViewState | undefined) => view?.harnessId || view?.capabilities?.harness;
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
 function createPicker(select: HTMLSelectElement, tabs: CreationHarness[]) {
  const workspace = document.getElementById('emptyCwdChooser')?.querySelector('.emptyWorkspaceControls');
  if (!workspace || rail) return;
  rail = document.createElement('div'); rail.id = 'sessionAgents';
  rail.setAttribute('role', 'group'); rail.setAttribute('aria-label', 'Session agent');
  workspace.before(rail, select);
  // Options and buttons are two presentations of the same catalog and change event.
  // The select remains the canonical value and the only configuration handler.
  for (const harness of tabs) {
   const button = document.createElement('button'); button.type = 'button'; button.dataset.agent = harness.id;
   button.title = harness.unavailableReason || select.title || harness.name;
   const icon = creationIcon(harness.icon);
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
  // The actual session owner, not the last New choice, supplies presentation metadata.
  const prompt = document.getElementById('prompt') as HTMLTextAreaElement | null;
  const promptName = descriptor?.promptName;
  const agent = typeof promptName === 'string' && promptName.length <= 2000 ? promptName.trim() || descriptor?.name : descriptor?.name;
  if (prompt) prompt.placeholder = agent ? `Ask ${agent}…` : !initialized ? legacySessionCreation.promptPlaceholder : 'Ask…';
  const canEdit = editable(view), show = canEdit && choices.length >= 2;
  const segmented = !!rail && show && choices.length <= maxAgentTabs;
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
   harnesses = data.harnesses;
   choices = harnesses.filter(selectable);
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
    // Keep unavailable agents discoverable when they fit, but never displace a
    // selectable agent. The canonical select retains every registration.
    createPicker(select, harnesses.length <= maxAgentTabs ? harnesses : choices);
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
   // Legacy embedded callers have no catalog; initialized callers need explicit adapter metadata.
   if ((!initialized && harnessId === legacySessionCreation.selectedHarness) || (harnessId === defaultHarnessId && descriptor?.legacyDefaultRequest === true)) return {};
   return { harnessId, ...(descriptor?.deferred === true ? { deferred: true as const } : {}) };
  },
  selectedHarness(): string | Promise<string> {
   if (!initialized) return legacySessionCreation.selectedHarness;
   const selected = () => {
    const id = validCreationHarness(harnesses, remembered, defaultHarnessId);
    if (!id) throw new Error('No session agent is currently available.');
    return id;
   };
   return harnesses.length ? selected() : loadCatalog().then(selected);
  },
 };
}
