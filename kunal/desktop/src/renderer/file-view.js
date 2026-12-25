// A file in a tab: colored source you can edit, or an image.
import { colorer } from './code.js';
import { el, tool } from './dom.js';
import { icon } from './icons.js';

const { host } = window;

export function createFileView(tab, { label }) {
  const page = el('div', { className: 'code-page', tabIndex: 0 });
  const editor = el('textarea', { className: 'code-editor', spellcheck: false, hidden: true, ariaLabel: `Edit ${label}` });
  const state = el('span', { className: 'file-state' });
  let saved = null; // the text as last read or written; null for what can't be edited
  let saving = Promise.resolve(true);
  let timer = null;
  let wanted = null; // a line to show once the file is drawn

  const forFile = (text) => (saved.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text);
  const isDirty = () => !editor.hidden && saved !== null && forFile(editor.value) !== saved;
  const save = () => {
    clearTimeout(timer);
    saving = saving.then(async () => {
      if (!isDirty()) return true;
      const next = forFile(editor.value);
      const kept = await host.writeFile(tab.file, next, saved).catch(() => false);
      if (kept) saved = next;
      state.textContent = kept ? 'Saved' : 'Not saved: the file changed on disk';
      state.classList.toggle('failed', !kept);
      return kept;
    });
    return saving;
  };
  const showLine = (line) => {
    const row = page.querySelector(`[data-line="${line}"]`);
    if (!row) return;
    page.querySelector('.found')?.classList.remove('found');
    row.classList.add('found');
    row.scrollIntoView({ block: 'center' });
  };
  const draw = async (text) => {
    const lines = text.replaceAll('\r\n', '\n').split('\n');
    const color = await colorer(tab.file);
    const list = document.createElement('template');
    list.innerHTML = color(lines).map((html, i) => `<div class="code-line" data-line="${i + 1}"><i>${i + 1}</i><code>${html || ' '}</code></div>`).join('');
    page.replaceChildren(list.content);
    if (wanted) { showLine(wanted); wanted = null; }
  };
  const loadNow = async () => {
    try {
      const { text, fixed, image, why } = await host.readFile(tab.file);
      edit.disabled = text === undefined || fixed;
      if (fixed) state.textContent = 'Not UTF-8, so it can only be read';
      if (text !== undefined) {
        if (text === saved && page.childElementCount) { if (wanted) { showLine(wanted); wanted = null; } return; }
        if (isDirty()) { state.textContent = 'The file changed on disk'; state.classList.add('failed'); return; }
        saved = text;
        if (!editor.hidden) editor.value = text.replaceAll('\r\n', '\n');
        return await draw(text);
      }
      saved = null;
      page.replaceChildren(image ? el('img', { src: image, alt: label }) : el('p', { textContent: why }));
    } catch {
      saved = null;
      page.replaceChildren(el('p', { textContent: `Could not open ${tab.file}. It may have been moved or deleted.` }));
    }
  };
  // One at a time: an older load that ends last would bring the old text back.
  let loading = Promise.resolve();
  const load = () => { loading = loading.then(loadNow); return loading; };
  /** Saves an edit and closes the editor. False if the file changed underneath. */
  const closeEditor = async () => {
    if (editor.hidden) return true;
    if (!await save()) return false;
    editor.hidden = true;
    page.hidden = false;
    edit.title = edit.ariaLabel = 'Edit File';
    edit.replaceChildren(icon('pencil'));
    await draw(saved);
    return true;
  };
  const toggleEditor = async () => {
    if (!editor.hidden) { if (await closeEditor()) page.focus(); return; }
    if (saved === null) return;
    // The line at the top stays there.
    const row = [...page.querySelectorAll('.code-line')].find((each) => each.offsetTop + each.offsetHeight > page.scrollTop);
    editor.value = saved.replaceAll('\r\n', '\n');
    page.hidden = true;
    editor.hidden = false;
    state.textContent = '';
    edit.title = edit.ariaLabel = 'Show File';
    edit.replaceChildren(icon('eye'));
    editor.setSelectionRange(0, 0);
    editor.focus();
    editor.scrollTop = (Number(row?.dataset.line || 1) - 1) * parseFloat(getComputedStyle(editor).lineHeight);
  };
  const wrap = () => {
    localStorage.wrapFiles = localStorage.wrapFiles ? '' : '1';
    viewer.classList.toggle('wrapped', Boolean(localStorage.wrapFiles));
  };
  editor.addEventListener('input', () => { state.textContent = 'Edited'; state.classList.remove('failed'); clearTimeout(timer); timer = setTimeout(save, 800); });
  editor.addEventListener('keydown', (event) => {
    if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    document.execCommand('insertText', false, '\t');
  });

  const edit = tool('pencil', 'Edit File', toggleEditor);
  const viewer = el('div', { className: `viewer${localStorage.wrapFiles ? ' wrapped' : ''}` }, el('div', { className: 'viewer-bar' },
    el('span', { textContent: label, title: tab.file }), state, edit,
    tool('wrap', 'Wrap long lines', wrap, 'Alt+Z'),
    tool('reload', 'Reload', load),
    tool('copy', 'Copy the contents', async () => { if (saved !== null) host.writeClipboard(editor.hidden ? saved : editor.value); })), page, editor);
  load();
  host.watchMarkdown(tab.id, tab.file);
  return {
    element: viewer, load, closeEditor,
    goTo(line) { wanted = line; if (page.childElementCount && saved !== null) { showLine(line); wanted = null; } },
    command: (keys) => ({ 'Mod+S': save, 'Alt+Z': wrap })[keys],
    show() {}, hide() {}, fit() {}, zoom() {},
    focus: () => (editor.hidden ? page : editor).focus(),
    dispose: () => { host.unwatchMarkdown(tab.id); closeEditor(); },
  };
}
