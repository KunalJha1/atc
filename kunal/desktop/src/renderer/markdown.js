import DOMPurify from 'dompurify';
import { el, loadScript } from './dom.js';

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

/**
 * Where an image in `file` is loaded from, or null. Local images may only be
 * relative to the document: absolute and UNC addresses could make Windows
 * contact another machine.
 */
export function imageAddress(source, file) {
  if (/^(https:|data:image\/)/i.test(source)) return source;
  if (!source || /^([a-z][a-z0-9+.-]*:|[\\/])/i.test(source)) return null;
  return new URL(source.replaceAll('\\', '/'), fileUrl(file)).href;
}
function fixImages(root, file) {
  for (const image of root.querySelectorAll('img')) {
    const address = imageAddress(image.getAttribute('src') || '', file);
    if (address) image.src = address; else image.removeAttribute('src');
  }
}

/** Draws a Vega or Vega-Lite chart as SVG, from the data in its text alone. */
async function drawChart(kind, code) {
  await loadScript('vega.min.js');
  await loadScript('vega-lite.min.js');
  await loadScript('vega-embed.min.js');
  const spec = JSON.parse(code);
  delete spec.usermeta; // can change the options below
  let outside = '';
  const refuse = async (address) => { outside = String(address); throw new Error('refused'); };
  // `ast` runs the chart's formulas without eval, which this page forbids.
  const { view, finalize } = await window.vegaEmbed(document.createElement('div'), spec, {
    mode: kind === 'vega' ? 'vega' : 'vega-lite', actions: false, renderer: 'svg', theme: 'dark', ast: true, loader: { load: refuse, sanitize: refuse },
  });
  try {
    const svg = await view.toSVG();
    if (outside) throw new Error(`a chart may not load ${outside}`);
    const holder = el('div', { className: 'mermaid chart' });
    holder.append(DOMPurify.sanitize(svg, { RETURN_DOM_FRAGMENT: true, USE_PROFILES: { svg: true, svgFilters: true } }));
    return holder;
  } finally { finalize(); }
}

/** A diagram as an element, or what is wrong with it. */
export async function drawDiagram(kind, code) {
  const id = `diagram-${++diagramCount}`;
  try {
    if (kind !== 'mermaid') return await drawChart(kind, code);
    const mermaid = await loadMermaid();
    const { svg } = await mermaid.render(id, code);
    const holder = el('div', { className: 'mermaid' });
    holder.innerHTML = svg; // sanitized by mermaid's strict mode
    return holder;
  } catch (error) {
    document.getElementById(`d${id}`)?.remove();
    return el('div', { className: 'diagram-error', textContent: `This diagram could not be drawn: ${String(error.message || error).split('\n')[0]}` });
  }
}

/** Colors code blocks that name a language, as on the Mac. */
async function colorCode(root) {
  const blocks = [...root.querySelectorAll('pre > code[class*="language-"]')];
  if (!blocks.length) return;
  await loadScript('highlight.min.js');
  for (const block of blocks) {
    const language = /language-([\w+#-]+)/.exec(block.className)?.[1];
    if (language && window.hljs.getLanguage(language)) window.hljs.highlightElement(block);
  }
}

/** Renders a Markdown file into `article`. */
export async function renderMarkdown(article, file, text) {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '');
  await loadScript('marked.min.js');
  const root = DOMPurify.sanitize(window.marked.parse(body, { gfm: true }), {
    RETURN_DOM_FRAGMENT: true,
    FORBID_TAGS: ['style', 'form', 'audio', 'video', 'source'],
    FORBID_ATTR: ['style', 'srcset'],
  });
  fixImages(root, file);

  for (const code of root.querySelectorAll('pre > code:is(.language-mermaid, .language-vega, .language-vega-lite, .language-vegalite)')) {
    const drawing = await drawDiagram(/language-([\w-]+)/.exec(code.className)[1], code.textContent);
    if (drawing.className !== 'diagram-error') code.parentElement.replaceWith(drawing);
    else code.parentElement.before(drawing);
  }
  await colorCode(root).catch(() => { /* plain code is fine */ });
  article.replaceChildren(root);
}
