import type { InteractionRequestDto } from '../../server/session/dto.js';

/** Complete adapter-owned scope is authoritative. Do not repeat its command/body. */
export function interactionPresentation(request: InteractionRequestDto): { title: string; text: string } {
  const blocks = [...new Set((request.presentation?.sections ?? []).map(section => section.text).filter(Boolean))];
  const represented = (value: string) => blocks.some(block => block === value || block.includes(JSON.stringify(value)));
  for (const value of [request.body, request.presentation?.command]) {
    if (value && !represented(value)) blocks.push(value);
  }
  const title = request.title && !represented(request.title) ? request.title : request.presentation?.summary || 'Approval requested';
  const summary = request.presentation?.summary;
  if (summary && summary !== title && !represented(summary)) blocks.push(summary);
  return { title, text: blocks.join('\n\n') };
}
