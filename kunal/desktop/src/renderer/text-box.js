// A box under a terminal to write a longer prompt in. It goes to the agent
// running there, or starts one with it.
import { el, tool } from './dom.js';
import { icon } from './icons.js';

const { host } = window;

// The same commands as on the Mac. All but the first start an agent that
// doesn't ask before it acts, so plain text is the usual choice here.
export const ACTIONS = [
  { id: 'text', title: 'Send as text' },
  { id: 'claude', title: 'Start Claude Code (skips permissions)', command: 'claude --dangerously-skip-permissions -- {{prompt}}' },
  { id: 'codex', title: 'Start Codex (--yolo)', command: 'codex --yolo -- {{prompt}}' },
  { id: 'opencode', title: 'Start OpenCode', command: 'opencode --prompt {{prompt}}' },
  { id: 'pi', title: 'Start Pi', command: 'pi -- {{prompt}}' },
];

/** `text` as one argument for `shell`, a program's name. */
function quoteFor(shell, text) {
  if (/^cmd(\.exe)?$/i.test(shell)) return `"${text.replace(/\s*\n\s*/g, ' ').replaceAll('"', '""')}"`;
  if (/^pwsh(\.exe)?$/i.test(shell)) return `'${text.replaceAll("'", "''")}'`;
  // Windows PowerShell drops the quotes inside an argument unless they are escaped.
  if (/^powershell(\.exe)?$/i.test(shell)) return `'${text.replaceAll("'", "''").replace(/(\\*)"/g, '$1$1\\"')}'`;
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** The part of a file name being typed after an @, or null. */
const mentionAt = (text, caret) => /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))?.[1] ?? null;

/**
 * `app` gives: hasAgent(), action() and setAction(id), send(text), shell(), folder(), menu(items), closed().
 */
export function createTextBox(app) {
  const input = el('textarea', { rows: 1, placeholder: 'Write a prompt. Enter sends it, Shift+Enter adds a line, @ names a file.', spellcheck: false, ariaLabel: 'Prompt' });
  const names = el('div', { className: 'mention-list', hidden: true });
  const submit = el('button', { className: 'submit' });
  const element = el('div', { className: 'text-box' }, names, tool('attach', 'Attach files', () => attach(), 'Mod+Alt+Shift+A'), input, submit);
  let files = null;
  let found = [];
  let picked = 0;

  const action = () => (app.hasAgent() ? ACTIONS[0] : ACTIONS.find((each) => each.id === app.action()) || ACTIONS[0]);
  const draw = () => {
    const { title, id } = action();
    submit.replaceChildren(icon('send'), ...(id === 'text' ? [] : [id]));
    submit.title = `${title}. Shift+Tab or a right-click changes this.`;
    submit.ariaLabel = title;
    submit.disabled = !input.value.trim();
  };
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 220)}px`; };
  const insert = (text) => { input.focus(); document.execCommand('insertText', false, text); };
  const quoted = (path) => (/\s/.test(path) ? `"${path}"` : path);
  async function attach() {
    const chosen = await host.pickFiles();
    if (chosen.length) insert(`${chosen.map(quoted).join(' ')} `);
    input.focus();
  }
  const send = async () => {
    const text = input.value.trim();
    if (!text) return;
    const { command } = action();
    const shell = command && await app.shell();
    if (!app.send(command ? command.replace('{{prompt}}', () => quoteFor(shell, text)) : text)) return;
    input.value = '';
    grow();
    draw();
  };

  const closeNames = () => { names.hidden = true; found = []; };
  async function suggest() {
    const typed = mentionAt(input.value, input.selectionStart);
    if (typed === null) return closeNames();
    files ??= host.fileNames(app.folder()).catch(() => []);
    const all = await files;
    if (typed !== mentionAt(input.value, input.selectionStart)) return;
    const wanted = typed.toLowerCase();
    const rank = (name) => { const last = name.split('/').pop().toLowerCase(); return last.startsWith(wanted) ? 0 : last.includes(wanted) ? 1 : 2; };
    found = all.filter((name) => name.toLowerCase().includes(wanted)).map((name) => [rank(name), name.length, name]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).slice(0, 8).map(([, , name]) => name);
    picked = 0;
    drawNames();
  }
  const drawNames = () => {
    names.hidden = !found.length;
    names.replaceChildren(...found.map((name, i) => el('button', { className: i === picked ? 'selected' : '', textContent: name, onmousedown: (event) => { event.preventDefault(); take(name); } })));
  };
  const take = (name) => {
    const typed = mentionAt(input.value, input.selectionStart);
    input.setSelectionRange(input.selectionStart - typed.length, input.selectionStart);
    insert(`${name} `);
    closeNames();
  };

  input.addEventListener('input', () => { grow(); draw(); suggest(); });
  input.addEventListener('focus', () => { files = null; draw(); });
  input.addEventListener('blur', closeNames);
  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    const plain = !event.ctrlKey && !event.altKey && !event.metaKey;
    const run = (what) => { event.preventDefault(); event.stopPropagation(); what(); };
    if (found.length && plain) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') return run(() => { picked = (picked + (event.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length; drawNames(); });
      if ((event.key === 'Enter' && !event.shiftKey) || (event.key === 'Tab' && !event.shiftKey)) return run(() => take(found[picked]));
      if (event.key === 'Escape') return run(closeNames);
    }
    if (event.key === 'Enter' && plain && !event.shiftKey) return run(send);
    if (event.key === 'Escape') return run(app.closed);
    if (event.key === 'Tab' && event.shiftKey && plain && !app.hasAgent()) {
      return run(() => { app.setAction(ACTIONS[(ACTIONS.indexOf(action()) + 1) % ACTIONS.length].id); draw(); });
    }
  });
  // A copied image goes in as the path of a file, as in a terminal.
  input.addEventListener('paste', async (event) => {
    if (event.clipboardData.getData('text')) return;
    event.preventDefault();
    const text = await host.readClipboard();
    if (text) insert(`${text} `);
  });
  submit.addEventListener('mousedown', (event) => event.preventDefault());
  submit.addEventListener('click', send);
  submit.addEventListener('contextmenu', (event) => {
    event.stopPropagation();
    app.menu(ACTIONS.map(({ id, title }) => [`${id === action().id ? '✓ ' : ''}${title}`, () => { app.setAction(id); draw(); }, !app.hasAgent() || id === 'text']));
  });
  draw();
  return { element, attach, draw, focus: () => input.focus(), hasFocus: () => document.activeElement === input, hasText: () => Boolean(input.value.trim()) };
}
