// The bar of a page in design mode: what you picked, and what to change about it.
import { el, tool } from './dom.js';

/** `act(what, value)` has the page do something, `leave` gives the page the keyboard. */
export function createDesignBar(act, leave) {
  const picks = el('div', { className: 'design-picks' });
  const change = el('input', { type: 'text', placeholder: 'Describe the change', ariaLabel: 'Describe the change', spellcheck: false });
  const note = el('small');
  const modes = [['select', 'cursor', 'Select elements'], ['draw', 'pencil', 'Draw a capture area']].map(([mode, icon, label]) => {
    const button = tool(icon, label, () => act('mode', mode));
    button.dataset.mode = mode;
    return button;
  });
  const copy = el('button', { className: 'design-copy', textContent: 'Copy', title: 'Copy for an agent, with pictures (Enter)', disabled: true });
  let timer;
  const say = (text) => { clearTimeout(timer); note.textContent = text; timer = setTimeout(() => { note.textContent = ''; }, 4000); };
  copy.onclick = async () => {
    copy.disabled = true;
    const { value, error } = await act('copy', change.value);
    copy.disabled = false;
    say(error || (value?.copied ? 'Copied. Paste it to an agent.' : ''));
  };
  change.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !copy.disabled) copy.click();
    if (event.key === 'Escape') leave();
  });
  const element = el('div', { className: 'viewer-bar design-bar' }, ...modes, picks, change, note, copy, tool('close', 'Leave design mode', () => act('set', false)));
  return {
    element,
    draw({ mode, selections, reset, error }) {
      for (const button of modes) button.classList.toggle('on', button.dataset.mode === mode);
      picks.replaceChildren(...selections.map(({ selector, tag, color }) => {
        const pick = el('span', { className: 'design-pick', title: selector, style: `--pick: ${color}` }, tag === 'region' ? 'drawing' : tag, el('button', { textContent: '×', ariaLabel: `Remove ${tag}`, onclick: () => act('remove', selector) }));
        pick.addEventListener('mouseenter', () => act('hover', selector));
        pick.addEventListener('mouseleave', () => act('hover', null));
        return pick;
      }));
      copy.disabled = !selections.length;
      if (reset) change.value = '';
      if (error) say(error);
    },
  };
}
