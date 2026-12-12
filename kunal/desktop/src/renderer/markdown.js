import { marked } from 'marked';
import DOMPurify from 'dompurify';

let mermaidModule;
let diagramCount = 0;

async function loadMermaid() {
  mermaidModule ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'base', fontFamily: 'system-ui, "Segoe UI", sans-serif', themeVariables: {
      darkMode: true, useGradient: false, background: '#1e1e1e', mainBkg: '#2a2a2a', primaryColor: '#2a2a2a', primaryTextColor: '#f0f0f0', primaryBorderColor: '#6d6d6d', nodeBorder: '#6d6d6d',
      secondaryColor: '#24364d', tertiaryColor: '#262626', lineColor: '#a8a8a8', textColor: '#e4e4e4',
    } });
    return mermaid;
  });
  return mermaidModule;
}

const fileUrl = (path) => `file://${path.startsWith('/') ? '' : '/'}${path.replaceAll('\\', '/').split('/').map(encodeURIComponent).join('/').replace('%3A', ':')}`;

// Local images may only be relative to the document: absolute and UNC
// addresses could make Windows contact another machine.
function fixImages(root, file) {
  for (const image of root.querySelectorAll('img')) {
    const source = image.getAttribute('src') || '';
    if (/^(https:|data:image\/)/i.test(source)) continue;
    if (/^([a-z][a-z0-9+.-]*:|[\\/])/i.test(source)) image.removeAttribute('src');
    else image.src = new URL(source.replaceAll('\\', '/'), fileUrl(file)).href;
  }
}

/** Renders a Markdown file into `article`. */
export async function renderMarkdown(article, file, text) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  const root = DOMPurify.sanitize(marked.parse(body, { gfm: true }), {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['style', 'form', 'audio', 'video', 'source'],
    FORBID_ATTR: ['style', 'srcset'],
  });
  fixImages(root, file);

  for (const code of root.querySelectorAll('pre > code.language-mermaid')) {
    const holder = document.createElement('div');
    try {
      const mermaid = await loadMermaid();
      const { svg } = await mermaid.render(`diagram-${++diagramCount}`, code.textContent);
      holder.className = 'mermaid';
      holder.innerHTML = svg; // sanitized by mermaid's strict mode
      code.parentElement.replaceWith(holder);
    } catch (error) {
      document.getElementById(`ddiagram-${diagramCount}`)?.remove();
      holder.className = 'diagram-error';
      holder.textContent = `This diagram could not be drawn: ${String(error.message || error).split('\n')[0]}`;
      code.parentElement.before(holder);
    }
  }
  article.replaceChildren(root);
}
