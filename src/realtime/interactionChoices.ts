import type { ApiClient } from '../app/api.js';
import type { InteractionRequestDto, InteractionResponseDto } from '../../server/session/views.js';
import { interactionPresentation } from './interactionPresentation.js';
import { renderQuestions } from './questionForm.js';
import { responseErrorMessage } from '../app/apiErrors.js';

type Submit = (response: Omit<InteractionResponseDto, 'id'>) => void;
function renderApproval(row: HTMLElement, request: InteractionRequestDto, submit: Submit) {
  const presentation = interactionPresentation(request);
  const title = document.createElement('h3');
  title.className = 'nativeInteractionTitle';
  title.textContent = presentation.title;
  const body = document.createElement('pre');
  body.className = 'nativeInteractionContent';
  body.tabIndex = 0;
  body.setAttribute('aria-label', 'Complete approval request');
  body.textContent = presentation.text;
  const actions = document.createElement('div');
  actions.className = 'nativeInteractionActions';
  row.append(title, body, actions);
  // Broader grants require their own reviewed UI, never a one-click decision.
  for (const choice of request.choices ?? []) {
    if (choice.confirmation || (choice.persistence && choice.persistence !== 'request')) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = choice.label;
    // Don't move the composer and the button between pointerdown and click.
    button.addEventListener('pointerdown', (event) => event.preventDefault());
    button.onclick = () => submit({ choiceID: choice.id });
    actions.append(button);
  }
}

/** Snapshot only the currently selected owner. Unchanged requests keep their
 * controls, focus and unsent values, even when another viewer settles a sibling. */
export function createInteractionChoices(
  api: ApiClient,
  activeSession: () => string,
  onError: (error: string) => void,
  onPending: (sessionId: string, kind?: 'approval' | 'clarify') => void,
) {
  const panel = typeof document === 'undefined' ? null : document.getElementById('harnessInteractions');
  const heading = typeof document === 'undefined' ? null : document.getElementById('answerTitle');
  const rows = new Map<string, { signature: string; row: HTMLElement; dispose?: () => void }>();
  let generation = 0;
  let owner = '';
  function updateHeading() {
    if (!heading || !panel) return;
    const question = panel.querySelector<HTMLElement>('.questionRequest');
    heading.hidden = !question;
    heading.textContent = !question ? '' : rows.size > 1 ? `${rows.size} requests` : question.dataset.title!;
  }
  function updatePanel() {
    if (!panel) return;
    panel.hidden = !rows.size;
    updateHeading();
    onPending(owner, !rows.size ? undefined : panel.querySelector('.questionRequest') ? 'clarify' : 'approval');
  }
  function clear() {
    generation++;
    for (const item of rows.values()) item.dispose?.();
    rows.clear();
    owner = '';
    panel?.replaceChildren();
    updatePanel();
  }
  function report(error: unknown) {
    onError(error instanceof Error ? error.message : String(error));
  }
  function createRow(request: InteractionRequestDto) {
    const { id, sessionId } = request;
    const row = document.createElement('div');
    row.className = 'nativeInteractionRequest';
    row.dataset.interactionId = id;
    const current = () => activeSession() === sessionId && rows.get(id)?.row === row && row.isConnected;
    const submit: Submit = async (response) => {
      if (!current() || row.inert) return;
      row.inert = true;
      row.setAttribute('aria-busy', 'true');
      try {
        const result = await fetch('/api/interactions/respond', {
          method: 'POST',
          headers: api.headers(),
          body: JSON.stringify({ sessionId, id, ...response }),
        });
        if (!result.ok) throw new Error(await responseErrorMessage(result, 'Unable to submit response'));
        if (!current()) return;
        rows.get(id)?.dispose?.();
        rows.delete(id);
        row.remove();
        updatePanel();
      } catch (error) {
        if (!current()) return;
        report(error);
        row.removeAttribute('aria-busy');
        // Never retry an uncertain decision. Only re-enable after confirming
        // this same request is still pending with the owner.
      }
      if (activeSession() === sessionId) void refresh(sessionId);
    };
    if (request.source === 'clarify') return { row, dispose: renderQuestions(row, request, submit, updateHeading) };
    renderApproval(row, request, submit);
    return { row };
  }
  async function refresh(sessionId: string) {
    if (!panel || !sessionId || sessionId !== activeSession()) return;
    if (owner !== sessionId) {
      clear();
      owner = sessionId;
    }
    const own = ++generation;
    try {
      const res = await fetch(`/api/interactions?sessionId=${encodeURIComponent(sessionId)}`, {
        headers: api.headers(),
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(await responseErrorMessage(res, 'Unable to load questions and approvals'));
      const data = await res.json();
      if (own !== generation || activeSession() !== sessionId) return;
      const pending: InteractionRequestDto[] = Array.isArray(data.interactions) ? data.interactions : [];
      const retained = new Set<string>();
      for (const request of pending) {
        if (request.sessionId !== sessionId || !request.id || retained.has(request.id)) continue;
        if (request.source === 'clarify' ? !request.questions?.length : request.source !== 'approval') continue;
        retained.add(request.id);
        const signature = JSON.stringify(request);
        const existing = rows.get(request.id);
        if (existing?.signature === signature) {
          if (!existing.row.hasAttribute('aria-busy')) existing.row.inert = false;
          continue;
        }
        const item = createRow(request);
        existing?.dispose?.();
        if (existing) existing.row.replaceWith(item.row);
        else panel.append(item.row);
        rows.set(request.id, { ...item, signature });
      }
      for (const [id, { row, dispose }] of rows) {
        if (retained.has(id)) continue;
        dispose?.();
        row.remove();
        rows.delete(id);
      }
      updatePanel();
    } catch (error) {
      if (own === generation && activeSession() === sessionId) report(error);
    }
  }
  return {
    clear,
    refresh,
    activate(sessionId: string) {
      if (!sessionId) clear();
      else if (owner !== sessionId) void refresh(sessionId);
    },
  };
}
