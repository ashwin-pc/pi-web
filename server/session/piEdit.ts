import { createHash } from 'node:crypto';
import type { PiWebSession } from '../types.js';
import { isSessionReferenceId } from '../shared/sessionReference.js';
import { parseAttachmentMarkup } from '../shared/attachments.js';
import { entryMessage, textFromContent } from './projection.js';
import { PromptNotSubmittedError } from './promptNotSubmitted.js';
import type { SessionPromptInput } from './views.js';

export function staleBranchEdit() {
  return new PromptNotSubmittedError('The conversation changed or cannot be edited. Reload and choose the message again.');
}

/** Pi entries are immutable. Bind the source and the observed active leaf, even
 * when the source is on an inactive branch. Never navigate to read editor text. */
export function piBranchEdit(session: PiWebSession, id: string) {
  const manager = session.sessionManager;
  if (!session.navigateTree || !manager.getLeafId || !isSessionReferenceId(id)) return;
  const entry = manager.getEntry?.(id) as { id?: string; type?: string; parentId?: string | null; display?: boolean } | undefined;
  if (entry?.id !== id || entry.parentId === undefined) return;
  const message = entryMessage(entry);
  if (!(entry.type === 'message' && message?.role === 'user') && !(entry.type === 'custom_message' && entry.display !== false)) return;
  const { text } = parseAttachmentMarkup(textFromContent(message.content));
  const digest = createHash('sha256').update(JSON.stringify([session.sessionId, manager.getLeafId(), id, entry.parentId, text])).digest('base64url');
  return { id, parentId: entry.parentId, text, editTarget: { sessionId: session.sessionId, reference: `${id}:${digest}`, effect: 'branch' as const } };
}

export function resolvePiBranchEdit(session: PiWebSession, input: SessionPromptInput) {
  const target = input.editTarget;
  if (target?.effect !== 'branch' || target.sessionId !== session.sessionId || !input.clientMessageId || input.attachments.length ||
      input.commandEcho || input.expectedExecutionId !== undefined || input.creationRevision !== undefined || input.waitFor ||
      !input.message.trim() || /^[!/]/.test(input.message.trim()) || input.message.length > 64000) throw staleBranchEdit();
  const selected = piBranchEdit(session, target.reference.slice(0, target.reference.lastIndexOf(':')));
  if (!selected || selected.editTarget.reference !== target.reference) throw staleBranchEdit();
  return selected;
}
