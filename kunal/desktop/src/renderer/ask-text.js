// Asks for one line of text, as a page's prompt() does and a new name needs.
import { el } from './dom.js';

let last = Promise.resolve();
/** What you typed, or null when you cancel. A second question waits for the first. */
export function askText({ title, message = '', value = '', placeholder = '', ok = 'OK' }) {
  const asked = last.then(() => new Promise((done) => {
    const before = document.activeElement;
    const input = el('input', { type: 'text', value, placeholder, spellcheck: false, ariaLabel: message || title });
    const dialog = el('dialog', { className: 'ask-text', ariaLabel: title });
    const answer = (text) => { dialog.close(); dialog.remove(); before?.focus?.(); done(text); };
    const form = el('form', {}, el('b', { textContent: title }), ...(message ? [el('p', { textContent: message })] : []), input,
      el('div', {}, el('button', { type: 'button', textContent: 'Cancel', onclick: () => answer(null) }), el('button', { type: 'submit', className: 'primary', textContent: ok })));
    form.addEventListener('submit', (event) => { event.preventDefault(); answer(input.value); });
    dialog.addEventListener('cancel', (event) => { event.preventDefault(); answer(null); });
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
    input.select();
  }));
  last = asked;
  return asked;
}
