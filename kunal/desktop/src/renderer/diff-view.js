// The changes in a folder's repository, file by file, in a tab.
import { colorer } from './code.js';
import { el, tool } from './dom.js';
import { icon } from './icons.js';
import { readPatch, sideBySide } from './patch.js';

const { host } = window;
const SOURCES = [['unstaged', 'Unstaged changes'], ['staged', 'Staged changes'], ['branch', 'All changes on this branch'], ['turn', 'Last turn of the agent']];
// A file with more changed lines than this is drawn when asked for.
const LARGE = 1500;

/** A short mark of a file's changes, so "viewed" ends when they do. */
function markOf(file) {
  let hash = 5381;
  for (const hunk of file.hunks) for (const line of hunk.lines) for (let i = 0; i < line.text.length; i++) hash = (hash * 33 + line.text.charCodeAt(i) + (line.kind === 'added' ? 1 : 0)) | 0;
  return `${file.added}.${file.removed}.${hash}`;
}
const readJson = (name) => { try { return JSON.parse(localStorage[name] || '{}'); } catch { return {}; } };

/** `openFile(path, line)` opens a file in a tab; `send(text)` gives comments to the chat, false when there is none. */
export function createDiffView(tab, { openFile, send, changed }) {
  const source = el('select', { ariaLabel: 'Changes to show' }, ...SOURCES.map(([value, textContent]) => el('option', { value, textContent })));
  source.value = tab.diff.source || 'unstaged';
  const totals = el('span', { className: 'diff-totals' });
  const submit = el('button', { className: 'diff-send', hidden: true });
  const filter = el('input', { type: 'text', placeholder: 'Search files', spellcheck: false, ariaLabel: 'Search files' });
  const list = el('div', { className: 'diff-files' });
  const body = el('div', { className: 'diff-body', tabIndex: 0 });
  let root = '';
  let patch = null;
  let files = [];
  let comments = []; // { name, line, side, text }
  let first = null; // a key that starts a two-key command
  let loading = null;

  const split = () => localStorage.diffLayout === 'split';
  const viewedKey = (file) => `${root}\n${tab.diff.source}\n${file.name}`;
  const isViewed = (file) => readJson('diffViewed')[viewedKey(file)] === file.mark;
  const setViewed = (file, on) => {
    const all = readJson('diffViewed');
    delete all[viewedKey(file)];
    if (on) all[viewedKey(file)] = file.mark;
    localStorage.diffViewed = JSON.stringify(Object.fromEntries(Object.entries(all).slice(-2000)));
    file.section.classList.toggle('viewed', on);
    file.section.querySelector('.viewed-box').checked = on;
    file.row.classList.toggle('viewed', on);
  };

  const drawTotals = () => {
    const sum = (key) => files.reduce((total, file) => total + file[key], 0);
    totals.replaceChildren(`${files.length} ${files.length === 1 ? 'file' : 'files'} `, el('b', { className: 'added', textContent: `+${sum('added')}` }), ' ', el('b', { className: 'removed', textContent: `−${sum('removed')}` }));
    submit.hidden = !comments.length;
    submit.textContent = `Send ${comments.length} ${comments.length === 1 ? 'comment' : 'comments'} to the agent`;
  };
  const commentBox = (comment) => {
    const box = el('div', { className: 'diff-comment' });
    const show = () => box.replaceChildren(el('p', { textContent: comment.text }),
      el('button', { textContent: 'Edit', onclick: write }), el('button', { textContent: 'Delete', onclick: () => { comments = comments.filter((c) => c !== comment); box.remove(); drawTotals(); } }));
    const write = () => {
      const text = el('textarea', { value: comment.text, rows: 3, placeholder: 'Leave a comment for the agent', ariaLabel: 'Comment' });
      const done = (keep) => {
        if (keep && text.value.trim()) { comment.text = text.value.trim(); if (!comments.includes(comment)) comments.push(comment); }
        if (comment.text) show(); else box.remove();
        drawTotals();
        body.focus({ preventScroll: true });
      };
      text.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); done(true); }
        if (event.key === 'Escape') { event.preventDefault(); done(false); }
      });
      box.replaceChildren(text, el('button', { textContent: 'Save', onclick: () => done(true) }), el('button', { textContent: 'Cancel', onclick: () => done(false) }));
      setTimeout(() => text.focus());
    };
    if (comment.text) show(); else write();
    return box;
  };

  const cell = (line, side, html) => {
    const number = line ? (side === 'old' ? line.old : line.now) ?? '' : '';
    const part = el('div', { className: `diff-cell ${line ? line.kind : 'empty'}` }, el('i', { textContent: number }), el('code'));
    if (line) part.lastChild.innerHTML = html.get(line) || ' ';
    return part;
  };
  async function drawLines(file) {
    const holder = file.section.querySelector('.diff-lines');
    const color = await colorer(file.name);
    holder.replaceChildren(...file.hunks.map((hunk) => {
      const html = new Map();
      // Each side is colored as the text it was, so a string over lines comes out right.
      for (const kinds of [['same', 'removed'], ['same', 'added']]) {
        const lines = hunk.lines.filter((line) => kinds.includes(line.kind));
        color(lines.map((line) => line.text)).forEach((value, i) => html.set(lines[i], value));
      }
      const rows = split()
        ? sideBySide(hunk.lines).map(([a, b]) => [b || a, el('div', { className: 'diff-row' }, cell(a, 'old', html), cell(b, 'new', html))])
        : hunk.lines.map((line) => {
          const row = el('div', { className: `diff-row ${line.kind}` }, el('i', { textContent: line.old ?? '' }), el('i', { textContent: line.now ?? '' }), el('code'));
          row.lastChild.innerHTML = html.get(line) || ' ';
          return [line, row];
        });
      const block = el('div', { className: 'diff-hunk' }, el('div', { className: 'hunk-title', textContent: `Line ${hunk.from}${hunk.title ? `  ${hunk.title}` : ''}` }));
      for (const [line, row] of rows) {
        const about = { name: file.name, line: line.now ?? line.old, side: line.kind === 'removed' ? 'old' : 'new', text: '' };
        row.addEventListener('click', (event) => {
          if (!event.target.closest('i') || row.nextElementSibling?.className === 'diff-comment') return;
          row.after(commentBox({ ...about }));
        });
        block.append(row);
        for (const comment of comments) if (comment.name === about.name && comment.line === about.line && comment.side === about.side) block.append(commentBox(comment));
      }
      return block;
    }));
  }
  function drawFile(file) {
    const box = el('input', { type: 'checkbox', className: 'viewed-box', ariaLabel: `Viewed ${file.name}` });
    box.onchange = () => setViewed(file, box.checked);
    const lines = el('div', { className: 'diff-lines' });
    const name = el('button', { className: 'diff-name', textContent: file.was ? `${file.was} → ${file.name}` : file.name, title: 'Open the file' });
    name.onclick = () => { if (file.kind !== 'D') openFile(`${root}/${file.name}`, file.hunks[0]?.from); };
    file.section = el('section', { className: 'diff-file' }, el('header', {},
      el('span', { className: `kind kind-${file.kind}`, textContent: file.kind }), name,
      el('b', { className: 'added', textContent: `+${file.added}` }), el('b', { className: 'removed', textContent: `−${file.removed}` }),
      el('label', {}, box, 'Viewed')), lines);
    file.row = el('button', { title: file.name, onclick: () => goTo(file) }, el('span', { className: `kind kind-${file.kind}`, textContent: file.kind }),
      el('span', { className: 'name', textContent: file.name.split('/').pop() }), el('small', { textContent: file.name.split('/').slice(0, -1).join('/') }));
    if (file.binary) lines.append(el('p', { textContent: 'Binary file.' }));
    else if (!file.hunks.length) lines.append(el('p', { textContent: file.kind === 'R' ? 'Renamed without changes.' : 'No lines changed.' }));
    else if (file.added + file.removed > LARGE) lines.append(el('button', { className: 'diff-large', textContent: `Show ${file.added + file.removed} changed lines`, onclick: () => drawLines(file) }));
    else soon.observe(file.section);
    if (isViewed(file)) setViewed(file, true);
    return file.section;
  }
  // Files are drawn as they come near the screen; a long diff opens at once.
  const soon = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      soon.unobserve(target);
      const file = files.find((each) => each.section === target);
      if (file) drawLines(file);
    }
  }, { root: body, rootMargin: '1200px' });

  const message = (text) => { files = []; list.replaceChildren(); totals.replaceChildren(); body.replaceChildren(el('p', { className: 'diff-empty', textContent: text })); };
  const draw = () => {
    soon.disconnect();
    files = readPatch(patch).map((file) => ({ ...file, mark: markOf(file) }));
    if (!files.length) return message(tab.diff.source === 'staged' ? 'Nothing is staged.' : tab.diff.source === 'turn' ? 'Nothing has changed since an agent here last began a turn.' : 'Nothing has changed.');
    const top = body.scrollTop;
    body.replaceChildren(...files.map(drawFile));
    list.replaceChildren(...files.map((file) => file.row));
    body.scrollTop = top;
    narrow();
    drawTotals();
  };
  const load = () => {
    loading ??= host.gitDiff(tab.diff.cwd, tab.diff.source || 'unstaged', tab.diff.terminal).then((result) => {
      root = result.root || '';
      if (result.error) { patch = null; return message(result.error); }
      if (result.patch === patch) return;
      // A comment being written is not thrown away.
      if (body.querySelector('.diff-comment textarea')) return;
      patch = result.patch;
      draw();
    }).finally(() => { loading = null; });
    return loading;
  };
  const narrow = () => { for (const file of files) file.row.hidden = !file.name.toLowerCase().includes(filter.value.toLowerCase()); };
  const goTo = (file) => { if (file) { file.section.scrollIntoView(); body.focus({ preventScroll: true }); } };
  /** The next or previous of `elements` from the top of the page. */
  const stepTo = (elements, step) => {
    const at = body.getBoundingClientRect().top;
    const tops = elements.map((element) => element.getBoundingClientRect().top - at);
    const index = step > 0 ? tops.findIndex((top) => top > 2) : tops.findLastIndex((top) => top < -2);
    elements[index]?.scrollIntoView();
  };
  const currentFile = () => files.findLast((file) => file.section.getBoundingClientRect().top - body.getBoundingClientRect().top <= 40) || files[0];
  const sections = () => files.map((file) => file.section);

  source.onchange = () => { tab.diff.source = source.value; patch = null; body.scrollTop = 0; load(); changed(); };
  filter.oninput = narrow;
  filter.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') goTo(files.find((file) => !file.row.hidden));
    if (event.key === 'Escape') { filter.value = ''; narrow(); body.focus(); }
  });
  submit.onclick = () => {
    const text = `Please address these review comments:\n${comments.map(({ name, line, side, text: said }) => `- ${name}:${line}${side === 'old' ? ' (removed line)' : ''}: ${said.replace(/\s+/g, ' ')}`).join('\n')}`;
    if (send(text)) { comments = []; draw(); }
  };
  body.addEventListener('keydown', (event) => {
    if (event.altKey || event.metaKey || event.target !== body) return;
    const key = event.ctrlKey ? `Ctrl+${event.key.toLowerCase()}` : event.key;
    const two = first ? `${first}${key}` : key;
    first = !first && ['g', '[', ']'].includes(key) ? key : null;
    const page = body.clientHeight;
    const action = {
      j: () => body.scrollBy(0, 60), k: () => body.scrollBy(0, -60), 'Ctrl+n': () => body.scrollBy(0, 60), 'Ctrl+p': () => body.scrollBy(0, -60),
      'Ctrl+d': () => body.scrollBy(0, page / 2), 'Ctrl+u': () => body.scrollBy(0, -page / 2),
      G: () => body.scrollTo(0, body.scrollHeight), gg: () => body.scrollTo(0, 0), '/': () => filter.focus(),
      ']f': () => stepTo(sections(), 1), '[f': () => stepTo(sections(), -1),
      n: () => stepTo([...body.querySelectorAll('.diff-hunk')], 1), p: () => stepTo([...body.querySelectorAll('.diff-hunk')], -1),
      v: () => { const file = currentFile(); if (file) setViewed(file, !isViewed(file)); },
    }[two];
    if (action) { event.preventDefault(); event.stopPropagation(); action(); }
  });

  const layout = tool(split() ? 'rows' : 'columns', 'Side by side or in one column', () => {
    localStorage.diffLayout = split() ? 'unified' : 'split';
    layout.replaceChildren(icon(split() ? 'rows' : 'columns'));
    if (patch !== null) draw();
  });
  const element = el('div', { className: 'viewer diff-view' },
    el('div', { className: 'viewer-bar' }, source, totals, el('span'), submit, layout, tool('reload', 'Reload', load)),
    el('div', { className: 'diff-main' }, el('aside', {}, filter, list), body));
  let visible = false;
  const again = () => { if (visible) load(); };
  window.addEventListener('focus', again);
  const timer = setInterval(() => { if (visible && document.hasFocus()) load(); }, 4000);
  return {
    element, load,
    show() { visible = true; load(); }, hide() { visible = false; }, fit() {}, zoom() {},
    focus: () => { if (!element.contains(document.activeElement)) body.focus({ preventScroll: true }); },
    dispose() { visible = false; clearInterval(timer); window.removeEventListener('focus', again); soon.disconnect(); },
  };
}
