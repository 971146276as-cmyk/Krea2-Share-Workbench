import {icon} from './icons.js';

const $ = selector => document.querySelector(selector);
const fileSize = size => size < 1048576 ? `${(size/1024).toFixed(1)} KB` : size < 1073741824 ? `${(size/1048576).toFixed(2)} MB` : `${(size/1073741824).toFixed(2)} GB`;
const date = ms => new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(ms);

export function mountCinema({api,esc,time,url,notify,fail,mark,copyFiles,fileDrag,remove,stopPreview,onClose}) {
  const dialog=$('#cinema'), stage=$('#photograph'), rail=$('#rail'), panel=$('#panel'), meta=$('#metadata');
  let list=[], index, request, current, timer, touch, preloaded=[], deleting=false;
  const item=()=>list[index];
  function refreshMarks() {
    const entry=item();
    if(!entry) return;
    for(const [id,field,label,selected,glyph] of [['#star','favorite','收藏','已收藏','star'],['#review','basket','待清理','已标记','basket']]) {
      const btn=$(id);
      btn.classList.toggle('on',!!entry[field]);btn.setAttribute('aria-pressed',!!entry[field]);
      btn.innerHTML=icon(glyph)+(entry[field]?selected:label);
    }
  }
  function setPanel(show) {
    panel.hidden=!show;
    $('#infoToggle').classList.toggle('on',show);
    $('#infoToggle').setAttribute('aria-pressed',show);
    strip();
  }
  function strip() {
    if(!dialog.open) return;
    const capacity=Math.max(1,Math.min(13,Math.floor((rail.clientWidth-16)/(innerWidth<=1030?65:84))));
    const n=Math.min(list.length,capacity%2?capacity:capacity-1);
    const start=Math.max(0,Math.min(list.length-n,index-Math.floor(n/2)));
    rail.innerHTML=list.slice(start,start+n).map((e,i)=>`<button data-index="${start+i}" title="${esc(e.name)}" aria-label="查看第 ${start+i+1} 件" class="${start+i===index?'on':''}"><img src="${url(e)}" alt="">${e.kind==='video'?icon('play',14):''}</button>`).join('');
  }
  function metadata(entry) {
    const info=entry.info;
    const copy = key=>`<button data-copy="${key}" class="copy">${icon('copy',14)}复制</button>`;
    const placeholder = text=>`<div class="placeholder">${text}</div>`;
    const prompt = (key,label,sub)=>`<section><h3>${label}<small>${sub}</small>${info[key]?copy(key):''}</h3>${info[key]?`<div class="prompt ${key}">${esc(info[key])}</div>`:placeholder('未记录')}</section>`;
    const facts=[entry.width && entry.height?`${entry.width} × ${entry.height}`:null, entry.duration?time(entry.duration):null, fileSize(entry.bytes),date(entry.mtime)];
    const params=[['Seed',info.seed],['步数',info.steps],['CFG',info.cfg],['采样器',info.sampler],['调度器',info.scheduler],['编码',info.codec?.toUpperCase()],['帧率',info.fps?`${info.fps} fps`:null]].filter(([,v])=>v!=='' && v!=null);
    const loras=(info.loras||[]).map(l=>`<div class="lora"><span>${esc(l.name)}</span><b>${l.weight==null?'—':esc(l.weight)}${l.clip!=null && l.clip!==l.weight?` · CLIP ${esc(l.clip)}`:''}</b></div>`).join('');
    const hasGeneration=info.model || info.positive || info.negative || loras || info.seed || info.steps || info.cfg;
    meta.innerHTML=`<section><h2>作品信息 <span class="filetype">${esc(entry.name.split('.').pop().toUpperCase())}</span></h2>
      <div class="facts">${facts.filter(Boolean).map(v=>`<span>${esc(v)}</span>`).join('')}</div></section>
      <section><h3>底模 <small>Base model</small></h3><div class="model-row">${entry.family!=='其他'?`<span class="family">${esc(entry.family)}</span>`:''}${info.model?`<span>${esc(info.model)}</span>`:placeholder(entry.family==='其他'?'未记录':'按路径或节点归类')}</div></section>
      ${hasGeneration ? prompt('positive','正向提示词','Prompt')+prompt('negative','负向提示词','Negative prompt') : `<section>${placeholder(entry.problem?'无法解析作品，请检查原文件。':'未检测到可读取的生成参数。')}</section>`}
      ${params.length?`<section><h3>参数 <small>Parameters</small></h3><div class="pills">${params.map(([key,v])=>`<div class="pill"><span>${key}</span>${esc(v)}</div>`).join('')}</div></section>`:''}
      ${loras?`<section><h3>LoRA <small>${info.loras.length} 个模型</small></h3>${loras}</section>`:''}
      <section><h3>文件路径 ${copy('path')}</h3><div class="file-path">${esc(entry.path)}</div></section>`;
  }
  function stopVideo() {
    const v=stage.querySelector('video');
    if(v) {v.onerror=null;v.pause();v.removeAttribute('src'); v.load();}
  }
  function display(next) {
    if(next<0 || next>=list.length || !dialog.open) return;
    request?.abort();clearTimeout(timer);current=null;
    index=next;
    const entry=item();
    $('#filmName').textContent=entry.name;$('#filmName').title=entry.name;
    $('#ordinal').innerHTML=`${next+1}<em>/</em><span>${list.length.toLocaleString('en-US')}</span>`;
    $('#prev').disabled=index===0;$('#next').disabled=index===list.length-1;
    refreshMarks(); strip();
    stopVideo();stage.replaceChildren();stage.classList.remove('zoom');
    const movie=entry.kind==='video';
    for(const id of ['#sendToStudio','#saveBgCard','#studioSep']) { const el=$(id); if(el) el.hidden=movie; }
    const view=movie ? document.createElement('video') : (preloaded.find(img=>img.dataset.id===entry.id) || new Image());
    if(movie) {
      view.playsInline=true;view.controls=true;view.loop=true;view.preload='auto';view.poster=url(entry);view.autoplay=true;
      // Native controls swallow pointerdown in Chrome. Only arm a file drag
      // when the user actually presses the picture, never on the seek bar.
      view.addEventListener('pointerdown',e=>{
        view.draggable=e.pointerType==='mouse' && e.button===0 && view.getBoundingClientRect().bottom-e.clientY>76;
      });
      const disarm=()=>{ view.draggable=false; };
      for(const event of ['pointerup','pointercancel','dragend']) view.addEventListener(event,disarm);
    } else {
      view.alt=entry.name;view.decoding='async';view.fetchPriority='high';
      view.onclick=e=>{
        const rect=stage.getBoundingClientRect();
        const x=(e.clientX-rect.x)/rect.width,y=(e.clientY-rect.y)/rect.height;
        stage.style.setProperty('--zoom-width',`${Math.max(view.naturalWidth,Math.round(stage.clientWidth*1.6))}px`);
        if(stage.classList.toggle('zoom')) {stage.scrollLeft=(stage.scrollWidth-stage.clientWidth)*x;stage.scrollTop=(stage.scrollHeight-stage.clientHeight)*y;}
      };
    }
    view.draggable=!movie;
    view.ondragstart=e=>fileDrag(e,entry);
    view.onerror=()=>{
      if(view.parentElement!==stage) return;
      stage.innerHTML=`<div class="media-error">${movie?'浏览器无法播放此视频，请从资源管理器打开原件。':'无法显示此图片，请确认原件仍在素材目录。'}</div>`;
    };
    if(!view.hasAttribute('src')) view.src=url(entry,true);
    stage.append(view);
    if(movie) view.play().catch(()=>{});
    meta.scrollTop=0;meta.innerHTML='<p class="placeholder">正在读取作品信息…</p>';
    request=new AbortController();
    const {signal}=request;
    const load=async()=>{
      try {
        const details=await api(`item/${entry.id}`,undefined,signal);
        if(signal.aborted) return;
        current=details; metadata(current);
        if(!details.width && !details.problem) timer=setTimeout(load,900);
      } catch(e) {if(!signal.aborted) meta.textContent=e.message;}
    };
    load();
    // Fetch only immediate neighbours, and only when the viewer stops stepping.
    preloaded=[];
    setTimeout(()=>{
      if(signal.aborted) return;
      for(const x of [list[index+1],list[index-1]]) {
        if(x?.kind!=='image'|| x.bytes>24*1024*1024) continue;
        const img=new Image(); img.dataset.id=x.id; img.fetchPriority='low';
        img.onerror=()=>{ if(!img.isConnected) preloaded=preloaded.filter(x=>x!==img); };
        img.src=url(x,true);preloaded.push(img);
      }
    },170);
  }
  const step=delta=>display(index+delta);
  const leave=()=>{ if(dialog.open) dialog.close(); };
  function cleanup() {
    if(document.fullscreenElement) document.exitFullscreen().catch(()=>{});
    request?.abort();clearTimeout(timer);stopVideo();
    stage.replaceChildren();rail.replaceChildren();meta.replaceChildren();preloaded=[];current=null;
    onClose(item());list=[];
  }
  dialog.addEventListener('close',cleanup);
  rail.onclick=e=>{const b=e.target.closest('button');if(b) display(+b.dataset.index);};
  new ResizeObserver(strip).observe(rail);
  async function deleteCurrent() {
    const entry=item();
    if(!entry || deleting) return;
    if(entry.favorite && !window.confirm('该作品已加入「星标收藏」，确认移入 Windows 回收站吗？')) return;
    deleting=true;
    const btn=$('#trash');
    if(btn) btn.disabled=true;
    try {
      // Release video/media handle before Windows moves the file to Recycle Bin.
      request?.abort(); clearTimeout(timer); stopVideo();
      stage.replaceChildren();
      const ok=await remove(entry);
      if(!ok) { display(index); return; }
      list.splice(index,1);
      if(!list.length) { leave(); return; }
      display(Math.min(index,list.length-1));
    } finally {
      deleting=false;
      if(btn) btn.disabled=false;
    }
  }
  $('#exit').onclick=$('#close').onclick=leave;
  $('#prev').onclick=()=>step(-1);$('#next').onclick=()=>step(1);
  $('#star').onclick=()=>mark(item(),'favorite');$('#review').onclick=()=>mark(item(),'basket');
  $('#trash').onclick=deleteCurrent;
  function copyCurrent() {
    if(item() && !deleting) return copyFiles([item().id]);
  }
  $('#copyFile').onclick=copyCurrent;
  async function sendToStudio(mode) {
    const entry=item();
    if(!entry || entry.kind!=='image' || deleting) return;
    const btn=$(mode==='bgcard'?'#saveBgCard':'#sendToStudio');
    if(btn) btn.disabled=true;
    try {
      const res=await api('send-to-studio',{id:entry.id,mode});
      const who=res.matchedCharacter?.zh ? `（已识别：${res.matchedCharacter.zh}${res.matchedPreset?' · '+res.matchedPreset.name:''}）` : '';
      if(res.deliveredToOpenWindow) {
        notify(mode==='bgcard' ? `已送到工作台${who}！请确认保存为背景卡片` : `已送到工作台${who}，直接换种子即可重抽`);
      } else if(res.openUrl) {
        const win=window.open(res.openUrl,'comfy_studio_workbench');
        if(!win) notify('浏览器拦截了新窗口，请允许本机弹窗后重试，或先打开已配置的工作台',false);
        else notify(mode==='bgcard' ? `已打开工作台并载入背景卡片${who}` : `已打开工作台并载入该作品${who}`);
      }
    } catch(e) { fail(e); }
    finally { if(btn) btn.disabled=false; }
  }
  $('#sendToStudio')?.addEventListener('click',()=>sendToStudio('import'));
  $('#saveBgCard')?.addEventListener('click',()=>sendToStudio('bgcard'));
  $('#infoToggle').onclick=()=>setPanel(panel.hidden);
  $('#full').onclick=async()=>{
    try { if(document.fullscreenElement) await document.exitFullscreen();else await document.documentElement.requestFullscreen(); }
    catch {notify('浏览器未允许全屏',false);}
  };
  $('#reveal').onclick=()=>api('reveal',{id:item().id}).catch(fail);
  meta.onclick=async e=>{
    const btn=e.target.closest('[data-copy]'); if(!btn || !current) return;
    const key=btn.dataset.copy;
    try {
      await navigator.clipboard.writeText(key==='path'?current.path:current.info[key]);
      btn.innerHTML=icon('check',14)+'已复制';
      setTimeout(()=>{btn.innerHTML=icon('copy',14)+'复制';},1300);
    } catch { notify('请允许浏览器写入剪贴板，或手动选择文本复制',false); }
  };
  // Replacing metadata or the film strip may remove the focused button.
  document.addEventListener('keydown',e=>{
    if(!dialog.open || e.defaultPrevented || e.altKey || e.isComposing) return;
    const key=e.key.toLowerCase();
    if(e.ctrlKey || e.metaKey) {
      if(key!=='c' || e.shiftKey || e.target.matches('input,textarea,select') || e.target.isContentEditable || getSelection().toString()) return;
      e.preventDefault();
      if(!e.repeat) copyCurrent();
      return;
    }
    // A dragged video keeps focus. Chromium toggles it on Space keyup, so
    // handling the same press again on keydown would immediately undo it.
    if(key===' ' && e.target.tagName==='VIDEO') return;
    if(!['arrowleft','arrowright','f',' ','escape','i','b','delete'].includes(key)) return;
    e.preventDefault();e.stopPropagation();
    if(key==='arrowleft') return step(-1);
    if(key==='arrowright') return step(1);
    if(e.repeat) return;
    if(key==='escape') leave();
    if(key==='f') mark(item(),'favorite');
    if(key==='b') mark(item(),'basket');
    if(key==='delete') deleteCurrent();
    if(key==='i') setPanel(panel.hidden);
    if(key===' ') {
      const movie=stage.querySelector('video');
      if(movie) movie.paused?movie.play().catch(fail):movie.pause();
    }
  });
  stage.addEventListener('touchstart',e=>{touch=e.touches.length===1?e.touches[0]:null;},{passive:true});
  stage.addEventListener('touchend',e=>{
    if(!touch || stage.classList.contains('zoom') || e.target.tagName==='VIDEO') return;
    const dx=e.changedTouches[0].clientX-touch.clientX,dy=e.changedTouches[0].clientY-touch.clientY;
    if(Math.abs(dx)>65 && Math.abs(dx)>Math.abs(dy)*1.8) step(dx<0?1:-1);
    touch=null;
  });
  return {refreshMarks,open(entries,position){
    stopPreview(); list=[...entries];index=position;
    dialog.showModal();setPanel(innerWidth>1030); display(position);dialog.focus({preventScroll:true});
  }};
}
