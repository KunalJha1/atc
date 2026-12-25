// Colors for source code, with the same highlighter as Markdown's code blocks.
import { loadScript } from './dom.js';

const LANGUAGES = { js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript', mts: 'typescript', py: 'python', rb: 'ruby', rs: 'rust', go: 'go',
  swift: 'swift', kt: 'kotlin', java: 'java', c: 'c', h: 'c', m: 'objectivec', mm: 'objectivec', cc: 'cpp', cpp: 'cpp', hpp: 'cpp', cs: 'csharp', php: 'php', lua: 'lua', r: 'r', pl: 'perl',
  sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell', psm1: 'powershell', bat: 'dos', cmd: 'dos', sql: 'sql', css: 'css', scss: 'scss', less: 'less', html: 'xml', xml: 'xml', svg: 'xml', vue: 'xml',
  json: 'json', jsonc: 'json', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', md: 'markdown', markdown: 'markdown', diff: 'diff', patch: 'diff', dockerfile: 'dockerfile', makefile: 'makefile', graphql: 'graphql' };
// Coloring is slow on files past this size, and they are read as plain text anyway.
const MAX_COLORED = 300000;

const escape = (text) => text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

/** A function that turns lines of `file` into colored HTML, a string for each. */
export async function colorer(file) {
  await loadScript('highlight.min.js').catch(() => null);
  const name = file.split(/[\\/]/).pop().toLowerCase();
  const language = LANGUAGES[name.includes('.') ? name.split('.').pop() : name];
  const known = language && window.hljs?.getLanguage(language);
  return (lines) => {
    if (!known || lines.reduce((sum, line) => sum + line.length, 0) > MAX_COLORED) return lines.map(escape);
    const { value } = window.hljs.highlight(lines.join('\n'), { language, ignoreIllegals: true });
    // A color that spans lines is closed at the end of each and opened again on the next.
    const open = [];
    return value.split('\n').map((line) => {
      const start = open.join('');
      for (const [tag] of line.matchAll(/<span[^>]*>|<\/span>/g)) if (tag === '</span>') open.pop(); else open.push(tag);
      return start + line + '</span>'.repeat(open.length);
    });
  };
}
