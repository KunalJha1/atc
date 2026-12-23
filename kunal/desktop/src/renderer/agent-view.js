// A subagent's record as a readable conversation, kept up to date. q closes it.
import { el } from './dom.js';

const { host } = window;
const MARKS = { tool: '⏺ ', user: '› ' };
function entry({ kind, text }) {
  const lines = kind === 'result' || kind === 'error' ? text.split('\n') : null;
  const shown = lines && lines.length > 6 ? `${lines.slice(0, 6).join('\n')}\n…` : text;
  return el('div', { className: `entry entry-${kind}`, textContent: (MARKS[kind] || '') + shown });
}

export function createAgentView(tab, close) {
  const element = el('div', { className: 'agent-view', tabIndex: 0 });
  const body = el('div', { className: 'agent-log' });
  const status = el('span', { className: 'agent-status' });
  const viewer = el('div', { className: 'viewer' },
    el('div', { className: 'viewer-bar' }, el('span', { textContent: `↳ ${tab.subagent.label}` }), status), element);
  element.append(body);
  let version = null;
  let timer = null;
  const load = async () => {
    const record = await host.readAgent(tab.subagent.file, version);
    if (record?.same) return;
    version = record?.version ?? null;
    if (!record) { body.textContent = 'This subagent\'s record is gone.'; return; }
    status.textContent = record.finished ? 'Done' : 'Running';
    status.className = `agent-status${record.finished ? '' : ' running'}`;
    const atBottom = element.scrollTop + element.clientHeight >= element.scrollHeight - 30;
    // A record only grows, so the entries already drawn stay.
    const drawn = body.querySelectorAll('.entry').length;
    if (!drawn || drawn > record.lines.length) body.replaceChildren(...record.lines.map(entry));
    else body.append(...record.lines.slice(drawn).map(entry));
    if (atBottom) element.scrollTop = element.scrollHeight;
  };
  const stop = () => { clearInterval(timer); timer = null; };
  element.addEventListener('keydown', (event) => {
    if (event.key === 'q' && !event.ctrlKey && !event.metaKey && !event.altKey) { event.preventDefault(); close(); }
  });
  return {
    element: viewer,
    show() { load(); timer ??= setInterval(load, 1000); },
    hide: stop,
    dispose: stop,
    fit() {}, zoom() {},
    focus: () => element.focus(),
  };
}
