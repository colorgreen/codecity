// Inline SVG icons drawn as paths (no icon fonts, no assets).
const P: Record<string, string> = {
  mic: '<rect x="9" y="3" width="6" height="11" rx="3" fill="none"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" fill="none"/>',
  bug: '<ellipse cx="12" cy="13" rx="5" ry="6.5"/><path d="M12 6.5V20M7 10l-3-2M17 10l3-2M7 14H3.5M17 14h3.5M7.5 18l-3 2M16.5 18l3 2M9.5 6.8 8 4M14.5 6.8 16 4" fill="none"/>',
  smell: '<path d="M6 19c0-4 4-4 4-8s-2-5-2-7M12 19c0-4 4-4 4-8s-2-5-2-7M18 19c0-3 2-3 2-6" fill="none"/>',
  architecture: '<path d="M3 20h18M5 20V10l7-5 7 5v10M9 20v-6h6v6" fill="none"/>',
  tests: '<path d="M9 3h6M10 3v6l-5 10a1 1 0 0 0 1 1.5h12a1 1 0 0 0 1-1.5L14 9V3" fill="none"/><path d="M7.5 15h9" fill="none"/>',
  security: '<path d="M12 3 5 6v5c0 4.5 3 8 7 10 4-2 7-5.5 7-10V6z" fill="none"/><path d="M9 12l2 2 4-4" fill="none"/>',
  docs: '<path d="M6 3h8l4 4v14H6z" fill="none"/><path d="M14 3v4h4M9 12h6M9 16h6" fill="none"/>',
  other: '<circle cx="12" cy="12" r="8" fill="none"/><path d="M12 8v5M12 16v.5" fill="none"/>',
  complexity: '<path d="M4 12c2-6 4 6 6 0s4 6 6 0 3-3 4-1" fill="none"/>',
  size: '<rect x="5" y="4" width="14" height="16" rx="1" fill="none"/><path d="M8 8h8M8 12h8M8 16h5" fill="none"/>',
  cycle: '<path d="M5 12a7 7 0 0 1 12-5l2 2M19 12a7 7 0 0 1-12 5l-2-2" fill="none"/><path d="M19 4v5h-5M5 20v-5h5" fill="none"/>',
  layer: '<path d="m12 4 8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4" fill="none"/>',
  coupling: '<path d="M9 15l6-6M7 11l-2 2a3 3 0 0 0 4 4l2-2M13 7l2-2a3 3 0 0 1 4 4l-2 2" fill="none"/>',
  tangle: '<path d="M5 8h9a3 3 0 0 1 0 6H8M19 16h-9a3 3 0 0 1 0-6h6" fill="none"/><path d="M8 11l-3 3 3 3M16 7l3 3-3 3" fill="none"/>',
  flow: '<path d="M3 9h13M3 15h13" fill="none"/><path d="M14 5l5 4-5 4M14 11l5 4-5 4" fill="none"/>',
  rescan: '<path d="M20 11a8 8 0 0 0-14-5l-2 2M4 13a8 8 0 0 0 14 5l2-2" fill="none"/><path d="M4 4v4h4M20 20v-4h-4" fill="none"/>',
  fix: '<path d="M14 6a4 4 0 0 0 5 5l-8 8a2 2 0 0 1-3-3z" fill="none"/>',
  defer: '<circle cx="12" cy="12" r="8" fill="none"/><path d="M12 7v5l3 2" fill="none"/>',
  accept: '<path d="M5 12l5 5 9-10" fill="none"/>',
  compass: '<path d="M12 3l3 9h-6z"/><path d="M12 21l-3-9h6z" opacity=".35"/>',
  close: '<path d="M6 6l12 12M18 6 6 18" fill="none"/>',
  area: '<path d="M3 6h8v6H3zM13 6h8v14h-8zM3 14h8v6H3z" fill="none"/>',
  road: '<path d="M8 3 5 21M16 3l3 18M12 4v3M12 10v3M12 16v3" fill="none"/>',
  street: '<path d="M4 18h6V8h10" fill="none"/><circle cx="4" cy="18" r="2"/><circle cx="20" cy="8" r="2"/>',
  gate: '<path d="M4 21V9l8-5 8 5v12M9 21v-6a3 3 0 0 1 6 0v6" fill="none"/>',
  entity: '<path d="M5 10h14v10H5zM4 10l8-6 8 6" fill="none"/>',
  schema: '<path d="M4 8h7v6H4zM13 8h7v6h-7zM8 14h8v6H8z" fill="none"/>',
  ask: '<circle cx="12" cy="12" r="9" fill="none"/><path d="M9.3 9.4a2.8 2.8 0 0 1 5.4 1c0 1.9-2.7 2.4-2.7 4.1M12 17.6v.4" fill="none"/>',
  cross: '<path d="M7 7l10 10M17 7 7 17" fill="none"/>',
  conflict: '<path d="M5 5l6 6M19 19l-6-6M5 19 19 5" fill="none"/><path d="M14 5h5v5M5 14v5h5" fill="none"/>',
  target: '<circle cx="12" cy="12" r="6.5" fill="none"/><path d="M12 2.5v5M12 16.5v5M2.5 12h5M16.5 12h5" fill="none"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.8 1.8H4.2zM10 20.5a2.2 2.2 0 0 0 4 0" fill="none"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" fill="none"/><circle cx="12" cy="12" r="2.6" fill="none"/>',
  site: '<path d="M6 21V4M6 4h14M6 8l4-4M16 4v5M14.5 9h3v2.5h-3zM3 21h8" fill="none"/>',
  agent: '<rect x="5" y="8" width="14" height="11" rx="3" fill="none"/><path d="M12 4v4M9 13h.01M15 13h.01M9.5 16.5h5" fill="none"/><circle cx="12" cy="3.5" r="1"/>',
  barrier: '<path d="M3 10h18v4H3z" fill="none"/><path d="M6 10l4 4M11 10l4 4M16 10l4 4M5 14v6M19 14v6" fill="none"/>',
  seal: '<circle cx="12" cy="12" r="8" fill="none"/><path d="M8.5 12.2l2.4 2.4 4.6-5" fill="none"/>',
  repeat: '<path d="M4 12a8 8 0 0 1 14-5.3M20 12a8 8 0 0 1-14 5.3" fill="none"/><path d="M18 3v4h-4M6 21v-4h4" fill="none"/>',
  play: '<path d="M8 5v14l11-7z"/>',
  pause: '<path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/>',
  grid: '<path d="M4 4h16v16H4zM4 9.3h16M4 14.7h16M9.3 4v16M14.7 4v16" fill="none"/>',
  walk: '<circle cx="13" cy="4.5" r="1.8"/><path d="M11 21l2-6-3-3 1-4 4 3 3 1M10 12l-3 2M13 15l3 6" fill="none"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2" fill="none"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" fill="none"/>',
  type: '<path d="M5 4h4v16H5zM10 4h4v16h-4zM15 5l3.5-1 3 15-3.5 1z" fill="none"/>',
  alert: '<path d="M12 7v6M12 16.5v.5" fill="none"/>',
  search: '<circle cx="10.5" cy="10.5" r="6" fill="none"/><path d="M15 15l5 5" fill="none"/>',
  more: '<circle cx="5.5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="18.5" cy="12" r="1.6"/>',
  lens: '<circle cx="12" cy="12" r="8" fill="none"/><path d="M12 4a8 8 0 0 1 0 16z"/>',
  help: '<circle cx="12" cy="12" r="9" fill="none"/><path d="M9.3 9.4a2.8 2.8 0 0 1 5.4 1c0 1.9-2.7 2.4-2.7 4.1M12 17.6v.4" fill="none"/>',
  chronicle: '<path d="M4 20h16M6 20v-6M10 20V9M14 20v-8M18 20V5" fill="none"/>',
  pr: '<circle cx="6" cy="5.5" r="2" fill="none"/><circle cx="6" cy="18.5" r="2" fill="none"/><circle cx="18" cy="18.5" r="2" fill="none"/><path d="M6 7.5v9M18 16.5V9a3 3 0 0 0-3-3h-4M13 3.5 10.5 6 13 8.5" fill="none"/>',
  legend: '<path d="M4 6h3M4 12h3M4 18h3M10 6h10M10 12h10M10 18h10" fill="none"/>',
  home: '<path d="M4 11l8-7 8 7M6 9.5V20h12V9.5" fill="none"/>',
  settings: '<circle cx="12" cy="12" r="3" fill="none"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1" fill="none"/>',
  back: '<path d="M15 5l-7 7 7 7" fill="none"/>',
  next: '<path d="M9 5l7 7-7 7" fill="none"/>',
  person: '<circle cx="12" cy="6.5" r="3" fill="none"/><path d="M5.5 21v-3.5a6.5 6.5 0 0 1 13 0V21" fill="none"/>',
  admin: '<circle cx="10" cy="7" r="3" fill="none"/><path d="M3.5 21v-3a6.5 6.5 0 0 1 10-5.4" fill="none"/><path d="M17.5 12l3.5 1.5v2.8c0 2.2-1.5 3.8-3.5 4.7-2-.9-3.5-2.5-3.5-4.7v-2.8z" fill="none"/>',
  plug: '<path d="M9 3v5M15 3v5M6.5 8h11v3a5.5 5.5 0 0 1-11 0zM12 16.5V21" fill="none"/>',
  queue: '<path d="M4 6h16M4 12h16M4 18h10" fill="none"/><path d="M17 15.5l3 2.5-3 2.5" fill="none"/>',
  terminal: '<rect x="3" y="4.5" width="18" height="15" rx="2" fill="none"/><path d="M7 9.5l3 2.5-3 2.5M12.5 15h4.5" fill="none"/>',
};

export function icon(name: string, cls = 'ico'): string {
  const body = P[name] ?? P.other;
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" fill="currentColor">${body}</svg>`;
}

export function iconEl(name: string, cls = 'ico'): HTMLSpanElement {
  const s = document.createElement('span');
  s.className = 'ico-wrap';
  s.innerHTML = icon(name, cls);
  return s;
}
