import type { ApiClient } from '../app/api.js';
import type { SessionViewState } from '../app/types.js';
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
 function refresh() {
  const select = node(); if (!select) return;
  const view = options.view(), id = view?.harnessId || view?.capabilities?.harness || 'pi';
  const empty = view?.stats?.conversationMessages === 0 && !view.runtime?.isRunning;
  const descriptor = harnesses.find(h => h.id === id);
  // Preserve the original lower-case Pi prompt, including for older servers.
  // The selected session, not the last New choice, owns this label.
  const prompt = document.getElementById('prompt') as HTMLTextAreaElement | null;
  const agent = id === 'pi' ? id : descriptor?.name;
  if (prompt) prompt.placeholder = agent ? `Ask ${agent}…` : 'Ask…';
  const editable = !view?.creationLocked && (view?.isCreationDraft || (descriptor?.deferred === false && empty));
  select.hidden = !editable || harnesses.filter(selectable).length < 2;
  select.disabled = busy || !editable; select.value = id;
  const notice = document.getElementById('harnessLifetime');
  if (notice) {
   const coldOpen = descriptor?.capabilities?.lifecycle?.coldOpen;
   notice.hidden = !editable || !coldOpen || coldOpen.status === 'supported';
   if (notice.hidden) select.removeAttribute('aria-describedby');
   else {
    const explanation = coldOpen?.reason?.trim() || 'This conversation can’t be reopened after a server restart.';
    if (notice.textContent !== explanation) notice.textContent = explanation;
    select.setAttribute('aria-describedby', notice.id);
   }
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
     if (busy || !view?.cwd || validCreationHarness(harnesses, selected) !== selected) { refresh(); return; }
     remembered = selected; try { localStorage.setItem(choiceKey, selected); } catch {}
     busy = true; const form = document.getElementById('promptForm'); if (form) form.inert = true; refresh();
     void options.configure(selected, view.cwd).catch(error => options.onError(error instanceof Error ? error.message : String(error))).finally(() => { busy = false; if (form) form.inert = false; refresh(); });
    };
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
