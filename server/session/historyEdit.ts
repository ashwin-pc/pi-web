import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { PromptNotSubmittedError } from './promptNotSubmitted.js';
import type { SessionHandle } from './native/adapter.js';
import type { MessageDto, SessionOperationTargetDto } from './native/dto.js';
import type { EditTarget } from './views.js';

export function parseEditTarget(edit: boolean, body: Record<string, unknown>): EditTarget | undefined {
  if (!edit && body.editTarget === undefined) return;
  const target = body.editTarget as Partial<EditTarget> | null;
  if (!edit || !target || typeof body.sessionId !== 'string' || !body.sessionId || body.sessionId !== target.sessionId ||
      (target.effect !== undefined && target.effect !== 'branch' && target.effect !== 'replace') ||
      typeof target.reference !== 'string' || !target.reference || target.reference.length > (target.effect === 'branch' ? 144 : 128) ||
      typeof body.clientMessageId !== 'string' || !/^[a-zA-Z0-9_.:-]{1,120}$/.test(body.clientMessageId) ||
      typeof body.message !== 'string' || !body.message.trim() || /^[!/]/.test(body.message.trim()) || body.message.length > 64000 ||
      body.expectedExecutionId !== undefined || body.waitFor !== undefined || body.creationRevision !== undefined ||
      body.commandEcho !== undefined || body.mode !== undefined || body.images !== undefined ||
      (body.attachments !== undefined && (!Array.isArray(body.attachments) || body.attachments.length))) {
    throw new PromptNotSubmittedError('Editing a message requires a current target and a single plain-text prompt.', 400);
  }
  return { sessionId: body.sessionId, reference: target.reference, ...(target.effect ? { effect: target.effect } : {}) };
}

/** Never send browser-provided entry IDs directly to a driver. Bind its current
 * eligible targets to the whole observed conversation, including later turns. */
export function editTargets(handle: SessionHandle, rows: MessageDto[]) {
  const targets = new Map<MessageDto, SessionOperationTargetDto>();
  if (!handle.rewind) return targets;
  const state = handle.state();
  if (state.capabilities.operationSupport?.edit?.status !== 'supported' || state.phase !== 'idle' ||
      state.activeExecution || state.pendingInteractions.length || state.modelMutation) return targets;
  const digest = createHash('sha256').update(JSON.stringify([handle.sessionId, handle.harnessId, state.nativeSession.sessionId, rows])).digest('hex');
  const references = new Set<string>();
  const ids = new Set<string>();
  for (const row of rows) {
    const target = row.operationTargets?.edit;
    if (row.role !== 'user' || !target || target.sessionId !== handle.sessionId || !target.reference ||
        row.status !== 'completed' || !row.id || row.attachments?.length || row.historicalInput?.attachmentCount ||
        !row.parts?.length || !row.parts.every(p => p.type === 'text')) continue;
    if (ids.has(row.id) || references.has(target.reference)) return new Map<MessageDto, SessionOperationTargetDto>();
    ids.add(row.id);
    references.add(target.reference);
    const reference = createHash('sha256').update(digest).update(target.reference).digest('hex');
    targets.set(row, { sessionId: handle.sessionId, reference });
  }
  return targets;
}

/** An accepted ordinary prompt or a different replacement is not an edit receipt. */
export function editFingerprint(target: SessionOperationTargetDto, text: string) {
  return createHash('sha256').update(JSON.stringify([target.sessionId, target.reference, text])).digest('hex');
}

// Native rehydration can change local timing/correlation, not transcript content.
function retainedContent(row: MessageDto) {
  const parts = row.parts?.map(part => {
    if (part.type !== 'toolCall') return part;
    const { startedAt: _time, ...content } = part;
    return content;
  });
  return { id: row.id, role: row.role, text: row.text, status: row.status, isError: 'isError' in row && row.isError,
    errorMessage: row.errorMessage, attachments: row.attachments, historicalInput: row.historicalInput, parts };
}

export async function planEdit(handle: SessionHandle, target: SessionOperationTargetDto) {
  const rows = await handle.messages();
  const targets = editTargets(handle, rows);
  const selected = rows.find(row => targets.get(row)?.reference === target.reference);
  if (!selected || !selected.operationTargets?.edit || target.sessionId !== handle.sessionId || !handle.rewind) {
    throw new PromptNotSubmittedError('The conversation changed or cannot be edited. Reload and choose the message again.');
  }
  const prefix = structuredClone(rows.slice(0, rows.indexOf(selected)).map(retainedContent));
  const reference = selected.operationTargets.edit.reference;
  const rewind = handle.rewind.bind(handle);
  return {
    replacesFirst: !prefix.some(row => row.role === 'user'),
    async apply() {
      await rewind(reference);
      // The driver validates native history. Independently reject an unchanged,
      // reordered or truncated presentation before dispatching the correction.
      const retained = await handle.messages();
      if (!isDeepStrictEqual(retained.map(retainedContent), prefix)) {
        throw new Error('The driver did not confirm the selected conversation prefix');
      }
    },
  };
}
