import type { InteractionQuestionDto, InteractionRequestDto, InteractionResponseDto } from '../../server/session/views.js';
import { validQuestionAnswer } from '../../server/session/native/questions.js';

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

let nextGroup = 0;
function field(q: InteractionQuestionDto) {
  const group = element('fieldset', 'questionField');
  const name = `question-${++nextGroup}`;
  const legend = element('legend', 'questionLabel', q.label);
  group.append(legend);
  if (q.description && q.description !== q.label) group.append(element('p', 'questionDescription', q.description));
  const hints: string[] = [];
  if (q.multiple) {
    const min = q.minSelections,
      max = q.maxSelections;
    if (min && max) hints.push(min === max ? `Choose ${min}` : `Choose ${min}–${max}`);
    else if (min) hints.push(`Choose at least ${min}`);
    else hints.push(max ? `Choose up to ${max}` : 'Choose any that apply');
  }
  if (q.required === false) hints.push('Optional');
  if (q.minLength) hints.push(`Min ${q.minLength} characters`);
  if (q.maxLength) hints.push(`Max ${q.maxLength} characters`);
  if (hints.length) group.append(element('p', 'questionHint', hints.join(' · ')));

  const choices = element('div', 'questionChoices');
  function option(label: string, description?: string) {
    const row = element('label', 'questionOption');
    const input = document.createElement('input');
    input.type = q.multiple ? 'checkbox' : 'radio';
    input.name = name;
    const text = element('span', 'questionOptionText', label);
    if (description && description !== label) text.append(element('small', 'questionDescription', description));
    row.append(input, text);
    choices.append(row);
    return input;
  }
  const options = (q.options ?? []).map((o) => ({ id: o.id, input: option(o.label, o.description) }));
  const other = q.options && q.allowFreeText ? option('Other') : undefined;
  if (q.options) group.append(choices);
  const text = q.multiline ? document.createElement('textarea') : document.createElement('input');
  if (!q.options || other) {
    text.className = 'questionText';
    text.setAttribute('aria-label', other ? `Other: ${q.label}` : q.label);
    text.autocomplete = 'off';
    text.placeholder = q.placeholder ?? (other ? 'Write your own answer' : 'Your answer');
    text.value = q.initialValue ?? '';
    text.hidden = !!other;
    group.append(text);
  }
  const clear = element('button', 'questionClear', 'Clear');
  function read() {
    if (other) {
      const revealing = text.hidden && other.checked;
      text.hidden = !other.checked;
      if (revealing) text.scrollIntoView({ block: 'nearest' });
    }
    const ids = options.filter((o) => o.input.checked).map((o) => o.id);
    const custom = other?.checked ? text.value : undefined;
    clear.hidden = !ids.length && custom === undefined;
    // Omission, an explicitly empty selection, and an empty editor have
    // different meanings to the caller. Don't manufacture a default choice.
    const includeArray = ids.length > 0 || (q.required !== false && q.minSelections === 0);
    let answer: string | string[] | undefined;
    if (q.options) answer = q.multiple && includeArray ? ids : ids[0];
    else if (text.value || q.required !== false || !q.minLength) answer = text.value;
    return { id: q.id, answer, custom, valid: validQuestionAnswer(q, answer, custom) };
  }
  if (q.required === false && q.options && !q.multiple) {
    clear.type = 'button';
    clear.setAttribute('aria-label', `Clear: ${q.label}`);
    clear.onclick = () => {
      for (const input of choices.querySelectorAll('input')) input.checked = false;
      group.dispatchEvent(new Event('input', { bubbles: true }));
    };
    group.append(clear);
  }
  return { group, read, clear: clear.parentNode ? clear : undefined };
}

/** Native controls, not a child of the composer or a submit-on-Enter form. */
export function renderQuestions(
  row: HTMLElement,
  request: InteractionRequestDto,
  send: (value: Omit<InteractionResponseDto, 'id'>) => void,
) {
  const questions = request.questions!;
  const many = questions.length > 1;
  row.classList.add('questionRequest');
  const title = element('h3', 'questionTitle', many ? `${questions.length} questions` : 'Question');
  const content = element('div', 'questionContent');
  for (const context of new Set([request.title, request.body])) {
    if (context && !questions.some((q) => q.label === context || q.description === context))
      content.append(element('p', 'questionContext', context));
  }
  const fields = questions.map(field);
  content.append(...fields.map((f) => f.group));
  const actions = element('div', 'nativeInteractionActions');
  const cancel = element('button', 'questionCancel', 'Cancel');
  const submit = element('button', 'questionSubmit', many ? 'Submit answers' : 'Submit answer');
  cancel.type = submit.type = 'button';
  // On a single optional question the reset belongs beside the actions,
  // not in a new row that shifts every radio target after the first tap.
  if (!many && fields[0]?.clear) actions.append(fields[0].clear);
  actions.append(cancel, submit);
  row.append(title, content, actions);
  function collect() {
    const answers: Record<string, string | string[]> = Object.create(null);
    const textAnswers: Record<string, string> = Object.create(null);
    let valid = true;
    for (const f of fields) {
      const { id, answer, custom, valid: ok } = f.read();
      if (!ok) valid = false;
      if (answer !== undefined) answers[id] = answer;
      if (custom !== undefined) textAnswers[id] = custom;
    }
    submit.disabled = !valid;
    const empty = valid && !Object.keys(answers).length && !Object.keys(textAnswers).length;
    submit.textContent = empty ? (many ? 'Skip questions' : 'Skip question') : many ? 'Submit answers' : 'Submit answer';
    submit.classList.toggle('questionSkip', empty);
    return { answers, ...(Object.keys(textAnswers).length ? { textAnswers } : {}) };
  }
  content.addEventListener('input', collect);
  collect();
  cancel.onclick = () => send({ cancelled: true });
  submit.onclick = () => {
    const value = collect();
    if (!submit.disabled) send(value);
  };
}
