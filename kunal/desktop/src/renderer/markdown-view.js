// A Markdown file in a tab: rendered, as source, or edited in place with the
// same editor as the Mac app (markdown-editor/).
import { el, loadScript, tool } from './dom.js';
import { icon } from './icons.js';
import { drawDiagram, imageAddress, renderMarkdown } from './markdown.js';

const { host } = window;
const slug = (text) => text.trim().toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');

/** `openLink` opens a link the page holds; `label` is the path shown on top. */
export function createMarkdownView(tab, { openLink, label }) {
  const element = el('div', { className: 'markdown', tabIndex: 0 });
  const article = el('article');
  const source = el('pre', { className: 'source', hidden: true });
  const page = el('div', { className: 'markdown editing', hidden: true });
  element.append(article, source);
  let editor = null;
  let saved = ''; // the file as last read or written
  let saving = Promise.resolve(true);

  const read = async () => { saved = await host.readMarkdown(tab.file); return saved; };
  // The editor writes \n; a file with Windows line ends keeps them.
  const forEditor = (text) => text.replaceAll('\r\n', '\n');
  const forFile = (text) => (saved.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text);
  const save = (text) => {
    saving = saving.then(async () => {
      const next = forFile(text);
      const kept = await host.writeMarkdown(tab.file, next, saved).catch(() => false);
      if (kept) saved = next;
      if (!kept) editor?.setSaveStatus('conflict');
      else if (editor?.getMarkdown() === text) editor.setSaveStatus('saved');
      return kept;
    });
    return saving;
  };

  const loadNow = async () => {
    try {
      const before = saved;
      const text = await read();
      if (editor) {
        if (text === before) return;
        // With unsaved edits the editor says so, and `saved` stays what they were made on.
        if (editor.isDirty()) saved = before;
        editor.setMarkdown(forEditor(text), false);
        return;
      }
      source.textContent = text;
      await renderMarkdown(article, tab.file, text);
    } catch {
      source.textContent = '';
      article.textContent = `Could not open ${tab.file}. It may have been moved or deleted.`;
    }
  };
  // One at a time: an older load that ends last would bring the old text back.
  let loading = Promise.resolve();
  const load = () => { loading = loading.then(loadNow); return loading; };

  const edit = tool('pencil', 'Edit Document', () => toggleEditor());
  const show = (mode) => {
    page.hidden = mode !== 'edit';
    element.hidden = mode === 'edit';
    source.hidden = mode !== 'source';
    article.hidden = mode !== 'page';
    const name = mode === 'edit' ? 'Show Preview' : 'Edit Document';
    edit.title = name;
    edit.ariaLabel = name;
    edit.replaceChildren(icon(mode === 'edit' ? 'eye' : 'pencil'));
  };
  /** Saves what the editor holds and closes it. False if the file changed underneath. */
  const closeEditor = async () => {
    if (!editor) return true;
    const kept = !editor.isDirty() || await save(editor.getMarkdown());
    if (!kept) return false;
    editor.unmount();
    editor = null;
    return true;
  };
  const toggleEditor = async () => {
    if (editor) {
      if (!await closeEditor()) return;
      show('page');
      await load();
      element.focus();
      return;
    }
    await loadScript('marked.min.js');
    await loadScript('markdown-editor.min.js');
    const text = await read();
    show('edit');
    // The bundle makes one editor; each tab needs its own.
    editor = new window.CmuxMarkdownEditor.constructor();
    editor.mount(page, {
      markdown: forEditor(text),
      maxWidth: 980,
      host: {
        resolveImageSrc: (address) => imageAddress(address, tab.file) || '',
        renderDiagram: (kind, code, target) => drawDiagram(kind, code).then((svg) => target.replaceChildren(svg)),
      },
      onSaveMarkdown: save,
      onReloadFromDisk: async () => editor?.setMarkdown(forEditor(await read()), true),
    });
  };
  const toggleSource = async () => {
    if (editor && !await closeEditor()) return;
    show(source.hidden ? 'source' : 'page');
    await load();
    element.scrollTop = 0;
    element.focus();
  };

  // "Keep my edits" in the editor's warning: they replace the file as it is now.
  page.addEventListener('click', async (event) => {
    if (!event.target.closest('.cmux-editor-banner button:last-child')) return;
    await read();
    save(editor.getMarkdown());
  });
  element.addEventListener('click', (event) => {
    const link = event.target.closest('a[href]');
    if (!link) return;
    event.preventDefault();
    const href = link.getAttribute('href');
    if (!href.startsWith('#')) return openLink(href);
    const heading = [...article.querySelectorAll('h1,h2,h3,h4,h5,h6')].find((h) => slug(h.textContent) === decodeURIComponent(href.slice(1)));
    heading?.scrollIntoView();
  });

  const viewer = el('div', { className: 'viewer' }, el('div', { className: 'viewer-bar' },
    el('span', { textContent: label, title: tab.file }),
    edit,
    tool('code', 'Show or hide the source', toggleSource, 'Mod+Shift+V'),
    tool('reload', 'Reload', load),
    tool('copy', 'Copy the Markdown', async () => host.writeClipboard(editor?.getMarkdown() ?? await host.readMarkdown(tab.file)))), element, page);
  load();
  host.watchMarkdown(tab.id, tab.file);
  return {
    element: viewer, load, toggleSource, closeEditor,
    show() {}, hide() {}, fit() {}, zoom() {},
    focus: () => (editor ? editor.focus() : element.focus()),
    dispose: () => { host.unwatchMarkdown(tab.id); closeEditor(); },
  };
}
