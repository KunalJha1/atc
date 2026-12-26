// Hides secrets while a picture of a page is taken: fields and text that show one
// become dots. Runs in the page, in a world of the app's own, and gives how many
// it could not hide.
function mask(values, mode, token) {
  const key = Symbol.for('atc.masks');
  const state = globalThis[key] ||= { counts: new Map(), pictures: new Map() };
  const style = '-webkit-text-security';
  if (mode === 'off') {
    for (const e of state.pictures.get(token) || []) {
      const entry = state.counts.get(e);
      if (!entry || --entry.count > 0) continue;
      state.counts.delete(e);
      if (entry.value) e.style.setProperty(style, entry.value, entry.priority); else e.style.removeProperty(style);
    }
    state.pictures.delete(token);
    return 0;
  }
  const hits = new Set();
  const has = (text) => typeof text === 'string' && values.some((value) => text.includes(value));
  const visit = (root) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    for (let n = walker.currentNode; n; n = walker.nextNode()) {
      if (n.nodeType === 3) { if (n.parentElement && has(n.data)) hits.add(n.parentElement); continue; }
      if (((n instanceof HTMLInputElement && n.type !== 'password') || n instanceof HTMLTextAreaElement) && has(n.value)) hits.add(n);
      if (n.shadowRoot) visit(n.shadowRoot);
    }
  };
  visit(document.documentElement || document);
  if (mode === 'on') {
    const masked = state.pictures.get(token) || new Set();
    state.pictures.set(token, masked);
    for (const hit of hits) {
      let e = hit;
      while (e && !(e.style instanceof CSSStyleDeclaration)) e = e.parentElement || e.parentNode?.host || null;
      if (!e || masked.has(e)) continue;
      masked.add(e);
      const entry = state.counts.get(e);
      if (entry) { entry.count++; continue; }
      state.counts.set(e, { count: 1, value: e.style.getPropertyValue(style), priority: e.style.getPropertyPriority(style) });
      e.style.setProperty(style, 'disc', 'important');
    }
  }
  return [...hits].filter((e) => getComputedStyle(e).getPropertyValue(style) === 'none').length;
}
module.exports = { mask };
