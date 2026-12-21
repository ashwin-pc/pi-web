import type { ApiClient } from '../app/api.js';
import type { InteractionRequestDto } from '../../server/session/dto.js';
import { interactionPresentation } from './interactionPresentation.js';
import { responseErrorMessage } from '../app/apiErrors.js';

/** Capability-owned public interaction choices. Never infer approval semantics from an agent name. */
export function createInteractionChoices(api: ApiClient, activeSession: () => string, onError: (error: string) => void) {
 // Pi's realtime consumers do not require a native-interaction DOM surface.
 const panel = typeof document === 'undefined' ? null : document.getElementById('harnessInteractions');
 let generation = 0;
 let renderedSession = '', renderedRequests = '';
 return {
  clear() { generation++; renderedSession = ''; renderedRequests = ''; panel?.replaceChildren(); if (panel) panel.hidden = true; },
  async refresh(sessionId: string) {
   if (!panel || sessionId !== activeSession()) return;
   const own = ++generation;
   if (renderedSession !== sessionId) { panel.replaceChildren(); panel.hidden = true; renderedRequests = ''; renderedSession = sessionId; }
   try {
    const res = await fetch(`/api/interactions?sessionId=${encodeURIComponent(sessionId)}`, { headers: api.headers() });
    if (!res.ok) throw new Error(await responseErrorMessage(res, 'Unable to load approvals'));
    const data = await res.json();
    if (own !== generation || activeSession() !== sessionId) return;
    const requests: InteractionRequestDto[] = Array.isArray(data.interactions) ? data.interactions : [];
    const signature = JSON.stringify(requests);
    // Metadata refreshes must not replace a focused/pressed approval control.
    if (signature === renderedRequests) return;
    renderedRequests = signature;
    panel.replaceChildren(...requests.map(request => {
     const row = document.createElement('div'); row.className = 'nativeInteractionRequest'; row.dataset.interactionId = request.id;
     const presentation = interactionPresentation(request);
     const title = document.createElement('h3'); title.className = 'nativeInteractionTitle'; title.textContent = presentation.title;
     const body = document.createElement('pre'); body.className = 'nativeInteractionContent'; body.tabIndex = 0; body.setAttribute('aria-label', 'Complete approval request'); body.textContent = presentation.text;
     const actions = document.createElement('div'); actions.className = 'nativeInteractionActions';
     row.append(title, body, actions);
     // Broader grants require a dedicated reviewed UI; never auto-confirm them.
     for (const choice of (request.choices ?? []).filter(c => !c.confirmation && (!c.persistence || c.persistence === 'request'))) {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = choice.label;
      // Keep pointer decisions from changing composer focus/geometry before click.
      // Keyboard focus/activation retains its normal accessible behavior.
      button.addEventListener('pointerdown', event => event.preventDefault());
      button.onclick = () => {
       if (activeSession() !== sessionId) return;
       for (const b of row.querySelectorAll('button')) b.disabled = true;
       void fetch('/api/interactions/respond', { method: 'POST', headers: api.headers(), body: JSON.stringify({ sessionId, id: request.id, choiceID: choice.id }) }).then(async response => { if (!response.ok) throw new Error(await responseErrorMessage(response, 'Unable to submit decision')); row.remove(); if (!panel.childElementCount) panel.hidden = true; }).catch(error => { if (activeSession() === sessionId) onError(error instanceof Error ? error.message : String(error)); });
      }; actions.append(button);
     }
     return row;
    })); panel.hidden = requests.length === 0;
   } catch (error) { if (own === generation && activeSession() === sessionId) onError(error instanceof Error ? error.message : String(error)); }
  },
 };
}
