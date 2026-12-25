// What agents ask permission for, as cards on top of the feed. A card stays the
// same element while it waits, so what you typed in it is kept.
import { el } from './dom.js';

const { host } = window;
const cards = new Map(); // request id -> { request, card }

const DETAIL = ['command', 'file_path', 'notebook_path', 'url', 'query', 'pattern', 'path', 'prompt', 'skill'];
function detailOf({ input }) {
  const key = DETAIL.find((each) => typeof input[each] === 'string');
  return key ? input[key] : Object.keys(input).length ? JSON.stringify(input, null, 1) : '';
}

function questionCard(request, answer) {
  const questions = (request.input.questions || []).map((question, at) => {
    const name = `ask-${request.id}-${at}`;
    const other = el('input', { type: 'text', placeholder: 'Another answer', ariaLabel: 'Another answer', className: 'request-text' });
    const choices = (question.options || []).map(({ label, description }) => el('label', { className: 'request-choice' },
      el('input', { type: question.multiSelect ? 'checkbox' : 'radio', name, value: label }), el('span', {}, el('b', { textContent: label }), el('small', { textContent: description || '' }))));
    const box = el('div', {}, el('p', { textContent: question.question }), ...choices, other);
    return { box, question, chosen: () => [...[...box.querySelectorAll(':checked')].map((each) => each.value), other.value.trim()].filter(Boolean) };
  });
  const send = el('button', { className: 'main', textContent: 'Send', onclick: () => answer({ allow: true, picked: questions.map(({ chosen }) => chosen()), answers: Object.fromEntries(questions.map(({ question, chosen }) => [question.question, chosen().join(', ')])) }) });
  const check = () => { send.disabled = !questions.every(({ chosen }) => chosen().length); };
  const form = el('div', { oninput: check }, ...questions.map(({ box }) => box));
  check();
  return [form, el('div', { className: 'request-buttons' }, send)];
}
function planCard(request, answer) {
  const change = el('input', { type: 'text', placeholder: 'What to change instead', ariaLabel: 'What to change instead', className: 'request-text' });
  change.addEventListener('keydown', (event) => { if (event.key === 'Enter' && change.value.trim()) reject(); });
  const reject = () => answer({ allow: false, message: change.value.trim() ? `The user rejected the plan and wants this change: ${change.value.trim()}` : 'The user rejected the plan.' });
  return [el('pre', { textContent: request.input.plan || '' }), change, el('div', { className: 'request-buttons' },
    el('button', { className: 'main', textContent: 'Approve', onclick: () => answer({ allow: true }) }),
    ...(request.agent ? [] : [el('button', { textContent: 'Approve in auto mode', onclick: () => answer({ allow: true, mode: 'auto' }) })]),
    el('button', { textContent: 'Reject', onclick: reject }))];
}
const toolCard = (request, answer) => [el('pre', { textContent: detailOf(request) }), ...(request.input.description ? [el('small', { textContent: request.input.description })] : []),
  el('div', { className: 'request-buttons' }, el('button', { className: 'main', textContent: 'Allow', onclick: () => answer({ allow: true }) }),
    ...(request.canAlways ? [el('button', { textContent: 'Always allow', onclick: () => answer({ allow: true, always: true }) })] : []),
    el('button', { textContent: 'Deny', onclick: () => answer({ allow: false }) }))];

/** Shows `list` in `holder`. `about(request)` names the tab that asks, or null when it is gone; `open` goes there. */
export function drawRequests(holder, list, { about, open }) {
  for (const id of cards.keys()) if (!list.some((request) => request.id === id)) { cards.get(id).remove(); cards.delete(id); }
  for (const request of list) {
    if (cards.has(request.id) || !about(request)) continue;
    const answer = (value) => { for (const button of cards.get(request.id).querySelectorAll('button')) button.disabled = true; host.answerRequest(request.id, value); };
    const who = request.agent || 'Claude';
    const [kind, title] = request.tool === 'AskUserQuestion' ? [questionCard, `${who} asks you`] : request.tool === 'ExitPlanMode' ? [planCard, `${who} has a plan`] : [toolCard, `${who} wants to use ${request.tool}`];
    cards.set(request.id, el('section', { className: 'request' }, el('button', { className: 'request-from', title: 'Go to the chat', textContent: about(request), onclick: () => open(request) }), el('b', { textContent: title }), ...kind(request, answer)));
  }
  holder.replaceChildren(...list.map(({ id }) => cards.get(id)).filter(Boolean));
}
