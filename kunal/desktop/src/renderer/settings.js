// The Settings window: how terminals start, and what ATC asks.
import { el } from './dom.js';
import { shortcutList } from './shortcuts.js';
import { ACTIONS } from './text-box.js';

const { host } = window;

const quote = (part) => (/[\s"]/.test(part) ? `"${part.replaceAll('"', '\\"')}"` : part);
/** A shell as one line to edit, and that line as a shell again. */
export const shellLine = (shell) => (shell?.file ? [shell.file, ...(shell.args || [])].map(quote).join(' ') : '');
export function parseShell(line) {
  const parts = [...line.matchAll(/"((?:\\"|[^"])*)"|(\S+)/g)].map(([, quoted, plain]) => quoted?.replaceAll('\\"', '"') ?? plain);
  return parts.length ? { file: parts[0], args: parts.slice(1) } : null;
}

/** Shows the settings in `dialog`. Each change is saved at once; `changed` gets them all. */
export async function openSettings(dialog, changed, { commands, codeOf }) {
  if (dialog.open) return;
  const { settings, shells, file } = await host.settings();
  const save = async (change) => { changed(await host.saveSettings(change)); };

  const line = shellLine(settings.shell);
  const known = shells.find((shell) => shellLine(shell) === line);
  const shell = el('select', { ariaLabel: 'Shell' },
    el('option', { value: '', textContent: 'Automatic' }),
    ...shells.map((each) => el('option', { value: shellLine(each), textContent: each.name })),
    el('option', { value: 'other', textContent: 'Other…' }));
  shell.value = !line ? '' : known ? line : 'other';
  const command = el('input', { type: 'text', value: line, placeholder: 'Program and options', spellcheck: false, ariaLabel: 'Shell command', hidden: shell.value !== 'other' });
  shell.onchange = () => {
    command.hidden = shell.value !== 'other';
    if (command.hidden) save({ shell: parseShell(shell.value) }); else { command.value = ''; command.focus(); }
  };
  command.onchange = () => save({ shell: parseShell(command.value) });

  const toggle = (name, label) => {
    const box = el('input', { type: 'checkbox', checked: settings[name], ariaLabel: label });
    box.onchange = () => save({ [name]: box.checked });
    return box;
  };
  const action = el('select', { ariaLabel: 'Text box in a shell' }, ...ACTIONS.map(({ id, title }) => el('option', { value: id, textContent: title })));
  action.value = settings.textBoxAction;
  action.onchange = () => save({ textBoxAction: action.value });
  const row = (title, detail, ...controls) => el('div', { className: 'setting' },
    el('div', {}, el('b', { textContent: title }), el('small', { textContent: detail })), el('div', { className: 'control' }, ...controls));
  dialog.replaceChildren(
    el('h2', { textContent: 'Settings' }),
    row('Shell', 'What new terminals run.', shell, command),
    row('Resume Claude chats', 'After a restart, a tab goes on with the chat it had.', toggle('resumeChats', 'Resume Claude chats')),
    row('Ask before quitting', 'Quitting closes what runs in the terminals.', toggle('confirmQuit', 'Ask before quitting')),
    row('Open web links in ATC', 'Links in terminals and documents open in a browser tab here.', toggle('linksInside', 'Open web links in ATC')),
    row('Text box under new terminals', 'A box to write longer prompts in.', toggle('textBox', 'Text box under new terminals')),
    row('Text box in a shell', 'What the text box does with a prompt while no agent runs.', action),
    shortcutList(commands, settings.shortcuts, codeOf, (shortcuts) => save({ shortcuts })),
    el('footer', {}, el('small', { textContent: file, title: 'Where ATC keeps these' }), el('button', { textContent: 'Done', onclick: () => dialog.close() })),
  );
  dialog.showModal();
}
