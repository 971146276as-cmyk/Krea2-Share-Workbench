import {icon, decorate} from './icons.js';
import {arrange, visible, filterItems, selectRectangle} from './layout.js';
import {mountCinema} from './cinema.js';

const $ = selector => document.querySelector(selector);
const viewport = $('#viewport'), wall = $('#wall'), sources = $('#sources'), cinema = $('#cinema');
const filters = {view:'all', kind:'all', family:'', aspect:'', sort:'最新优先'};
let mode = localStorage.getItem('nightfall-layout') === 'grid' ? 'grid' : 'masonry';
const models = ['Anima','MOSS','Krea2','Qwen','MiniMax H3','其他'];
let items = [], list = [], status = {}, layout, revision, matches, raf, loading, lastLayoutWidth;
let byId = new Map(), cards = new Map(), pendingMarks = new Set();
const selectionBar=$('#selectionBar'), multiButton=$('#multiSelect'), marquee=$('#marquee');
let selectedIds=new Set(), multi=false, anchorId, drag, operation;
const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;', '"':'&quot;',"'":'&#39;'}[c]));
const number = n => n.toLocaleString('en-US');
const time = n => {
  const s = Math.max(0,Math.round(n));
  return [s>=3600 ? Math.floor(s/3600) : null, Math.floor(s/60)%60, s%60].filter(x=>x!==null).map(n=>String(n).padStart(2,'0')).join(':');
};
const url = (item, full=false) => `/${full ? 'media':'thumb'}/${item.id}?v=${item.key}`;
const isBusy = s => !!(s.scanning || s.pending || s.covers);
let toastTimeout;
function notify(text, success=true) {
  const el = $('#toast');
  const owner = document.querySelector('dialog[open]') || document.body;
  owner.append(el);
  el.innerHTML = (success ? icon('check') : '') + esc(text);
  el.hidden=false;
  clearTimeout(toastTimeout);
  toastTimeout=setTimeout(() => { el.hidden=true; }, 2000);
}
async function api(path, data, signal) {
  const res = await fetch(`/api/${path}`, {signal, ...(data === undefined ? {} : {
    method:'POST', headers:{'Content-Type':'application/json','X-Cinema':'1'},body:JSON.stringify(data),
  })});
  const result=await res.json();
  if(!res.ok) throw new Error(result.error || '本机服务连接失败');
  return result;
}
function fail(err) { if (err.name!=='AbortError') notify(err.message==='Failed to fetch' ? '无法连接影院，请检查本机服务' : err.message, false); }
async function copyFiles(ids) {
  if(operation || drag || !ids.length) return;
  setOperation('copy');
  const waiting=setTimeout(()=>notify('正在复制 '+number(ids.length)+' 件原件…',false),350);
  try {
    const {count}=await api('clipboard',ids.length===1 ? {id:ids[0]} : {ids});
    notify(count===1 ? '已复制原件，可直接 Ctrl+V 发给好友' : '已复制 '+number(count)+' 件原件，可直接 Ctrl+V 发给好友');
  } catch(e) { fail(e); }
  finally { clearTimeout(waiting); setOperation(null); }
}
function copySelected() {
  return copyFiles(list.filter(item=>selectedIds.has(item.id)).map(item=>item.id));
}
function fileDrag(e,item) {
  const data=e.dataTransfer;
  if(!data || !item || multi || drag || operation==='delete') return e.preventDefault();
  const href=location.origin+'/media/'+item.id+'?download=1';
  const name=item.name, type=item.mime || 'application/octet-stream';
  // Chromium consumes DownloadURL synchronously at dragstart. Never drag a
  // thumbnail, a local filesystem path, or the default HTML for an image.
  data.clearData();
  data.effectAllowed='copy';
  data.setData('DownloadURL',type+':'+name+':'+href);
  data.setData('text/uri-list',href);
  data.setData('text/plain',name);
}
function active(group, field, value) {
  $(group).querySelectorAll(`button[data-${field}]`).forEach(b=>{
    const yes = b.dataset[field]===value;
    b.classList.toggle('on', yes);
    b.setAttribute('aria-pressed', yes);
  });
}
function closeChoices() {
  document.querySelectorAll('.choice.open').forEach(el=>{el.classList.remove('open');el.firstElementChild.setAttribute('aria-expanded','false');});
}
function choice(parent, field, label, glyph, values) {
  const el = document.createElement('div');
  el.className='choice'; el.id=field;
  $(parent).append(el);
  const cur=filters[field];
  el.classList.toggle('selected',!!cur && field!=='sort');
  el.innerHTML = `<button aria-expanded="false" aria-label="${label || '排序'}">${icon(glyph,17)}<span>${cur || label}</span>${icon('down',15)}</button>
    <div class="options">${values.map(v=>`<button data-value="${v}" class="${cur===v?'on':''}">${v || label}${cur===v ? icon('check',16) : ''}</button>`).join('')}</div>`;
  el.firstElementChild.onclick=()=>{
    const open = !el.classList.contains('open');
    closeChoices();
    el.classList.toggle('open',open); el.firstElementChild.setAttribute('aria-expanded',open);
  };
  el.lastElementChild.onclick=e=>{
    const b=e.target.closest('[data-value]');
    if(!b) return;
    filters[field]=b.dataset.value;
    createChoices(); apply(true);
  };
}
function createChoices() {
  $('#filters').replaceChildren(); $('#order').replaceChildren();
  choice('#filters','family','全部底模','model',['', ...models]);
  choice('#filters','aspect','全部画幅','ratio',['','竖屏','横屏','方形']);
  choice('#order','sort','','sort',['最新优先','最早优先','文件大小']);
}
function readStatus(s) {
  status=s;
  const warnings = s.warnings.length || s.coverErrors || s.errors;
  const el=$('#status');
  el.classList.toggle('working',isBusy(s)); el.classList.toggle('warn',!!warnings);
  el.querySelector('span').textContent=s.scanning ? '正在扫描' : s.pending ? `解析中 · ${number(s.pending)}` : s.covers ? `封面生成中 · ${number(s.covers)}` : warnings ? '查看索引提示' : '本地已同步';
  for(const [id,key] of [['#favCount','favorites'],['#basketCount','basket']]) {
    $(id).textContent=number(s[key]); $(id).hidden=!s[key];
  }
  $('#rescan').classList.toggle('busy',!!s.scanning);
  if(sources.open) drawSources();
}
let searchTimer, searchToken=0, searchRequest;
async function search(reset=true) {
  const q=$('#search').value.trim();
  const token=++searchToken;
  searchRequest?.abort();
  searchRequest=new AbortController();
  try {
    const found=q ? new Set(await api('search?q='+encodeURIComponent(q),undefined,searchRequest.signal)) : null;
    if(token!==searchToken) return;
    matches=found;
    apply(reset);
  } catch(e) { fail(e); }
}
function apply(reset=false) {
  const selected=filterItems(items,filters,matches);
  list=selected.list;
  if(reset) clearSelection();
  else if(selectedIds.size || anchorId) {
    const valid=new Set(list.map(item=>item.id));
    for(const id of selectedIds) if(!valid.has(id)) selectedIds.delete(id);
    if(!valid.has(anchorId)) anchorId=undefined;
    renderSelection();
  }
  $('#total').textContent=number(selected.total);
  $('#images').textContent=number(selected.total-selected.videos);
  $('#videos').textContent=number(selected.videos);
  $('#basketHelp').hidden=filters.view!=='basket';
  $('#basketHelp a').hidden=!status.basket;
  $('#deleteBasket').hidden=!status.basket;
  const resettable=!!(filters.family || filters.aspect || matches || filters.kind!=='all');
  $('#reset').hidden=!resettable;
  $('#result').textContent=`${number(list.length)} 件作品`; $('#result').hidden=!resettable;
  active('#tabs','view',filters.view); active('#kinds','kind',filters.kind); active('#modes','mode',mode);
  const empty=$('#empty'); empty.hidden=!!list.length;
  if (!list.length) {
    const first=!items.length;
    const waiting=first && (revision===undefined || status.scanning);
    const favorite=filters.view==='favorite';
    const allFavorited=!first && !resettable && filters.view==='all' && items.every(x=>x.favorite);
    $('#emptyIcon').innerHTML=icon(waiting?'refresh':first?'folder':resettable?'search':(favorite||allFavorited)?'star':'basket',33);
    $('#empty h2').textContent=waiting?'正在读取素材库':first?'还没有找到作品':resettable?'没有匹配的作品':allFavorited?'外面已清空，作品全在星标收藏中':favorite?'收藏夹还是空的':'暂时没有待清理作品';
    $('#empty p').textContent=waiting?'作品会在扫描后自动显示':first?'检查素材目录，或添加另一个本机文件夹。':resettable?'试试其他关键词，或放宽筛选条件。':allFavorited?'已收藏的作品会自动移出主画廊，保护不被误删。':favorite?'在卡片上点击星标，或在影院里按 F 收藏，作品会自动移入这里。':'在影院中按 B 标记作品，可在这里导出清理清单。';
    const action=$('#emptyAction'); action.hidden=waiting;
    action.textContent=first?'素材目录':resettable?'清除筛选':allFavorited?'查看星标收藏':'返回作品画廊';
    action.onclick=first?openSources:resettable?resetFilters:allFavorited?()=>changeView('favorite'):()=>changeView('all');
  }
  if(reset) viewport.scrollTop=0;
  relayout(!reset);
}
function resetFilters() {
  filters.kind='all'; filters.family=''; filters.aspect='';
  $('#search').value='';$('#clearSearch').hidden=true;
  clearTimeout(searchTimer);createChoices();search();
}
function changeView(view) {
  filters.view=view;
  resetFilters();
}

// Only a small window of cards has DOM nodes. Geometry is reused until filtering or resizing.
let preview, hoverTimer;
function stopPreview() {
  clearTimeout(hoverTimer);
  if(!preview) return;
  preview.parentElement?.classList.remove('playing');
  preview.pause(); preview.removeAttribute('src'); preview.load(); preview.remove(); preview=null;
}
function startPreview(tile,item) {
  stopPreview();
  if(drag?.active || operation || cinema.open || sources.open || !matchMedia('(hover:hover)').matches) return;
  hoverTimer=setTimeout(()=>{
    if(drag?.active || operation || !tile.matches(':hover') || !tile.isConnected || document.hidden || cinema.open || sources.open) return;
    const v=document.createElement('video');
    v.muted=true; v.defaultMuted=true; v.playsInline=true; v.loop=true; v.preload='none';
    v.onplaying=()=>{ if(preview===v) tile.classList.add('playing'); };
    v.src=url(item,true); preview=v; tile.querySelector('.photo')?.after(v);
    v.play().catch(()=>{ if(preview===v) stopPreview(); });
  },150);
}
function paintMarks(tile,item) {
  for(const btn of tile.querySelectorAll('[data-mark]')) {
    const isOn=!!item[btn.dataset.mark], fav=btn.dataset.mark==='favorite';
    btn.classList.toggle('on',isOn); btn.setAttribute('aria-pressed',isOn);
    btn.title=fav?(isOn?'取消收藏':'星标收藏'):(isOn?'移出整理篮':'标记待清理');
    btn.setAttribute('aria-label',btn.title);
  }
}
function createCard(item) {
  const tile=document.createElement('article');
  tile.className='tile'; tile.dataset.id=item.id; tile.dataset.key=item.key; tile.tabIndex=0;
  const movie=item.kind==='video';
  tile.innerHTML=`<img class="photo" src="${url(item)}" draggable="false" decoding="async" alt="">
    <span class="checkmark" aria-hidden="true">${icon('check',18)}</span>
    <div class="caption"><strong>${esc(item.name)}</strong><span class="tag">${esc(item.family)}</span></div>
    ${movie?`<span class="duration">${icon('play',14)}<span>${item.duration ? time(item.duration) : '视频'}</span></span>`:''}
    <span class="resolution" ${movie && item.width ? '' : 'hidden'}>${item.width} × ${item.height}</span>
    <div class="pin"><button data-delete title="移入回收站" aria-label="移入回收站">${icon('trash',17)}</button><button data-mark="favorite">${icon('star',17)}</button><button data-mark="basket">${icon('basket',17)}</button><button data-copy-file title="复制文件" aria-label="复制文件">${icon('copy',17)}</button></div>`;
  tile.querySelector('img').onerror=e=>{
    e.target.hidden=true;
    tile.insertAdjacentHTML('afterbegin',`<div class="missing">${icon(movie?'video':'image',30)}<span>封面不可用</span></div>`);
  };
  if(movie) {
    tile.addEventListener('pointerenter',()=>startPreview(tile,item));
    tile.addEventListener('pointerleave',stopPreview);
  }
  tile.addEventListener('keydown',e=>{
    if(e.target!==tile || !['Enter',' '].includes(e.key)) return;
    e.preventDefault();
    if(!e.repeat) activateCard(tile,e);
  });
  return tile;
}
function draw() {
  raf=0;
  if(!layout) return;
  const y=viewport.scrollTop, h=viewport.clientHeight, overscan=Math.max(330, h*.63);
  const boxes=visible(layout,y-overscan,y+h+overscan);
  const keep=new Set(boxes.map(b=>b.item.id));
  for(const [id,tile] of cards) {
    if(keep.has(id) && tile.dataset.key===byId.get(id)?.key) continue;
    if(tile.contains(preview)) stopPreview();
    tile.remove(); cards.delete(id);
  }
  const frag=document.createDocumentFragment();
  for(const box of boxes) {
    const {item,x,y,w,h,index}=box;
    let tile=cards.get(item.id);
    if(!tile) { tile=createCard(item); cards.set(item.id,tile);frag.append(tile); }
    if(tile.box===box) continue;
    tile.box=box;
    tile.dataset.index=index;
    tile.style.cssText=`width:${w}px;height:${h}px;transform:translate(${x}px,${y}px)`;
    paintMarks(tile,item);
    paintSelection(tile,item);
    tile.querySelector('.tag').textContent=item.family;
    if(item.kind==='video') {
      tile.querySelector('.duration span').textContent=item.duration?time(item.duration):'视频';
      const res=tile.querySelector('.resolution'); res.hidden=!item.width;res.textContent=`${item.width} × ${item.height}`;
    }
  }
  if(frag.childElementCount) wall.append(frag);
  $('#toTop').hidden=y<1.5*h;
}
function relayout(anchor) {
  if(drag) endDrag();
  const y=viewport.scrollTop;
  const first=anchor && y && layout ? visible(layout,y,y+1)[0] : null;
  lastLayoutWidth=wall.clientWidth;
  layout=arrange(list,lastLayoutWidth,mode);
  wall.style.height=layout.height+'px';
  if(first) {
    const pos=layout.positions.find(b=>b.item.id===first.item.id);
    if(pos) viewport.scrollTop=pos.y+y-first.y;
  }
  draw();
}
viewport.addEventListener('scroll',()=>{if(!raf) raf=requestAnimationFrame(draw);},{passive:true});
new ResizeObserver(()=>{if(wall.clientWidth!==lastLayoutWidth) relayout(true);else draw();}).observe(viewport);

// Keep the selection and Shift anchor by id. Tiles are recycled on every scroll.
function paintSelection(tile,item) {
  const checked=selectedIds.has(item.id);
  if(tile.multi===multi && tile.checked===checked) return;
  tile.multi=multi; tile.checked=checked;
  tile.draggable=!multi;
  tile.querySelector('.pin').inert=multi;
  tile.classList.toggle('selected',checked);
  tile.setAttribute('role',multi?'checkbox':'button');
  tile.setAttribute('aria-label',(multi?'选择 ':'查看 ')+item.name);
  if(multi) tile.setAttribute('aria-checked',checked);
  else tile.removeAttribute('aria-checked');
}
function renderSelection() {
  const count=selectedIds.size;
  multiButton.setAttribute('aria-pressed',multi);
  viewport.classList.toggle('multi',multi);
  viewport.classList.toggle('has-selection',!!count);
  selectionBar.hidden=!count;
  const label='已选 '+number(count)+' 项';
  if($('#selectedCount').textContent!==label) $('#selectedCount').textContent=label;
  for(const tile of cards.values()) paintSelection(tile,tile.box.item);
}
function clearSelection() {
  endDrag();
  multi=false; anchorId=undefined; selectedIds.clear();
  renderSelection();
}
function selectAll() {
  if(operation || drag || !list.length) return;
  multi=true;
  selectedIds=new Set(list.map(item=>item.id));
  anchorId??=list[0].id;
  renderSelection();
}
function activateCard(tile,e) {
  if(operation || drag) return;
  const {index,item}=tile.box;
  if(list[index]?.id!==item.id) return;
  const ctrl=e.ctrlKey || e.metaKey;
  if(!multi && !ctrl && !e.shiftKey) {
    anchorId=item.id;
    player.open(list,index);
    return;
  }
  multi=true;
  if(e.shiftKey) {
    const start=list.findIndex(x=>x.id===anchorId);
    if(!ctrl) selectedIds.clear();
    const from=start<0?index:start;
    for(let i=Math.min(from,index);i<=Math.max(from,index);i++) selectedIds.add(list[i].id);
    if(start<0) anchorId=item.id;
  } else if(selectedIds.delete(item.id)) {
    if(anchorId===item.id) anchorId=[...selectedIds].at(-1);
  } else {
    selectedIds.add(item.id);
    anchorId=item.id;
  }
  renderSelection();
}
multiButton.onclick=()=>{
  if(multi) clearSelection();
  else { multi=true; renderSelection(); }
};
$('#selectAll').onclick=selectAll;
$('#cancelSelection').onclick=clearSelection;

// Delay pointer capture until the drag threshold so stationary clicks still
// reach the original card. Only a gutter can start a drag outside multi mode.
let suppressClick=false;
// Keep button presses out of native file dragging, even if the pointer moves.
let pinPress=false;
wall.addEventListener('dragstart',e=>{
  const tile=e.target.closest('.tile');
  if(!tile || pinPress || multi || drag) return e.preventDefault();
  stopPreview();
  suppressClick=true;
  fileDrag(e,tile.box.item);
});
viewport.addEventListener('pointerdown',e=>{
  suppressClick=false;
  pinPress=!!e.target.closest('.pin');
  if(e.button!==0 || e.pointerType!=='mouse' || operation || !list.length || drag) return;
  if(e.target.closest('.tile') && !multi) return;
  if(e.clientX>=viewport.getBoundingClientRect().left+viewport.clientWidth) return; // scrollbar
  const r=wall.getBoundingClientRect();
  drag={pointer:e.pointerId, startX:e.clientX, startY:e.clientY, x:e.clientX-r.left, y:e.clientY-r.top,
    toggle:e.ctrlKey || e.metaKey, add:e.shiftKey, previous:selectedIds, wasMulti:multi};
});
function queueDrag() {
  if(drag?.active && !drag.frame) drag.frame=requestAnimationFrame(updateDrag);
}
function updateDrag(now) {
  const d=drag;
  d.frame=0;
  const bounds=viewport.getBoundingClientRect();
  const edge=Math.min(80,bounds.height/4);
  const dy=Math.max(0,d.clientY-bounds.bottom+edge)-Math.max(0,bounds.top+edge-d.clientY);
  if(now && dy && edge) {
    const before=viewport.scrollTop;
    const elapsed=Math.min(40,now-(d.lastFrame || now-16));
    const speed=Math.sign(dy)*Math.min(1,Math.abs(dy)/edge)**2;
    viewport.scrollTop+=speed*elapsed*1.65;
    if(before!==viewport.scrollTop) queueDrag();
  }
  d.lastFrame=now;
  // After scrolling only the pointer end moves in wall coordinates. Clip the
  // painted rectangle to the viewport, but hit-test the full virtual range.
  const r=wall.getBoundingClientRect();
  const x=Math.min(bounds.right,Math.max(bounds.left,d.clientX))-r.left;
  const y=Math.min(bounds.bottom,Math.max(bounds.top,d.clientY))-r.top;
  const left=Math.min(x,d.x), right=Math.max(x,d.x), top=Math.min(y,d.y), bottom=Math.max(y,d.y);
  const visibleTop=Math.max(bounds.top,top+r.top), visibleBottom=Math.min(bounds.bottom,bottom+r.top);
  marquee.hidden=false;
  marquee.style.cssText='left:'+(left+r.left)+'px;top:'+visibleTop+'px;width:'+Math.max(1,right-left)+'px;height:'+Math.max(1,visibleBottom-visibleTop)+'px';
  selectedIds=selectRectangle(layout.positions,{left,top,right,bottom},d.toggle || d.add ? d.previous : undefined,d.toggle);
  multi=d.wasMulti || !!selectedIds.size;
  renderSelection();
}
function endDrag(cancel=false) {
  const d=drag;
  drag=null;
  if(!d?.active) return;
  cancelAnimationFrame(d.frame);
  if(viewport.hasPointerCapture(d.pointer)) viewport.releasePointerCapture(d.pointer);
  viewport.classList.remove('dragging');
  marquee.hidden=true;
  if(cancel) { selectedIds=d.previous; multi=d.wasMulti; renderSelection(); }
  else anchorId=[...selectedIds].at(-1);
}
window.addEventListener('pointermove',e=>{
  if(drag?.pointer!==e.pointerId) return;
  if(!(e.buttons&1)) return endDrag(true);
  if(!drag.active) {
    if(Math.hypot(e.clientX-drag.startX,e.clientY-drag.startY)<5) return;
    drag.active=true; suppressClick=true;
    stopPreview(); closeChoices();
    viewport.focus({preventScroll:true});
    viewport.setPointerCapture(e.pointerId);
    viewport.classList.add('dragging');
  }
  drag.clientX=e.clientX; drag.clientY=e.clientY;
  queueDrag();
});
viewport.addEventListener('scroll',queueDrag,{passive:true});
window.addEventListener('pointerup',e=>{
  if(drag?.pointer!==e.pointerId) return;
  if(drag.active) {
    drag.clientX=e.clientX; drag.clientY=e.clientY;
    cancelAnimationFrame(drag.frame);
    updateDrag();
  }
  endDrag();
});
for(const event of ['pointercancel','lostpointercapture']) viewport.addEventListener(event,e=>{
  if(drag?.pointer===e.pointerId) endDrag(true);
});
window.addEventListener('blur',()=>endDrag(true));
viewport.addEventListener('click',e=>{
  if(suppressClick && e.detail) { e.preventDefault(); e.stopPropagation(); suppressClick=false; }
},true);

function setOperation(name) {
  operation=name;
  selectionBar.setAttribute('aria-busy',!!name);
  for(const btn of selectionBar.querySelectorAll('button')) btn.disabled=!!name;
  multiButton.disabled=$('#deleteBasket').disabled=!!name;
  $('#favoriteSelected').classList.toggle('working',name==='favorite');
  $('#copySelected').classList.toggle('working',name==='copy');
  $('#copyFile').disabled=!!name;
  $('#copyFile').setAttribute('aria-busy',name==='copy');
  $('#deleteSelected').classList.toggle('working',name==='delete');
}
async function saveMark(item,field,value) {
  const s=await api('mark',{id:item.id,field,value});
  item[field]=Number(value);
  const live=byId.get(item.id);
  if(live) live[field]=item[field];
  if(s.revision>=status.revision) readStatus(s);
  if(!isBusy(s) && s.revision===revision+1) revision=s.revision;
  if(cards.has(item.id)) paintMarks(cards.get(item.id),live || item);
}
async function mark(item,field) {
  const key=item.id+field;
  if(operation || pendingMarks.has(key)) return;
  pendingMarks.add(key);
  try {
    const value=!item[field];
    await saveMark(item,field,value);
    if(cinema.open) player.refreshMarks();
    else if(filters.view===field || (filters.view==='all' && field==='favorite')) apply();
    notify(field==='basket'?(value?'已标记待清理，原件保留':'已移出整理篮'):(value?'已移入星标收藏（主画廊已隐藏）':'已取消收藏，回到作品画廊'));
  } catch(e) { fail(e); } finally { pendingMarks.delete(key); }
}
async function favoriteSelected() {
  if(operation || !selectedIds.size) return;
  const targets=list.filter(item=>selectedIds.has(item.id) && !item.favorite);
  if(!targets.length) return notify('所选作品已全部收藏');
  const count=targets.length;
  setOperation('favorite');
  let failed=0;
  // /mark accepts one id. Limit simultaneous requests even for a full library.
  async function worker() {
    while(targets.length) {
      const item=targets.pop();
      try { await saveMark(item,'favorite',true); }
      catch { failed++; }
    }
  }
  try {
    await Promise.all(Array.from({length:Math.min(4,targets.length)},worker));
    if(filters.view==='all') {
      apply();
      if(!selectedIds.size) clearSelection();
    }
    if(failed) notify('有 '+failed+' 件作品未能收藏，请重试',false);
    else notify('已将 '+number(count)+' 件作品移入星标收藏');
  } finally { setOperation(null); }
}
function deleteSelected() {
  if(operation || drag || !selectedIds.size) return;
  const targets=list.filter(item=>selectedIds.has(item.id));
  const ids=targets.map(item=>item.id);
  const favHits=targets.filter(item=>item.favorite).length;
  if(favHits) {
    if(!window.confirm('选中的作品里包含 '+number(favHits)+' 件「星标收藏」，确认一并移入 Windows 回收站吗？')) return;
  } else if(ids.length>1 && !window.confirm('将选中的 '+number(ids.length)+' 件作品移入 Windows 回收站？')) return;
  return removeItems(ids,'selection');
}
async function removeItems(ids,source='single') {
  const basket=source==='basket';
  if(operation || (!basket && !ids.length)) return false;
  stopPreview();
  setOperation('delete');
  try {
    const res=basket ? await api('basket/delete',{}) : await api('delete',{ids});
    const removed=new Set(res.deletedIds);
    if(res.status) {
      readStatus(res.status);
      if(!isBusy(res.status) && res.status.revision===revision+1) revision=res.status.revision;
    }
    if(removed.size) {
      items=items.filter(x=>!removed.has(x.id));
      for(const id of removed) byId.delete(id);
      if(!cinema.open) apply();
    }
    if(res.failed?.length) {
      const count=removed.size ? '已移入 '+removed.size+' 件，' : '';
      notify(count+res.failed.length+' 件失败 · '+res.failed[0].error,false);
    } else if(removed.size) {
      if(source==='selection' && !selectedIds.size) clearSelection();
      notify(source==='single' ? '已移入 Windows 回收站' : '已将'+(basket?'整理篮':'')+' '+number(removed.size)+' 件作品移入回收站');
    } else {
      notify('作品已不在当前素材库中',false);
      schedule(0);
    }
    return removed.size>0;
  } catch(e) { fail(e); return false; }
  finally { setOperation(null); }
}
function deleteBasketAll() {
  const count=status.basket||0;
  if(operation || !count) return;
  if(window.confirm('确认将整理篮里的全部 '+count+' 件作品移入 Windows 回收站吗？（可在回收站还原）')) return removeItems([],'basket');
}
$('#favoriteSelected').onclick=favoriteSelected;
$('#copySelected').onclick=copySelected;
$('#deleteSelected').onclick=deleteSelected;
const player=mountCinema({api, esc, time, url, notify, fail, mark, copyFiles, fileDrag, remove: item => removeItems([item.id]), stopPreview, onClose(item){
  apply();
  const box=layout.positions.find(b=>b.item.id===item?.id);
  if(box && (box.y<viewport.scrollTop || box.y+box.h>viewport.scrollTop+viewport.clientHeight)) {
    viewport.scrollTop=box.y-Math.max(0,(viewport.clientHeight-box.h)/2);
  }
  viewport.focus({preventScroll:true});
}});
wall.onclick=e=>{
  const tile=e.target.closest('.tile'); if(!tile) return;
  if(multi || e.ctrlKey || e.metaKey || e.shiftKey) return activateCard(tile,e);
  if(e.target.closest('[data-copy-file]')) return copyFiles([tile.dataset.id]);
  if(e.target.closest('[data-delete]')) {
    const item=tile.box.item;
    if(item?.favorite && !window.confirm('该作品在「星标收藏」中，确认移入 Windows 回收站吗？')) return;
    return removeItems([tile.dataset.id]);
  }
  const btn=e.target.closest('[data-mark]');
  if(btn) mark(tile.box.item,btn.dataset.mark);
  else activateCard(tile,e);
};
function drawSources() {
  $('#roots').innerHTML=(status.roots || []).map(path=>`<div class="root">${icon('disk',20)}${esc(path)}</div>`).join('');
  const lines=[`${number(status.total||0)} 件作品 · ${$('#status span').textContent}`];
  if(status.errors) lines.push(`${status.errors} 件作品解析异常`);
  if(status.coverErrors) lines.push(`${status.coverErrors} 张封面不可用`);
  $('#stats').textContent=lines.concat(status.warnings||[]).join('\n');
}
function openSources() {
  stopPreview();closeChoices();drawSources();$('#pathError').hidden=true;
  sources.showModal();
}
async function rescan() {
  try { readStatus(await api('scan',{}));notify('正在重新扫描素材目录'); schedule(450); }
  catch(e) {fail(e);}
}
$('#addRoot').onsubmit=async e=>{
  e.preventDefault();const button=$('#addRoot button');button.disabled=true;
  try {
    readStatus(await api('roots',{path:$('#path').value}));
    $('#path').value=''; $('#pathError').hidden=true;
    notify('已添加目录，正在扫描');schedule(400);
  } catch(e) {$('#pathError').textContent=e.message;$('#pathError').hidden=false;}
  finally {button.disabled=false;}
};
let refreshTimer;
function schedule(ms) { clearTimeout(refreshTimer);refreshTimer=setTimeout(refresh,ms); }
async function refresh() {
  if(loading) return;
  loading=true;
  try {
    const s=await api('status');
    if(operation || drag || s.revision<revision) return schedule(1000);
    readStatus(s);
    if(revision!==s.revision && !cinema.open && !pendingMarks.size) {
      const payload=await api('library');
      if(operation || drag || cinema.open || pendingMarks.size || payload.status.revision<revision) return schedule(1000);
      items=payload.items; byId=new Map(items.map(x=>[x.id,x])); revision=payload.status.revision;
      if($('#search').value.trim()) await search(false); else apply();
    }
    schedule(isBusy(s)?1300:6000);
  } catch(e) {
    $('#status span').textContent='连接已断开，重试中';$('#status').classList.add('warn');
    if(revision===undefined) {status.scanning=false;revision=0;apply();}
    schedule(3200);
  } finally { loading=false; }
}
decorate();createChoices();apply();refresh();
$('#tabs').onclick=e=>{const b=e.target.closest('[data-view]');if(b) changeView(b.dataset.view);};
$('#kinds').onclick=e=>{const b=e.target.closest('[data-kind]');if(b) {filters.kind=b.dataset.kind;apply(true);}};
$('#modes').onclick=e=>{const b=e.target.closest('[data-mode]');if(b) {mode=b.dataset.mode;localStorage.setItem('nightfall-layout',mode);apply();}};
$('#search').oninput=()=>{
  clearSelection();
  $('#clearSearch').hidden=!$('#search').value;
  clearTimeout(searchTimer);searchTimer=setTimeout(search,115);
};
$('#clearSearch').onclick=()=>{$('#search').value='';$('#clearSearch').hidden=true;search();$('#search').focus();};
$('#reset').onclick=resetFilters;
$('#deleteBasket').onclick=deleteBasketAll;
$('#directories').onclick=$('#status').onclick=openSources;
$('#rescan').onclick=$('#scanAgain').onclick=rescan;
$('#toTop').onclick=()=>viewport.scrollTo({top:0,behavior:'smooth'});
$('[data-close]').onclick=()=>sources.close();
sources.addEventListener('click',e=>{if(e.target===sources && !sources.matches(':hover')) sources.close();});
document.addEventListener('click',e=>{if(!e.target.closest('.choice')) closeChoices();});
document.addEventListener('visibilitychange',()=>{if(document.hidden) stopPreview(); else schedule(100);});
document.addEventListener('keydown',e=>{
  if(e.defaultPrevented || e.altKey || e.isComposing || cinema.open || sources.open) return;
  if(e.key==='Escape') {
    closeChoices(); $('#search').blur();
    if(!operation) clearSelection();
    return;
  }
  if(e.target.matches('input,textarea,select') || e.target.isContentEditable || drag) return;
  if(e.ctrlKey || e.metaKey) {
    if(e.key.toLowerCase()==='a' && !e.shiftKey) { e.preventDefault(); selectAll(); }
    if(e.key.toLowerCase()==='c' && !e.shiftKey && selectedIds.size && !getSelection().toString()) {
      e.preventDefault();
      if(!e.repeat) copySelected();
    }
    return;
  }
  if(e.key==='Delete' && selectedIds.size) {
    e.preventDefault();
    if(!e.repeat) deleteSelected();
  }
  if(e.key==='/') {e.preventDefault();$('#search').focus();}
});
