import { selectableBlockSelector } from "./quoteSelection.js";

function textRange(root: HTMLElement, startOffset: number, endOffset: number) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let start: { node: Text; offset: number } | undefined;
  let end: { node: Text; offset: number } | undefined;
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    if (node.parentElement?.closest("[data-quote-reply-ui]")) continue;
    const nextOffset = offset + node.data.length;
    if (!start && startOffset >= offset && startOffset < nextOffset) start = { node, offset: startOffset - offset };
    if (endOffset >= offset && endOffset <= nextOffset) {
      end = { node, offset: endOffset - offset };
      break;
    }
    offset = nextOffset;
  }
  if (!start || !end) return undefined;
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset);
  return range;
}

function quoteRange(root: HTMLElement, startOffset: number, endOffset: number, quote: string) {
  const matches = (range: Range) => !range.collapsed && range.toString().replace(/\s+/g, " ").trim() === quote.replace(/\s+/g, " ").trim();
  const anchored = textRange(root, startOffset, endOffset);
  if (anchored && matches(anchored)) return anchored;
  // Lazy diagram/artifact rendering can change the preceding generated text.
  // Recover only an unambiguous excerpt, never guess among repeated matches.
  const candidates: Range[] = [];
  for (const block of root.querySelectorAll<HTMLElement>(selectableBlockSelector)) {
    if (!block.getClientRects().length || block.closest("[data-quote-reply-ui]")) continue;
    const text = block.textContent || "";
    let index = text.indexOf(quote);
    while (index >= 0) {
      const range = textRange(block, index, index + quote.length);
      if (range && matches(range) && !candidates.some((candidate) => candidate.compareBoundaryPoints(Range.START_TO_START, range) === 0 && candidate.compareBoundaryPoints(Range.END_TO_END, range) === 0)) candidates.push(range);
      index = text.indexOf(quote, index + 1);
    }
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

const liveQuoteOwnerSelector = ".artifactPreview, iframe, canvas, video, audio";
export function restoreMark(body: HTMLElement, attachmentId: string, startOffset: number, endOffset: number, quote: string): HTMLElement | undefined {
  const anchored = textRange(body, startOffset, endOffset);
  const normalizedQuote = quote.replace(/\s+/g, " ").trim();
  // Selection.toString() captures rendered separators and omits hidden controls,
  // whereas Range.toString() is raw DOM text. For an existing carrier only,
  // prove the SAME native leaf boundaries and the original rendered quote
  // before reactivation; never reconstruct or reparent its live descendants.
  const existingMark = body.querySelector<HTMLElement>(`.quoteReplyMark[data-quote-attachment-id="${CSS.escape(attachmentId)}"]`);
  const candidates = [...(existingMark ? [existingMark] : []), ...body.querySelectorAll<HTMLElement>(".quoteReplyUnmarked")];
  for (const wrapper of candidates) {
    const ownedRange = textRange(wrapper, 0, wrapper.textContent?.length || 0);
    if (!wrapper.isConnected || wrapper.tagName !== "MARK" || !anchored || anchored.collapsed || !ownedRange
      || anchored.compareBoundaryPoints(Range.START_TO_START, ownedRange) !== 0
      || anchored.compareBoundaryPoints(Range.END_TO_END, ownedRange) !== 0
      || !normalizedQuote || (wrapper.innerText.replace(/\s+/g, " ").trim() !== normalizedQuote
        && ownedRange.toString().replace(/\s+/g, " ").trim() !== normalizedQuote)) continue;
    wrapper.className = "quoteReplyMark";
    wrapper.dataset.quoteAttachmentId = attachmentId;
    wrapper.removeAttribute("role");
    wrapper.style.removeProperty("background-color");
    wrapper.style.removeProperty("color");
    return wrapper;
  }
  // A new mark still requires the original strict raw-text/unambiguous quote
  // resolution. Rendered-text equivalence is NOT a general range fallback.
  const range = quoteRange(body, startOffset, endOffset, quote);
  if (!range || range.collapsed) return;
  // Restoration must not extract/reparent a live owner if its previous anchor
  // can no longer be matched. Leave the reference unresolved instead.
  for (const owner of body.querySelectorAll(liveQuoteOwnerSelector)) {
    const ownerRange = document.createRange(); ownerRange.selectNode(owner);
    if (range.compareBoundaryPoints(Range.START_TO_START, ownerRange) <= 0
      && range.compareBoundaryPoints(Range.END_TO_END, ownerRange) >= 0) return;
  }
  const mark = document.createElement("mark");
  mark.className = "quoteReplyMark";
  mark.dataset.quoteAttachmentId = attachmentId;
  try { mark.append(range.extractContents()); range.insertNode(mark); } catch { return; }
  return mark;
}

export function releaseRetainedMarks(cards: ReadonlySet<HTMLElement> = new Set()) {
  for (const card of cards) {
    for (const mark of card.querySelectorAll<HTMLElement>(".quoteReplyMark")) {
      if (mark.querySelector(liveQuoteOwnerSelector)) {
        mark.className = "quoteReplyUnmarked";
        delete mark.dataset.quoteReference;
        delete mark.dataset.quoteAttachmentId;
        mark.setAttribute("role", "presentation");
        mark.style.backgroundColor = "transparent";
        mark.style.color = "inherit";
      } else mark.replaceWith(...mark.childNodes);
    }
  }
}
