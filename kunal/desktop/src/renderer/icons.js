// Line icons on a 16-unit grid, drawn to sit beside the Mac app's symbols.
const paths = {
  sidebar: '<rect x="1.5" y="2.5" width="13" height="11" rx="2.2"/><path d="M6 2.5v11"/>',
  bell: '<path d="M8 2a4 4 0 0 0-4 4v2.6L2.8 11.2h10.4L12 8.6V6a4 4 0 0 0-4-4Z"/><path d="M6.6 13.4a1.5 1.5 0 0 0 2.8 0"/>',
  plus: '<path d="M8 2.5v11M2.5 8h11"/>',
  back: '<path d="M14 8H2.5M7 3.5 2.5 8 7 12.5"/>',
  forward: '<path d="M2 8h11.5M9 3.5 13.5 8 9 12.5"/>',
  terminal: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><path d="m4.2 5.6 2 1.6-2 1.6M7.8 9.2h2.6"/>',
  tab: '<rect x="1" y="2" width="14" height="12" rx="2" fill="currentColor" stroke="none"/><path d="m4 5.4 2.2 1.8L4 9M7.8 9.4h3" stroke="var(--bg)" stroke-width="1.4"/>',
  document: '<rect x="2.5" y="1.5" width="11" height="13" rx="1.8"/><path d="M5.3 5h5.4M5.3 8h5.4M5.3 11h3"/>',
  columns: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><path d="M8 2.5v11"/>',
  rows: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.8"/><path d="M1.5 8h13"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8"/>',
  code: '<path d="m5 4-4 4 4 4M11 4l4 4-4 4M9.2 2.8 6.8 13.2"/>',
  reload: '<path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.8"/><path d="M13.4 1.8v3h-3"/>',
  copy: '<rect x="5.5" y="5.5" width="8.5" height="9" rx="1.6"/><path d="M10.5 5.5V3.1c0-.9-.7-1.6-1.6-1.6H3.6C2.7 1.5 2 2.2 2 3.1v6.3c0 .9.7 1.6 1.6 1.6h1.9"/>',
  pencil: '<path d="m10.8 2.6 2.6 2.6-7.8 7.8-3.3.7.7-3.3Z"/><path d="m9.2 4.2 2.6 2.6"/>',
  eye: '<path d="M1.5 8S4 3.6 8 3.6 14.5 8 14.5 8 12 12.4 8 12.4 1.5 8 1.5 8Z"/><circle cx="8" cy="8" r="1.9"/>',
  pin: '<path d="M5.3 1.5h5.4l-.8 1.2v3.5l2 2.3H4.1l2-2.3V2.7Z" fill="currentColor"/><path d="M8 8.6v5.6"/>',
  chevron: '<path d="m6 3.5 4.5 4.5L6 12.5" stroke-width="1.8"/>',
  branch: '<circle cx="4" cy="3.4" r="1.7"/><circle cx="4" cy="12.6" r="1.7"/><circle cx="12" cy="5" r="1.7"/><path d="M4 5.1v5.8M12 6.7c0 2.6-5 2-7.6 4.4"/>',
  check: '<path d="m3 8.5 3.2 3.2L13 4.8" stroke-width="1.8"/>',
  folder: '<path d="M1 4.2c0-1 .7-1.7 1.7-1.7h3.1l1.5 1.6h6c1 0 1.7.7 1.7 1.7v6c0 1-.7 1.7-1.7 1.7H2.7c-1 0-1.7-.7-1.7-1.7Z" fill="#5eb5ea" stroke="none"/><path d="M1 6.2h14v5.6c0 1-.7 1.7-1.7 1.7H2.7c-1 0-1.7-.7-1.7-1.7Z" fill="#86cdf6" stroke="none"/>',
};
export const icon = (name) => {
  const holder = document.createElement('template');
  holder.innerHTML = `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
  return holder.content.firstChild;
};
