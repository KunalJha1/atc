// The sheet an agent's `sites.browserAuth.request` shows: you type the sign-in
// here, and the app fills it into the page. It names the site and the kind of
// each field, and nothing that the page or the agent chose.
import { el } from './dom.js';

const NAMES = { username: 'Username or email', password: 'Password', 'one-time-code': 'One-time code' };
const open = new Map(); // number -> how its sheet is closed

/** What you typed, as `{ values }`, or `{ status }` when you did not. */
export function askSignIn({ number, origin, page, fields, wait }) {
  return new Promise((done) => {
    const before = document.activeElement;
    const inputs = fields.map(({ kind, required }) => el('input', { type: kind === 'password' ? 'password' : 'text', required, autocomplete: 'off', spellcheck: false, ariaLabel: NAMES[kind] }));
    const dialog = el('dialog', { className: 'ask-text sign-in', ariaLabel: `Sign in to ${origin}` });
    const end = (answer) => { clearTimeout(timer); open.delete(number); dialog.close(); dialog.remove(); for (const input of inputs) input.value = ''; before?.focus?.(); done(answer); };
    const timer = setTimeout(() => end({ status: 'expired' }), wait);
    open.set(number, () => end({ status: 'cancelled' }));
    const form = el('form', {}, el('b', { textContent: `Sign in to ${origin}` }),
      ...(page === origin ? [] : [el('p', { textContent: `This form is in a frame from ${origin}, inside a page from ${page}.` })]),
      el('p', { textContent: 'An agent asked ATC to fill this sign-in form. ATC hides the exact text you type where it appears in what the agent reads back, but not altered copies of it.' }),
      ...inputs.map((input, i) => el('label', { textContent: NAMES[fields[i].kind] }, input)),
      el('div', {}, el('button', { type: 'button', textContent: 'Cancel', onclick: () => end({ status: 'cancelled' }) }), el('button', { type: 'submit', className: 'primary', textContent: 'Fill' })));
    form.addEventListener('submit', (event) => { event.preventDefault(); end({ values: inputs.map((input) => input.value) }); });
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); end({ status: 'cancelled' }); });
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
    inputs[0].focus();
  });
}
export const endSignIn = (number) => open.get(number)?.();
