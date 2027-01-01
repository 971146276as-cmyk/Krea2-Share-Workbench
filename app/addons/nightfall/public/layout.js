// Pure layout calculation. During scroll only columns intersecting the window
// are traversed, starting at a binary search for each column's first card.
export function arrange(items, width, mode) {
  const gap = width < 680 ? 10 : width < 1250 ? 14 : 17;
  const count = Math.max(1, Math.min(12, Math.floor((width + gap) / (width < 620 ? 157 : width < 1040 ? 218 : width < 1530 ? 247 : 280))));
  const columns = Array.from({length: count}, () => []);
  const heights = columns.map(() => 0);
  const cardWidth = (width - gap * (count - 1)) / count;
  const positions = items.map((item, index) => {
    const column = mode === 'grid' ? index % count : heights.indexOf(Math.min(...heights));
    const x = Math.round(column * (cardWidth + gap));
    const w = Math.round((column+1) * (cardWidth + gap)) - gap - x;
    const y = heights[column];
    const ratio = item.width && item.height ? item.height / item.width : (item.kind === 'video' ? 0.5625 : 1.16);
    const h = Math.round(cardWidth * (mode === 'grid' ? 0.92 : Math.max(.49, Math.min(2.05, ratio))));
    const box = {item, index, x, y, w, h};
    columns[column].push(box);
    heights[column] += h + gap;
    return box;
  });
  return {height: Math.max(...heights), positions, columns};
}
export function visible(layout, start, end) {
  const result = [];
  for (const column of layout.columns) {
    let lo=0, hi=column.length;
    while (lo < hi) {
      const mid=(lo+hi) >> 1;
      if (column[mid].y + column[mid].h < start) lo=mid+1;
      else hi=mid;
    }
    while (lo < column.length && column[lo].y <= end) result.push(column[lo++]);
  }
  return result;
}
// The pointer and every box share wall coordinates, including unmounted rows.
// Always start from the pointer-down snapshot so reversing a drag undoes its hits.
export function selectRectangle(positions, {left, top, right, bottom}, base, toggle=false) {
  const ids = new Set(base);
  for (const {x,y,w,h,item} of positions) {
    if (x >= right || x+w <= left || y >= bottom || y+h <= top) continue;
    if (toggle && ids.has(item.id)) ids.delete(item.id);
    else ids.add(item.id);
  }
  return ids;
}
export function filterItems(items, f, matches) {
  const selected = items.filter(x => {
    if (f.view === 'all' && x.favorite) return false;
    if (f.view !== 'all' && !x[f.view]) return false;
    if (matches && !matches.has(x.id)) return false;
    if (f.family && x.family !== f.family) return false;
    if (f.aspect && (!x.width || !x.height || (x.width === x.height ? '方形' : x.width > x.height ? '横屏' : '竖屏') !== f.aspect)) return false;
    return true;
  });
  const videos = selected.reduce((n,x) => n + (x.kind === 'video'), 0);
  const list = f.kind === 'all' ? selected : selected.filter(x => x.kind === f.kind);
  if (f.sort === '最早优先') list.reverse();
  else if (f.sort === '文件大小') list.sort((a, b) => b.bytes - a.bytes);
  return {list, videos, total: selected.length};
}
