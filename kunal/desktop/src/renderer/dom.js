// Small helpers for building and updating the page.
import { icon } from './icons.js';

export const isMac = window.host.platform === 'darwin';

export function el(tag, properties = {}, ...children) {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

const MAC_KEYS = { Mod: '⌘', Shift: '⇧', Alt: '⌥', Ctrl: '⌃' };
const ARROWS = { Right: '→', Left: '←', Up: '↑', Down: '↓' };
/** "Mod+Shift+T" as this system writes it. */
export const keyName = (keys) => keys.split(/\+(?=.)/)
  .map((key) => ARROWS[key] || (isMac ? MAC_KEYS[key] : key === 'Mod' && 'Ctrl') || key).join(isMac ? '' : '+');

export function tool(name, label, onclick, keys) {
  const button = el('button', { className: 'tool', title: keys ? `${label} (${keyName(keys)})` : label, ariaLabel: label, onclick }, icon(name));
  button.addEventListener('mousedown', (event) => event.preventDefault());
  return button;
}

/**
 * Makes `rows` the children of `parent`, keeping the ones that look the same.
 * A row that stays in place keeps its hover, and a click on it still lands when
 * an agent changes its title halfway through.
 */
export function patch(parent, rows) {
  const old = [...parent.children];
  rows.forEach((row, index) => {
    if (!old[index]) parent.append(row);
    else if (!old[index].isEqualNode(row)) old[index].replaceWith(row);
  });
  for (const extra of old.slice(rows.length)) extra.remove();
}

const scripts = new Map();
/** Loads a script that sits beside the page, once. */
export function loadScript(name) {
  if (!scripts.has(name)) {
    scripts.set(name, new Promise((resolve, reject) => {
      document.head.append(el('script', { src: name, onload: resolve, onerror: () => reject(new Error(`Could not load ${name}`)) }));
    }));
  }
  return scripts.get(name);
}
