const paths = {
  library: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  star: '<path d="M11.2 3.2a.9.9 0 0 1 1.6 0l2.65 5.47 6.02.87a.89.89 0 0 1 .5 1.52l-4.36 4.23 1.04 6a.9.9 0 0 1-1.3.92L12 19.35 6.65 22.2a.9.9 0 0 1-1.3-.92l1.04-6-4.36-4.23a.89.89 0 0 1 .5-1.52l6.02-.87Z" transform="translate(0 -1)"/>',
  basket:'<path d="m3 9 2.2-5h13.6L21 9v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 9h5l2 3h4l2-3h5"/>',
  search:'<circle cx="10.8" cy="10.8" r="7.4"/><path d="m16.5 16.5 4.25 4.25"/>',
  folder:'<path d="M3 18V6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0-9h18"/>',
  addFolder:'<path d="M3 18V6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm6-5h6m-3-3v6"/>',
  refresh:'<path d="M20.4 9a8.6 8.6 0 0 0-14.3-3L3 9m0-5v5h5m-4.4 6a8.6 8.6 0 0 0 14.3 3l3.1-3m0 5v-5h-5"/>',
  image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.6"/><path d="m4 17 5-4 3.4 2.8 4.4-5 4.2 4.6"/>',
  video:'<rect x="2" y="5" width="14" height="14" rx="2.4"/><path d="m16 10 5-3a.7.7 0 0 1 1 .6v8.8a.7.7 0 0 1-1 .6l-5-3"/>',
  model:'<path d="m12 2 10 5.6-10 5.6L2 7.6 12 2Zm-10 10 10 5.6L22 12M2 16.4 12 22l10-5.6"/>',
  ratio:'<rect x="2.4" y="4.7" width="19.2" height="14.6" rx="2.5"/><path d="M6 11V8h3m6 8h3v-3"/>',
  down:'<path d="m6 9 6 6 6-6"/>', right:'<path d="m9 5 7 7-7 7"/>', left:'<path d="m15 5-7 7 7 7"/>',
  sort:'<path d="M3 6h12M3 12h8m-8 6h5M18 5v14m-3.5-3.5L18 19l3.5-3.5"/>',
  masonry:'<rect x="3" y="3" width="7" height="10" rx="1.3"/><rect x="14" y="3" width="7" height="5" rx="1.3"/><rect x="3" y="17" width="7" height="4" rx="1.3"/><rect x="14" y="12" width="7" height="9" rx="1.3"/>',
  grid:'<path d="M3 3h4v4H3zm7 0h4v4h-4zm7 0h4v4h-4zM3 10h4v4H3zm7 0h4v4h-4zm7 0h4v4h-4zM3 17h4v4H3zm7 0h4v4h-4zm7 0h4v4h-4z" fill="currentColor" stroke="none"/>',
  play:'<path d="M6 4.5a1.6 1.6 0 0 1 2.5-1.3l12 7.5a1.5 1.5 0 0 1 0 2.6l-12 7.5A1.6 1.6 0 0 1 6 19.5Z" fill="currentColor" stroke="none"/>',
  close:'<path d="m6 6 12 12M6 18 18 6"/>', check:'<path d="m4 12 5 5L20 6"/>',
  copy:'<rect x="8" y="8" width="13" height="13" rx="2.5"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/>',
  sliders:'<path d="M4 7h6m4 0h6M4 17h10m4 0h2"/><circle cx="12" cy="7" r="2.3"/><circle cx="16" cy="17" r="2.3"/>',
  panel:'<rect x="2.7" y="4" width="18.6" height="16" rx="2.4"/><path d="M15 4v16"/>',
  full:'<path d="M4 9V4h5m6 0h5v5M4 15v5h5m6 0h5v-5"/>',
  back:'<path d="M20 12H4m7-7-7 7 7 7"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/>',
  plus:'<path d="M12 4v16M4 12h16"/>',
  above:'<path d="m5 13 7-7 7 7M12 6v14"/>',
  hide:'<path d="M3 4 21 20M6 7c-2 1-3 3-4 5 4.5 7 10 8 15 5m-7-11c4-1 9 1 12 6l-2 3m-10-5a3 3 0 0 0 4 4"/>',
  disk:'<path d="M3 13 6 5h12l3 8"/><rect x="2" y="13" width="20" height="7" rx="2"/><path d="M6 16.5h1m3 0h1"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  trash:'<path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m2 0-1 14a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2L6 6m4 5v6m4-6v6"/>',
  spark:'<path d="M12 3l1.9 5.3L19 10.2l-5.1 1.9L12 17.5l-1.9-5.4L5 10.2l5.1-1.9Z"/><path d="M18.5 3.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7Z"/>',
  addCard:'<rect x="3" y="4" width="14" height="16" rx="2.4"/><path d="M17 11h4m-2-2v4M7 15l2.5-3 2 2.2 1.8-2.2 1.7 3"/>',
};
export function icon(name, size=18) {
  return `<svg class="icon" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name]}</svg>`;
}
export function decorate(node=document) {
  node.querySelectorAll('[data-icon]').forEach(el => el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon, el.dataset.size || 18)));
}
