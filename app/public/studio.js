'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const catalogEmpty = () => ({version:1,style:{id:'my1',name:'my1 柔光水彩厚涂',description:'',seed:null,loras:[],thumbnail:''},characters:[],samples:{vertical:[],horizontal:[]},outfits:[]});
  const state = {
    catalog:catalogEmpty(), custom:{characters:[],samples:{vertical:[],horizontal:[]},outfits:[]},
    characterId:'', freeCharacter:'', sampleId:'', outfitId:'', orientation:'vertical',
    textDress:true, useSampleSeed:true, width:1080, height:1920,
    seed:null, randomSeed:true, batch:1, manualBase:'', prompt:'', promptDirty:false,
    status:null, history:[], historyFilter:'all', activeResult:null, activeImage:0,
    preview:null, generation:false, currentJobs:[], modal:null, composeRevision:0,
    update:null, localCardsOnly:false, handoffSeen:new Set(), hiddenCards:[], recipe:null, defaults:null, recipeChoices:{}, recipeReady:false, generationStarted:0, generationClock:null, comparing:false, appearance:null
  };
  const LOCAL_KEY='krea2-share-local-cards-v1';
  const VERSION_KEY='krea2-share-dismissed-update-v1';
  const SKILL_VERSION_KEY='krea2-share-dismissed-skill-v1';
  const clean = v => typeof v==='string' ? v : '';
  const arr = v => Array.isArray(v) ? v : [];
  const textOf = v => typeof v === 'string' ? v : '';
  const clamp = (v,min,max) => Math.max(min,Math.min(max,v));
  const allCharacters = () => [...arr(state.catalog.characters),...arr(state.custom.characters)];
  const allSamples = orientation => [...arr(state.catalog.samples?.[orientation]),...arr(state.custom.samples?.[orientation])];
  const allOutfits = () => [...arr(state.catalog.outfits),...arr(state.custom.outfits)];
  const selectedCharacter = () => allCharacters().find(c=>c.id===state.characterId);
  const selectedSample = () => [...allSamples('vertical'),...allSamples('horizontal')].find(c=>c.id===state.sampleId);
  const selectedOutfit = () => allOutfits().find(c=>c.id===state.outfitId);
  const style = () => {const c=state.catalog.style||catalogEmpty().style,r=state.recipe||{};return {...c,name:r.styleName||c.name,description:r.styleDescription||c.description,thumbnail:r.styleThumbnail||c.thumbnail,loras:r.loras||c.loras};};
  const isLocalCard = card => Boolean(card && card._localOnly);
  const cardPrompt = card => clean(card?.prompt || card?.promptText || card?.text || '');
  const cardName = card => clean(card?.name || card?.title || card?.label || card?.id || '');
  const cardDesc = card => clean(card?.description || card?.subtitle || card?.summary || '');
  const cardThumb = card => clean(card?.thumbnail || card?.thumb || card?.image || '');

  function el(tag, cls='', text='') {
    const node=document.createElement(tag);
    if(cls)node.className=cls;
    if(text!=='')node.textContent=text;
    return node;
  }
  function btn(text,handler,cls='btn') {
    const b=el('button',cls,text);b.type='button';b.addEventListener('click',handler);return b;
  }
  function toggle(id,hidden){$(id).classList.toggle('hidden',hidden)}
  function toast(message,error=false,ms=4200){
    const n=el('div','toast'+(error?' err':''),String(message));
    $('toasts').append(n);setTimeout(()=>n.remove(),ms);
  }
  async function api(path,{method='GET',body,signal}={}){
    const response=await fetch(path,{method,cache:'no-store',signal,...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    let result;
    try{result=await response.json()}catch{throw new Error('服务返回异常（HTTP '+response.status+'）')}
    if(!response.ok || result?.ok===false)throw new Error(clean(result?.error?.message||result?.error||result?.message)||('HTTP '+response.status));
    return result;
  }
  function safeImageUrl(value) {
    if(typeof value!=='string'||!value)return '';
    if(/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(value)&&value.length<2_000_000)return value;
    try{
      const u=new URL(value,location.origin);
      if(u.origin===location.origin && /^(?:\/content\/assets\/|\/api\/|\/media\/|\/assets\/|\/output\/|\/outputs\/)/.test(u.pathname))return u.href;
    }catch{}
    return '';
  }
  function thumb(container,url,fallback='✧',eager=false) {
    container.replaceChildren();
    const src=safeImageUrl(url);
    if(src) {
      const img=el('img');img.alt='';img.loading=eager?'eager':'lazy';img.decoding='async';if(eager)img.fetchPriority='high';img.src=src;
      img.addEventListener('error',()=>{container.replaceChildren(el('span','',fallback))},{once:true});
      container.append(img);
    } else container.append(el('span','',fallback));
  }
  function asCatalog(r) {
    const raw=r.catalog||r;
    return {
      version:raw.version||1,style:raw.style||catalogEmpty().style,
      characters:arr(raw.characters),samples:{vertical:arr(raw.samples?.vertical),horizontal:arr(raw.samples?.horizontal)},outfits:arr(raw.outfits)
    };
  }
  async function loadCatalog(){
    state.catalog=asCatalog(await api('/api/catalog'));renderMaterials();renderStyle();renderDefault();
  }
  function readLocalCards(){
    try {
      const data=JSON.parse(localStorage.getItem(LOCAL_KEY)||'{}');
      const mark = l=>arr(l).filter(c=>c&&typeof c.id==='string').map(c=>({...c,_localOnly:true}));
      return {characters:mark(data.characters),samples:{vertical:mark(data.samples?.vertical),horizontal:mark(data.samples?.horizontal)},outfits:mark(data.outfits)};
    }catch{return {characters:[],samples:{vertical:[],horizontal:[]},outfits:[]}}
  }
  async function loadCustomCards(){
    const local=readLocalCards();
    try{
      const data=await api('/api/cards');state.hiddenCards=arr(data.hiddenCards);
      const keep=(a,b)=>{const ids=new Set(a.map(c=>c.id));return b.filter(c=>!ids.has(c.id))};
      state.custom={characters:keep(arr(state.catalog.characters),local.characters),samples:{vertical:keep(arr(state.catalog.samples?.vertical),local.samples.vertical),horizontal:keep(arr(state.catalog.samples?.horizontal),local.samples.horizontal)},outfits:keep(arr(state.catalog.outfits),local.outfits)};
      state.localCardsOnly=false;
    }catch{state.custom=local;state.localCardsOnly=true;state.hiddenCards=[]}
    renderMaterials();
  }
  async function reloadCatalog(){await loadCatalog();await loadCustomCards()}
  async function saveCard(kind,orientation,card){
    if(!state.localCardsOnly){
      try{const response=await api('/api/cards',{method:'POST',body:{kind,orientation,card}});await reloadCatalog();return response.card||card}
      catch(e){throw new Error('保存失败：'+e.message)}
    }
    const data=readLocalCards(),record={...card,_localOnly:true,userAdded:true};
    const list=kind==='character'?data.characters:kind==='sample'?data.samples[orientation]:data.outfits;
    const i=list.findIndex(x=>x.id===record.id);if(i>=0)list[i]=record;else list.push(record);
    localStorage.setItem(LOCAL_KEY,JSON.stringify(data));
    await loadCustomCards();return record;
  }
  async function removeCard(kind,orientation,card){
    const title=cardName(card);
    const {body,footer}=openModal('确认移除卡片','只改变此分享版的本机卡片库。','narrow');
    body.append(el('div','info-box warn',card.builtIn?'隐藏官方卡片「'+title+'」？您可在恢复卡片中重新显示。':'删除本机自定义卡片「'+title+'」？'));
    footer.append(btn('取消',()=>openCards(kind,orientation)),btn('确认移除',async e=>{
      e.currentTarget.disabled=true;
      try{
        if(card._localOnly){const data=readLocalCards();const list=kind==='character'?data.characters:kind==='sample'?data.samples[orientation]:data.outfits;const i=list.findIndex(x=>x.id===card.id);if(i>=0)list.splice(i,1);localStorage.setItem(LOCAL_KEY,JSON.stringify(data))}
        else await api('/api/cards',{method:'DELETE',body:{kind,orientation,id:card.id}});
        if(kind==='character'&&state.characterId===card.id)state.characterId='';
        if(kind==='sample'&&state.sampleId===card.id)state.sampleId='';
        if(kind==='outfit'&&state.outfitId===card.id)state.outfitId='';
        await reloadCatalog();await compose({quiet:true});openCards(kind,orientation);toast('已移除卡片');
      }catch(err){e.currentTarget.disabled=false;toast(err.message,true)}
    },'btn dangerous'));
  }
  async function resetCard(kind,orientation,card){
    const {body,footer}=openModal('恢复官方卡片','只撤销此卡片的本机修改或隐藏状态。','narrow');
    body.append(el('div','info-box','恢复「'+cardName(card)+'」为当前官方版本？'));
    footer.append(btn('取消',()=>openCards(kind,orientation)),btn('恢复',async e=>{
      e.currentTarget.disabled=true;try{await api('/api/cards/reset',{method:'POST',body:{kind,orientation,id:card.id}});await reloadCatalog();compose({quiet:true});openCards(kind,orientation);toast('已恢复官方卡片')}
      catch(err){e.currentTarget.disabled=false;toast(err.message,true)}
    },'btn primary'));
  }

  function renderStyle(){
    const current=style();
    $('styleName').textContent=cardName(current)||'my1 柔光水彩厚涂';
    $('loraCount').textContent=String(arr(current.loras).filter(l=>l.enabled!==false).length);
    thumb($('styleAvatar'),cardThumb(current),'✧');renderRecipeLabels();
  }
  function renderDefault(){
    if(!state.preview&&!state.activeResult) {
      thumb($('defaultPreview'),cardThumb(style()),'✧');
      toggle('canvasImage',true);toggle('canvasEmpty',false);toggle('canvasActions',true);
      $('canvasCaption').textContent='尚未生成 · 在下方编辑提示词';
      $('canvasPager').textContent='';
    }
  }
  function renderMaterials(){
    const c=selectedCharacter(), s=selectedSample(), o=selectedOutfit();
    $('identityName').textContent=c?cardName(c):'自由角色（不指定）';
    $('identityDesc').textContent=c?cardDesc(c)||'已选角色身份':'手动描写人物外观或选择预置角色';
    thumb($('identityThumb'),cardThumb(c),'▦');
    toggle('freeCharacterWrap',Boolean(c));
    $('freeCharacter').value=state.freeCharacter;
    $('verticalCount').textContent=allSamples('vertical').length+' 套 →';
    $('horizontalCount').textContent=allSamples('horizontal').length+' 套 →';
    $('sampleCount').textContent=(allSamples('vertical').length+allSamples('horizontal').length)+' 套';
    $('outfitCount').textContent=allOutfits().length+' 套 →';
    toggle('selectedSample',!s);
    if(s){thumb($('sampleThumb'),cardThumb(s),'▧');$('sampleName').textContent=cardName(s);$('sampleDesc').textContent=cardDesc(s)}
    toggle('selectedOutfit',!o);
    if(o){thumb($('outfitThumb'),cardThumb(o),'✧');$('outfitName').textContent=cardName(o);$('outfitDesc').textContent=cardDesc(o)}
    $('dressToggle').checked=state.textDress;
    $('useSampleSeed').checked=state.useSampleSeed;
    $('useSampleSeed').disabled=!s;
    $('selectOutfit').disabled=!state.textDress;
    $('randomOutfit').disabled=!state.textDress||!allOutfits().length;
    $('saveOutfit').disabled=!state.textDress;
    $('promptHeading').childNodes[0].textContent=state.textDress&&o?'✧ 换装配词 ':'✧ 提示词 ';
    renderControlLabels();
  }
  function renderControlLabels(){
    const gcd=(a,b)=>b?gcd(b,a%b):a,g=gcd(state.width,state.height);
    let r=state.width/g+':'+state.height/g;
    if(state.width===state.height)r='1:1';
    $('ratioLabel').textContent=r+' · '+state.width+'×'+state.height;
    $('batchLabel').textContent=state.batch;
  }
  function setPrompt(text,dirty=false){
    state.prompt=clean(text);state.promptDirty=dirty;
    $('prompt').value=state.prompt;$('promptCount').textContent=state.prompt.length+' 字';
  }
  async function compose({quiet=false}={}){
    const revision=++state.composeRevision;
    const c=selectedCharacter(),s=selectedSample(),o=state.textDress?selectedOutfit():null;
    const free=c&&isLocalCard(c)?cardPrompt(c):c?'':state.freeCharacter;
    const sampleId=s&&!isLocalCard(s)?s.id:'';
    const outfitId=o&&!isLocalCard(o)?o.id:'';
    let manualPrompt=s?isLocalCard(s)?cardPrompt(s):'':state.manualBase;
    if(o&&isLocalCard(o))manualPrompt=[manualPrompt,cardPrompt(o)].filter(Boolean).join('\n');
    const sampleOrientation=s&&allSamples('vertical').some(x=>x.id===s.id)?'vertical':s?'horizontal':state.orientation;
    const payload={characterId:c&&!isLocalCard(c)?c.id:'',freeCharacter:free,sampleId,orientation:sampleOrientation,outfitId,textDress:state.textDress,manualPrompt};
    if(!sampleId&&!payload.characterId&&!free&&!outfitId&&!manualPrompt) {
      if(revision===state.composeRevision)setPrompt('');
      return;
    }
    try{
      const result=await api('/api/compose',{method:'POST',body:payload});
      if(revision!==state.composeRevision)return;
      setPrompt(clean(result.prompt||result.composedPrompt||''));
      if(state.useSampleSeed&&s){const rawSeed=result.seed ?? s.seed,candidate=Number(rawSeed);if(rawSeed!==null&&rawSeed!==undefined&&Number.isSafeInteger(candidate)&&candidate>=0){state.seed=candidate;state.randomSeed=false}}
      if(!quiet)toast('已按当前卡片重新配词');
    }catch(e){
      if(revision!==state.composeRevision)return;
      const pieces=[s?cardPrompt(s):state.manualBase,c?cardPrompt(c):state.freeCharacter,o?cardPrompt(o):''].filter(Boolean);
      setPrompt(pieces.join('\n'));
      if(!quiet)toast('配词服务暂不可用，已使用卡片原始提示词。'+e.message,true);
    }
    renderMaterials();
  }
  function setCharacter(card) {
    if(!state.sampleId&&!state.characterId&&!state.outfitId&&state.promptDirty) state.manualBase=state.prompt;
    state.characterId=card?.id||'';if(card)state.freeCharacter='';
    renderMaterials();compose({quiet:true});
  }
  function setSample(card,orientation){
    if(!state.sampleId&&!state.characterId&&!state.outfitId&&state.promptDirty)state.manualBase=state.prompt;
    state.sampleId=card?.id||'';state.orientation=orientation||state.orientation;
    if(card){
      if(state.orientation==='vertical'){state.width=1080;state.height=1920}
      else {state.width=1920;state.height=1080}
      if(state.useSampleSeed){const n=Number(card.seed);if(card.seed!==null&&card.seed!==undefined&&Number.isSafeInteger(n)&&n>=0){state.seed=n;state.randomSeed=false}}
      state.activeResult=null;showPreview(cardThumb(card),cardName(card),'样片参考');
    }else resetPreview();
    renderMaterials();compose({quiet:true});
  }
  function setOutfit(card){
    if(!state.sampleId&&!state.characterId&&!state.outfitId&&state.promptDirty)state.manualBase=state.prompt;
    state.outfitId=card?.id||'';if(card)state.textDress=true;
    renderMaterials();compose({quiet:true});
  }

  function showPreview(url,caption,badge='样片参考'){
    const src=safeImageUrl(url);if(!src)return;
    state.preview={url:src,caption,badge};state.comparing=false;toggle('compareView',true);toggle('mainImage',false);
    $('mainImage').src=src;
    $('mainImage').alt=caption||'图片预览';
    $('previewBadge').textContent=badge;
    $('canvasCaption').textContent=caption||badge;
    toggle('canvasEmpty',true);toggle('canvasImage',false);toggle('canvasActions',!state.activeResult);
  }
  function resetPreview(){
    state.preview=null;state.activeResult=null;state.activeImage=0;state.comparing=false;toggle('compareView',true);toggle('mainImage',false);
    toggle('canvasProgress',true);toggle('canvasImage',true);toggle('canvasActions',true);
    renderDefault();
  }
  function renderHistory(){
    const list=$('historyList');list.replaceChildren();
    $('historyCount').textContent=state.history.length;
    const filtered=state.history.filter(item=>state.historyFilter==='favorites'?item.favorite:state.historyFilter==='failed'?item.status==='error'||item.status==='failed':true);
    if(!filtered.length){
      const empty=el('div','history-empty');
      empty.append(el('strong','','◷'),el('span','',state.historyFilter==='favorites'?'暂无收藏':state.historyFilter==='failed'?'没有失败记录':'还没有生成历史'),el('small','',state.historyFilter==='all'?'生成结果将显示在这里。':''));
      list.append(empty);return;
    }
    for(const item of filtered) {
      const tile=el('div','history-card'+(state.activeResult?.id===item.id?' selected':''));
      tile.tabIndex=0;tile.setAttribute('role','button');tile.setAttribute('aria-label','打开生成记录');
      tile.addEventListener('click',()=>showResult(item));tile.addEventListener('keydown',e=>{if(e.target===tile&&(e.key==='Enter'||e.key===' ')){e.preventDefault();showResult(item)}});
      const image=el('div','history-thumb');
      thumb(image,arr(item.images)[0]?.url,item.status==='error'?'×':item.status==='queued'?'◷':'▧');
      const fav=btn(item.favorite?'★':'☆',e=>{e.stopPropagation();setFavorite(item)},'fav');
      fav.setAttribute('aria-label',item.favorite?'取消收藏':'收藏');
      const actions=el('div','history-actions');
      const reuse=btn('复用',e=>{e.stopPropagation();reuseHistory(item)},'mini-action');
      const remove=btn('删原图',e=>{e.stopPropagation();deleteHistory(item)},'mini-action danger');
      actions.append(reuse,remove);tile.append(image,fav,actions);
      const meta=el('div','history-meta');
      const failed=item.status==='error'||item.status==='failed', running=item.status==='queued'||item.status==='running';
      if(failed||running)meta.append(el('span','film-state',failed?'生成失败':'生成中'));
      if(Number.isFinite(item.elapsedMs)&&item.elapsedMs>=0)meta.append(el('span','timing-chip',fmtTime(item.elapsedMs)));
      if(meta.childNodes.length)image.append(meta);
      list.append(tile);
    }
  }
  async function loadHistory(){
    try{const r=await api('/api/history');state.history=arr(r.items||r.history||r).slice().sort((a,b)=>new Date(b.createdAt||0)-new Date(a.createdAt||0));renderHistory()}
    catch(e){renderHistory()}
  }
  function showResult(item,imageIndex=0){
    state.activeResult=item;state.activeImage=imageIndex;state.preview=null;
    const images=arr(item.images);
    if(images.length){
      const m=images[clamp(imageIndex,0,images.length-1)];
      showPreview(m.url,m.filename||'Krea2 · 生成结果','本机生成');
      $('canvasPager').textContent=(imageIndex+1)+' / '+images.length;
      if(images.length>1){$('canvasPager').style.cursor='pointer';$('canvasPager').title='点击查看下一张'}
      else {$('canvasPager').style.cursor='default';$('canvasPager').title=''}
      toggle('canvasActions',false);
    }else{
      toggle('canvasImage',true);toggle('canvasActions',true);toggle('canvasEmpty',false);
      $('canvasCaption').textContent=item.error||'该任务尚无可用图片';
    }
    renderHistory();
  }
  async function setFavorite(item){
    try{await api('/api/history',{method:'POST',body:{id:item.id,favorite:!item.favorite}});item.favorite=!item.favorite;await loadHistory();
      if(state.activeResult?.id===item.id){state.activeResult=state.history.find(v=>v.id===item.id)||item;renderHistory()}
    }catch(e){toast('无法更新收藏：'+e.message,true)}
  }
  async function statusCheck({showError=false}={}){
    try{
      state.status=await api('/api/status');
      const connected=Boolean(state.status.connected);
      $('connectionDot').className='dot '+(connected?arr(state.status.missingModels).length?'warn':'good':'error');
      let port='';try{port=new URL(state.status.comfyUrl||'http://127.0.0.1:8189').port}catch{}
      $('connectionText').textContent=connected?'已连接'+(port?' · '+port:''):'ComfyUI 未连接';
      renderMetrics();if(showError)openSettings();
      return connected;
    }catch(e){
      state.status={connected:false,missingModels:[]};renderMetrics();$('connectionDot').className='dot error';$('connectionText').textContent='工作台服务离线';
      if(showError)toast(e.message,true);return false;
    }
  }
  function randomSeed(){
    const n=new Uint32Array(2);crypto.getRandomValues(n);
    return (n[0]%2097152)*4294967296+n[1];
  }
  async function generate(){
    if(state.generation)return;
    const prompt=clean($('prompt').value).trim();
    if(!prompt){toast('请输入提示词，或先选择角色和样片。',true);$('prompt').focus();return}
    if(!state.status?.connected){toast('ComfyUI 尚未连接，请在连接设置中检查。',true);openSettings();return}
    if(arr(state.status?.missingModels).length || (state.status?.portableRequired&&state.status?.gpuProfile!=='nvidia'&&!state.status?.portableMode)){
      toast('缺少所需模型或节点，请先完成连接设置。',true);openSettings();return;
    }
    startGeneration();
    state.activeResult=null;
    const seed=state.randomSeed||state.seed==null?randomSeed():state.seed;
    state.seed=seed;
    $('progressTitle').textContent='正在提交生成';$('progressDesc').textContent='Krea2 Turbo · '+state.width+' × '+state.height;
    toggle('canvasProgress',false);
    try{
      const c=selectedCharacter(),s=selectedSample(),o=state.textDress?selectedOutfit():null;
      const body={prompt,seed,width:state.width,height:state.height,batch:state.batch,sampleId:s&&!isLocalCard(s)?s.id:'',characterId:c&&!isLocalCard(c)?c.id:'',outfitId:o&&!isLocalCard(o)?o.id:'',...(state.recipe?{recipe:{...state.recipe,width:state.width,height:state.height,seed,batch:state.batch}}:{})};
      const r=await api('/api/generate',{method:'POST',body});
      state.currentJobs=arr(r.jobs).map(j=>({...j,id:j.id,status:j.status||'queued',prompt,seed,width:state.width,height:state.height,recipe:j.recipe||state.recipe}));
      if(!state.currentJobs.length)throw new Error('没有创建生成任务');
      $('progressTitle').textContent='等待 ComfyUI 生成';$('progressDesc').textContent='已提交 '+state.currentJobs.length+' 个任务';
      await pollJobs();
    }catch(e){toast('生成失败：'+e.message,true,6500);toggle('canvasProgress',true);endGeneration();await loadHistory()}
  }
  async function pollJobs(){
    let cycles=0, errors=0;
    while(state.currentJobs.some(j=>!['complete','completed','success','error','failed','cancelled'].includes(j.status))){
      if(++cycles>1800){throw new Error('轮询已超时，可稍后刷新历史查看任务结果。')}
      await new Promise(resolve=>setTimeout(resolve,1300));
      let done=0;
      for(const j of state.currentJobs){
        if(['complete','completed','success','error','failed','cancelled'].includes(j.status)){done++;continue}
        try{
          const r=await api('/api/jobs/'+encodeURIComponent(j.id));Object.assign(j,r.job||r);
          if(['complete','completed','success','error','failed','cancelled'].includes(j.status))done++;
          errors=0;
        }catch(e){if(++errors>=10)throw new Error('无法查询任务状态：'+e.message)}
      }
      $('progressDesc').textContent='已完成 '+done+' / '+state.currentJobs.length+' · 等待本地模型输出';renderJobMetrics();
    }
    const success=state.currentJobs.find(j=>['complete','completed','success'].includes(j.status)&&arr(j.images).length);
    const failures=state.currentJobs.filter(j=>['error','failed','cancelled'].includes(j.status));
    endGeneration();toggle('canvasProgress',true);
    await loadHistory();
    if(success)showResult(state.history.find(h=>h.id===success.id)||{...success,images:arr(success.images),createdAt:new Date().toISOString()});
    if(failures.length)toast(failures.length+' 个任务未完成：'+clean(failures[0].error||'请查看历史'),true,6500);
    else toast('生成完成');
  }

  let previousFocus=null;
  function openModal(title,subtitle='',size=''){
    previousFocus=document.activeElement;state.modal=title;
    $('modalTitle').textContent=title;$('modalSubtitle').textContent=subtitle;
    $('modal').className='modal'+(size?' '+size:'');
    $('modalBody').replaceChildren();$('modalFooter').replaceChildren();
    toggle('modalBackdrop',false);$('closeModal').focus();
    return {body:$('modalBody'),footer:$('modalFooter')};
  }
  function closeModal(){
    if(state.modal==='个性背景与主题')applyAppearance(state.appearance||{});
    toggle('modalBackdrop',true);state.modal=null;
    if(previousFocus&&document.contains(previousFocus))previousFocus.focus();
  }
  function modalFooter(cancelText='关闭',confirmText='',handler=null){
    const footer=$('modalFooter');
    footer.replaceChildren();
    footer.append(btn(cancelText,closeModal,'btn'));
    if(confirmText)footer.append(btn(confirmText,handler,'btn primary'));
    return footer;
  }
  function makeGalleryCard(card,active,select,kind,orientation){
    const outer=el('article','gallery-card'+(active?' active':''));
    const b=el('div','gallery-select');b.setAttribute('role','button');b.tabIndex=0;b.addEventListener('click',()=>select(card));b.addEventListener('keydown',e=>{if(e.target===b&&(e.key==='Enter'||e.key===' ')){e.preventDefault();select(card)}});
    const image=el('div','gallery-thumb');thumb(image,cardThumb(card),'✧',kind==='character');
    const info=el('div','gallery-info');info.append(el('strong','',cardName(card)||'未命名'));
    if(cardDesc(card))info.append(el('small','',cardDesc(card)));
    const label=card.edited?'已改':card.userAdded||card._localOnly?'自定义':'内置';
    if(label!=='内置')image.append(el('span','card-type '+(card.edited?'edited':'personal'),label));
    b.append(image,info);outer.append(b);
    const actions=el('div','gallery-actions');
    actions.append(btn('编辑',()=>openCardEditor(kind,orientation,{...card,_editing:true}),'mini-action'),
      btn('删除',()=>removeCard(kind,orientation,card),'mini-action danger'));
    if(card.edited)actions.append(btn('还原',()=>resetCard(kind,orientation,card),'mini-action'));
    actions.addEventListener('click',e=>e.stopPropagation());image.append(actions);
    return outer;
  }
  function openCards(kind,orientation='vertical'){
    const records=kind==='character'?allCharacters():kind==='sample'?allSamples(orientation):allOutfits();
    const title=kind==='character'?'二次元角色与检索':kind==='sample'?(orientation==='vertical'?'竖屏样片':'横屏样片'):'服装卡片';
    const desc=kind==='character'?'选择角色、编辑卡片，或设为自由角色。':kind==='sample'?'先选样片，再换主角；固定构图、背景、动作与服装。':'选择服装，保留当前构图与人物身份。';
    const {body,footer}=openModal(title+' · '+records.length+' 套',desc);
    const bar=el('div','modal-toolbar'), search=el('input');search.type='text';search.placeholder='搜索卡片名称或说明';
    bar.append(search);
    const filter=el('select');for(const [value,text] of [['all','全部'],['local','自定义 / 已改'],['builtin','内置']]){const opt=el('option','',text);opt.value=value;filter.append(opt)}bar.append(filter);
    if(kind==='character')bar.append(btn('自由角色',()=>{setCharacter(null);closeModal()}),btn('+ 添加角色',()=>openCardEditor('character')));
    else if(kind==='sample')bar.append(btn('+ 自由添加背景卡片',()=>openCardEditor('sample',orientation)));
    else bar.append(btn('+ 存衣',()=>openCardEditor('outfit')));
    const hidden=state.hiddenCards.filter(x=>x.kind===kind&&(kind!=='sample'||x.orientation===orientation));
    if(hidden.length)bar.append(btn('恢复已隐藏 ('+hidden.length+')',()=>{
      const {body:hbody,footer:hfooter}=openModal('恢复已隐藏的官方卡片','恢复当前官方版本，不会触碰其他自定义卡片。','narrow');
      for(const item of hidden){const row=el('div','lora-row');row.append(el('span','',item.name||item.id),btn('恢复',()=>resetCard(kind,orientation,item)));hbody.append(row)}
      hfooter.append(btn('返回卡片库',()=>openCards(kind,orientation)));
    }));
    body.append(bar);
    if(kind==='sample'){
      const notice=el('div','modal-notice','拖入您喜欢的效果图（支持夜幕导入或文件夹拖入），可保存为自定义样片。');
      notice.addEventListener('dragover',e=>e.preventDefault());
      notice.addEventListener('drop',async e=>{e.preventDefault();if(e.dataTransfer.files.length)await importFile(e.dataTransfer.files[0],orientation);else await importNightfallDrop(e.dataTransfer,orientation)});
      body.append(notice);
    }
    const grid=el('div','card-grid '+(kind==='character'?'characters':kind==='sample'?orientation:'outfits'));body.append(grid);
    function fill(){
      grid.replaceChildren();const q=search.value.trim().toLowerCase(),f=filter.value;
      const match=records.filter(c=>(f==='all'||(f==='local'?c.edited||c.userAdded||c._localOnly:!c.edited&&!c.userAdded&&!c._localOnly))&&(!q||[cardName(c),cardDesc(c),c.id].some(v=>clean(v).toLowerCase().includes(q))));
      for(const c of match){
        const active=kind==='character'?state.characterId===c.id:kind==='sample'?state.sampleId===c.id:state.outfitId===c.id;
        grid.append(makeGalleryCard(c,active,card=>{
          if(kind==='character')setCharacter(card);else if(kind==='sample')setSample(card,orientation);else setOutfit(card);closeModal();
        },kind,orientation));
      }
      if(!match.length)grid.append(el('p','hint','没有匹配的卡片。'));
    }
    search.addEventListener('input',fill);filter.addEventListener('change',fill);fill();
    footer.append(el('span','hint','内置卡片可独立编辑或隐藏 · 自定义内容保留在本机'),btn('关闭',closeModal));
  }
  function openStyle(){
    const current=style(),{body,footer}=openModal('Krea2 画风参考','官方 my1 作为初始配方，您可编辑或另存自己的画风。','medium');
    const detail=el('div','style-detail');
    const cover=el('div','style-cover');thumb(cover,cardThumb(current),'✧');
    const info=el('div','');
    info.append(el('h3','detail-heading',cardName(current)||'my1 柔光水彩厚涂'),el('p','detail-copy',cardDesc(current)||'柔光、水彩质感、厚涂光影。'));
    if(current.seed!==undefined&&current.seed!==null)info.append(el('p','hint','参考样片种子 '+current.seed));
    const list=el('div','lora-list');
    for(const l of arr(current.loras)){
      const row=el('div','lora-row');row.append(el('span','',clean(l.name||l.filename||l.file)),el('b','',String(l.strength ?? l.weight ?? '—')));list.append(row);
    }
    info.append(list,el('div','info-box','当前配方保存在本机。您可更换兼容底模、LoRA、采样参数并另存为个人画风。模型安装状态可在连接设置查看。'));
    detail.append(cover,info);body.append(detail);footer.append(btn('关闭',closeModal),btn('我的画风',openRecipeLibrary),btn('编辑当前配方',()=>openRecipe('style'),'btn primary'));
  }
  function field(label,input,hint=''){
    const wrapper=el('div','form-field'),l=el('label','',label);
    const id='f-'+Math.random().toString(36).slice(2);input.id=id;l.htmlFor=id;
    wrapper.append(l,input);if(hint)wrapper.append(el('p','hint',hint));return wrapper;
  }
  function openRatio(){
    const {body}=openModal('画幅与分辨率','支持横屏、竖屏、自定义尺寸；宽高使用 8 的倍数。','narrow');
    const form=el('div','form-stack'),grid=el('div','form-grid');
    const w=el('input');w.type='number';w.min='64';w.max='4096';w.step='8';w.value=state.width;
    const h=el('input');h.type='number';h.min='64';h.max='4096';h.step='8';h.value=state.height;
    const presets=[['9:16 竖屏',1080,1920],['16:9 横屏',1920,1080],['1:1 方图',1024,1024],['4:3 横幅',1920,1440],['3:4 竖幅',1440,1920],['3:2 横幅',1536,1024]];
    for(const [name,x,y] of presets){
      const b=btn('',()=>{w.value=x;h.value=y;for(const x0 of grid.children)x0.classList.remove('active');b.classList.add('active')},'aspect-choice'+(x===state.width&&y===state.height?' active':''));
      const icon=el('span','aspect-icon');icon.style.width=Math.round(x/Math.max(x,y)*30)+'px';icon.style.height=Math.round(y/Math.max(x,y)*30)+'px';
      const label=el('span');label.append(el('strong','',name),el('small','',x+'×'+y));
      b.append(icon,label);grid.append(b);
    }
    const two=el('div','form-two');two.append(field('宽度',w),field('高度',h));
    form.append(grid,two);body.append(form);
    modalFooter('取消','应用',()=>{const x=Number(w.value),y=Number(h.value);if(!Number.isInteger(x)||!Number.isInteger(y)||x<64||y<64||x>4096||y>4096||x*y>8388608||x%8||y%8){toast('请使用 64–4096 范围内的 8 的倍数。',true);return}
      state.width=x;state.height=y;state.orientation=y>x?'vertical':'horizontal';renderControlLabels();closeModal();if(state.recipe)saveRecipe({...state.recipe,width:x,height:y},{includeDimensions:false}).catch(e=>toast(e.message,true))});
  }
  function openSeed(){
    const {body}=openModal('种子 / 批量','同样的设置和种子有助于保持构图；可选择每次随机种子。','narrow');
    const form=el('div','form-stack');
    const seed=el('input');seed.type='number';seed.min='0';seed.max=String(Number.MAX_SAFE_INTEGER);seed.value=state.seed??style().seed??0;
    const batch=el('select');for(let n=1;n<=4;n++){const o=el('option','',n+' 张');o.value=n;batch.append(o)}batch.value=String(state.batch);
    const random=el('input');random.type='checkbox';random.checked=state.randomSeed;
    const line=el('label','checkline');line.append(random,el('span','','每次生成随机种子'));
    seed.disabled=random.checked;random.addEventListener('change',()=>seed.disabled=random.checked);
    form.append(line,field('固定种子',seed),field('批量张数',batch),el('p','hint','批量生成由本机 ComfyUI 排队执行。'));body.append(form);
    modalFooter('取消','应用',()=>{const v=Number(seed.value);if(!random.checked&&(!Number.isSafeInteger(v)||v<0)){toast('请输入有效的非负整数种子。',true);return}
      state.randomSeed=random.checked;state.seed=random.checked?null:v;state.batch=Number(batch.value);if(state.randomSeed){state.useSampleSeed=false;$('useSampleSeed').checked=false}renderControlLabels();closeModal();if(state.recipe)saveRecipe({...state.recipe,seed:state.randomSeed?-1:state.seed,batch:state.batch},{includeDimensions:false}).catch(e=>toast(e.message,true))});
  }
  async function openSettings(){
    const {body,footer}=openModal('ComfyUI 连接设置','使用您自己的本机 ComfyUI，可检测常用端口或指定启动程序。','narrow');
    const form=el('div','form-stack');body.append(form);
    const endpoint=el('input');endpoint.type='url';endpoint.value=state.status?.comfyUrl||'http://127.0.0.1:8189';
    const portable=el('select');for(const [value,text] of [['amd','AMD / ROCm（原始加速工作流）'],['nvidia','NVIDIA / 通用工作流']]){const opt=el('option','',text);opt.value=value;portable.append(opt)}portable.value=state.status?.gpuProfile||(state.status?.portableMode?'nvidia':'amd');
    const portableLabel=field('显卡工作流',portable,state.status?.recommendedGpuProfile?'检测建议：'+state.status.recommendedGpuProfile.toUpperCase()+'；仅手动切换。':'请选择与您的显卡匹配的工作流。');
    const outputRoot=el('input');outputRoot.type='text';outputRoot.placeholder='ComfyUI 本机 output 目录（绝对路径）';
    const startPath=el('input');startPath.type='text';startPath.placeholder='本机 ComfyUI 启动 .bat / .cmd / .exe（可选）';
    const autoStart=el('input');autoStart.type='checkbox';const autoLabel=el('label','checkline');autoLabel.append(autoStart,el('span','','工作台启动时，未连接则启动已配置的本机程序'));
    const info=el('div','info-box',state.status?.connected?'ComfyUI 已连接。':'ComfyUI 未连接，请启动服务后重试。');
    if(arr(state.status?.missingModels).length){info.classList.add('warn');info.textContent='缺少模型或依赖：\n'+state.status.missingModels.map(x=>typeof x==='string'?x:clean(x.name||x.message)).join('\n')}
    if(state.status?.portableRequired&&state.status?.gpuProfile!=='nvidia'&&!state.status?.portableMode){info.classList.add('warn');info.textContent+='\n当前缺少 AMD 专用加速节点，请按实际显卡选择对应工作流。'}
    if(arr(state.status?.warnings).length)info.textContent+='\n'+state.status.warnings.map(String).join('\n');
    const validated=()=>{const u=new URL(endpoint.value.trim());if(!['localhost','127.0.0.1'].includes(u.hostname)||!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||!['','/'].includes(u.pathname))throw new Error('仅允许本机 localhost / 127.0.0.1 服务地址');return u.origin};
    const saveSettings=async()=>{await api('/api/settings',{method:'POST',body:{comfyUrl:validated(),gpuProfile:portable.value,outputRoot:outputRoot.value.trim(),startPath:startPath.value.trim(),autoStartComfy:autoStart.checked}})};
    const row=el('div','row');
    row.append(btn('自动检测端口',async e=>{
      e.currentTarget.disabled=true;try{const r=await api('/api/comfy/detect',{method:'POST',body:{}}),found=arr(r.choices).filter(x=>x.connected);const selected=found.find(x=>x.comfyUrl===endpoint.value)||found[0];if(selected){endpoint.value=selected.comfyUrl;toast('发现本机 ComfyUI：'+selected.comfyUrl)}else toast('未检测到运行中的常用端口',true)}
      catch(err){toast(err.message,true)}finally{e.currentTarget.disabled=false}
    },'btn flex1'),btn('打开 ComfyUI',()=>{try{window.open(validated(),'_blank','noopener')}catch(e){toast(e.message,true)}},'btn flex1'));
    form.append(field('本机 ComfyUI 地址',endpoint,'仅接受 localhost 或 127.0.0.1 的本机地址。'),row,portableLabel,field('ComfyUI 输出目录',outputRoot,'用于打开目录、字幕保存与安全删除原图。填写自己的绝对路径。'),field('本机启动程序',startPath,'仅允许您明示配置的本地 .bat、.cmd 或 .exe。不会自动下载或启动外部程序。'),autoLabel,btn('保存并启动 ComfyUI',async e=>{
      if(!startPath.value.trim()){toast('请先配置自己的本机启动程序',true);return}
      if(!window.confirm('确认保存并启动此本机程序？\n'+startPath.value))return;
      e.currentTarget.disabled=true;try{await saveSettings();const result=await api('/api/comfy/start',{method:'POST',body:{confirm:true}});toast(result.alreadyRunning?'ComfyUI 已运行':'已请求启动 ComfyUI，请等待连接');await statusCheck();await loadRecipe().catch(()=>{})}
      catch(err){toast(err.message,true)}finally{e.currentTarget.disabled=false}
    }),info);
    const manifest=el('a','btn','查看模型依赖清单');manifest.href='/content/model-manifest.json';manifest.target='_blank';manifest.rel='noopener';form.append(manifest);
    try{const r=await api('/api/settings');if(state.modal==='ComfyUI 连接设置'){endpoint.value=r.comfyUrl||endpoint.value;portable.value=r.gpuProfile||(r.portableMode?'nvidia':'amd');outputRoot.value=r.outputRoot||'';startPath.value=r.startPath||'';autoStart.checked=Boolean(r.autoStartComfy)}}catch{}
    footer.append(btn('关闭',closeModal),btn('保存并测试',async()=>{
      try{await saveSettings();await statusCheck();await loadRecipe().catch(()=>{});closeModal();toast(state.status.connected?'已保存设置，ComfyUI 连接成功。':'已保存设置，ComfyUI 仍未连接。',!state.status.connected)}
      catch(e){toast(e.message,true)}
    },'btn primary'));
  }
  async function startupComfy(){
    try{
      const settings=await api('/api/settings');if(state.status?.connected)return;
      if(/^http:\/\/(?:localhost|127\.0\.0\.1):818[89]$/.test(clean(settings.comfyUrl))){
        const found=await api('/api/comfy/detect',{method:'POST',body:{}}),target=arr(found.choices).find(x=>x.connected);
        if(target?.comfyUrl){
          await api('/api/settings',{method:'POST',body:{comfyUrl:target.comfyUrl,gpuProfile:settings.gpuProfile||(settings.portableMode?'nvidia':'amd'),outputRoot:settings.outputRoot||'',startPath:settings.startPath||'',autoStartComfy:Boolean(settings.autoStartComfy)}});
          await statusCheck();await loadRecipe().catch(()=>{});return;
        }
      }
      if(settings.autoStartComfy&&settings.startPath&&!state.status?.connected){await api('/api/comfy/start',{method:'POST',body:{confirm:true}});toast('已按您保存的设置启动本机 ComfyUI')}
    }catch{}
  }
  async function imageData(file,maxDim=640,quality=.78) {
    if(!file||!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('仅支持 PNG、JPEG、WebP 图片');
    if(file.size>30*1024*1024)throw new Error('图片过大，请选择 30MB 以内的图片');
    const url=URL.createObjectURL(file);
    try{
      const img=new Image();img.src=url;await img.decode();
      const scale=Math.min(1,maxDim/Math.max(img.width,img.height));
      const canvas=el('canvas');canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);
      const ctx=canvas.getContext('2d');ctx.fillStyle='#151723';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
      let result=canvas.toDataURL('image/jpeg',quality);if(result.length>1300000)result=canvas.toDataURL('image/jpeg',.60);if(result.length>1300000)throw new Error('压缩后的图片仍然过大，请选择较小的图像');return result;
    }finally{URL.revokeObjectURL(url)}
  }
  async function readPNGPrompt(file) {
    if(file.type!=='image/png'||file.size>30*1024*1024)return '';
    try{
      const buffer=await file.arrayBuffer(),bytes=new Uint8Array(buffer),view=new DataView(buffer);
      if(bytes[0]!==137||bytes[1]!==80||bytes[2]!==78||bytes[3]!==71)return '';
      const decoder=new TextDecoder(), tags={};
      for(let pos=8;pos+12<=bytes.length;){
        const len=view.getUint32(pos),type=String.fromCharCode(...bytes.subarray(pos+4,pos+8)),start=pos+8,end=start+len;
        if(end+4>bytes.length||len>20*1024*1024)break;
        if(type==='tEXt'&&len<2*1024*1024){
          const chunk=bytes.subarray(start,end),idx=chunk.indexOf(0);
          if(idx>0)tags[decoder.decode(chunk.subarray(0,idx))]=decoder.decode(chunk.subarray(idx+1));
        }
        pos=end+4;if(type==='IEND')break;
      }
      const raw=tags.prompt||tags.parameters;if(!raw)return '';
      try{
        const graph=JSON.parse(raw);
        const visited=new Set();
        function findText(ref) {
          if(!Array.isArray(ref))return '';
          const id=String(ref[0]);if(visited.has(id))return '';visited.add(id);
          const node=graph[id],inputs=node?.inputs;
          if(!inputs)return '';
          if(typeof inputs.text==='string'&&inputs.text.trim())return inputs.text.trim().slice(0,50000);
          for(const k of ['positive','conditioning','conditioning_1','conditioning_2','text']){const t=findText(inputs[k]);if(t)return t}
          return '';
        }
        const candidates=Object.values(graph).filter(n=>n?.inputs?.positive);
        for(const n of candidates){const t=findText(n.inputs.positive);if(t)return t}
        return '';
      }catch{return raw.slice(0,50000)}
    }catch{return ''}
  }
  async function importFile(file,orientation=state.orientation){
    try{
      const [thumbnail,prompt]=await Promise.all([imageData(file),readPNGPrompt(file)]);
      openCardEditor('sample',orientation,{name:file.name?.replace(/\.[^.]+$/,'')||'自定义样片',thumbnail,prompt:stripKnownIdentity(prompt).slice(0,24000)});
    }catch(e){toast(e.message,true)}
  }
  function openCardEditor(kind,orientation=state.orientation,preset={}){
    const label=kind==='sample'?'样片卡':kind==='outfit'?'服装卡':'角色卡';
    const editing=Boolean(preset._editing);const {body,footer}=openModal((editing?'编辑':'添加')+label,'个人改动保存在本机，官方更新不会覆盖。','narrow');
    const form=el('div','form-stack');
    const name=el('input');name.type='text';name.value=clean(preset.name);name.maxLength=80;name.placeholder='卡片名称';
    const desc=el('input');desc.type='text';desc.value=clean(preset.description);desc.maxLength=240;desc.placeholder='简短说明（可选）';
    const prompt=el('textarea');prompt.rows=5;prompt.maxLength=24000;
    prompt.value=clean(preset.prompt||(kind==='sample'?state.prompt:kind==='character'?state.freeCharacter:''));
    prompt.placeholder=kind==='character'?'人物外观及身份描述':kind==='sample'?'构图、背景、动作、服装等提示词': '服装款式与配饰的提示词';
    const upl=el('div','thumb-upload'),mini=el('div','mini-image'),pick=el('input');pick.type='file';pick.accept='image/png,image/jpeg,image/webp';pick.hidden=true;
    let thumbnail=safeImageUrl(preset.thumbnail)||((kind==='sample'&&state.preview?.url)?state.preview.url:'');
    thumb(mini,thumbnail,'✧');upl.append(mini,btn('选择封面',()=>pick.click()),pick);
    pick.addEventListener('change',async()=>{if(!pick.files.length)return;try{thumbnail=await imageData(pick.files[0]);thumb(mini,thumbnail,'✧');
      if(!prompt.value.trim()&&kind==='sample')prompt.value=await readPNGPrompt(pick.files[0]);
    }catch(e){toast(e.message,true)}});
    form.append(field('卡片名称',name),field('说明',desc),field('提示词',prompt,kind==='sample'?'请检查场景提示词，建议删除原人物的身份描述，使之后换角色时保持场景。':kind==='outfit'?'仅填写服装、材质、颜色及配饰。':'填写自己希望固定的人物外观。'),upl);
    let seed=null;
    if(kind==='sample'){
      seed=el('input');seed.type='number';seed.min='0';seed.max=String(Number.MAX_SAFE_INTEGER);seed.value=preset.seed??state.seed??'';seed.placeholder='可留空';
      form.append(field('样片种子',seed));
      const orient=el('select');for(const [v,t] of [['vertical','竖屏'],['horizontal','横屏']]){const o=el('option','',t);o.value=v;orient.append(o)}orient.value=orientation;orient.disabled=editing;orient.addEventListener('change',()=>orientation=orient.value);form.append(field('样片方向',orient));
    }
    body.append(form);
    footer.append(btn('取消',()=>editing?openCards(kind,orientation):closeModal()),btn('保存'+label,async e=>{
      e.currentTarget.disabled=true;
      try{
        const title=name.value.trim(),text=prompt.value.trim();if(!title||!text)throw new Error('请填写名称与提示词');
        if(thumbnail&&!thumbnail.startsWith('data:')&&editing&&thumbnail===safeImageUrl(preset.thumbnail)){thumbnail=preset.thumbnail}
        else if(thumbnail&&!thumbnail.startsWith('data:')){
          const r=await fetch(thumbnail);if(!r.ok)throw new Error('无法读取封面图片');
          thumbnail=await imageData(await r.blob());
        }
        const card={id:editing?preset.id:'local-'+crypto.randomUUID(),name:title,description:desc.value.trim(),prompt:text,thumbnail:thumbnail||'',...(editing&&preset.stylePrefix?{stylePrefix:preset.stylePrefix}:{}),...(editing&&preset.personAtEnd!==undefined?{personAtEnd:preset.personAtEnd}:{}),...(editing&&Number.isInteger(preset.outfitLineIndex)?{outfitLineIndex:preset.outfitLineIndex}:{})};
        if(kind==='sample'&&seed.value!==''){const n=Number(seed.value);if(!Number.isSafeInteger(n)||n<0)throw new Error('样片种子须为有效的非负整数');card.seed=n}
        const saved=await saveCard(kind,orientation,card);
        closeModal();renderMaterials();toast('已保存'+label);
        if(editing){if(kind==='character'&&state.characterId===saved.id||kind==='sample'&&state.sampleId===saved.id||kind==='outfit'&&state.outfitId===saved.id)compose({quiet:true});openCards(kind,orientation)}
        else if(kind==='character')setCharacter(saved);
        else if(kind==='sample')setSample(saved,orientation);
        else setOutfit(saved);
      }catch(err){e.currentTarget.disabled=false;toast(err.message,true)}
    },'btn primary'));
  }

  function stripKnownIdentity(prompt){
    let out=clean(prompt).replace(/\r\n/g,'\n');
    const exact=allCharacters().flatMap(c=>[c.prompt,c.identity_zh,c.identity_en]).filter(v=>typeof v==='string'&&v.trim().length>=12).map(v=>v.replace(/\r\n/g,'\n').trim()).sort((a,b)=>b.length-a.length);
    for(const identity of new Set(exact))out=out.split(identity).join('');
    return out.split(/\r?\n/).map(s=>s.trim()).filter(Boolean).join('\n');
  }
  async function openHandoffItem(item,orientation=state.orientation){
    state.handoffSeen.add(item.id);
    const imageUrl=safeImageUrl(item.url);
    if(!imageUrl)return;
    let thumbnail=imageUrl,prompt=clean(item.prompt);
    try {
      const response=await fetch(imageUrl);if(response.ok){
        const blob=await response.blob();thumbnail=await imageData(blob);
        if(!prompt)prompt=await readPNGPrompt(blob);
        try{const bmp=await createImageBitmap(blob);orientation=bmp.height>bmp.width?'vertical':'horizontal';bmp.close()}catch{}
      }
    }catch{}
    const kind=item.mode==='outfit'?'outfit':'sample';
    toast('已收到夜幕发送的图片，请确认保存卡片。',false,6500);
    openCardEditor(kind,orientation,{name:clean(item.filename).replace(/\.[^.]+$/,'')||'夜幕导入',thumbnail,prompt:(kind==='sample'?stripKnownIdentity(prompt):prompt).slice(0,24000)});
  }
  function galleryOrigin(status){
    if(!status?.enabled||!status?.installed)throw new Error('夜幕可选组件尚未启用');
    const u=new URL(status.url);if(u.protocol!=='http:'||!['127.0.0.1','localhost'].includes(u.hostname)||u.username||u.password||String(u.port)!==String(status.port)||!['/',''].includes(u.pathname)||u.search||u.hash)throw new Error('夜幕组件本机地址不正确');
    return u.origin;
  }
  async function openGallery(){
    try{
      const status=await api('/api/gallery/status');
      if(status.running){window.open(galleryOrigin(status),'_blank','noopener');return}
      const {body,footer}=openModal('夜幕作品画廊','独立的本机可选组件，不读取原有私人影院。','narrow');
      if(!status.installed||!status.enabled){body.append(el('div','info-box','夜幕可选组件尚未启用。请运行随包「安装可选夜幕.cmd」后重试。'));footer.append(btn('关闭',closeModal));return}
      body.append(el('div','info-box','已安装并启用夜幕，当前尚未运行。'));
      footer.append(btn('关闭',closeModal),btn('启动夜幕',async e=>{
        e.currentTarget.disabled=true;try{await api('/api/gallery/start',{method:'POST',body:{confirm:true}});toast('已请求启动夜幕，请稍后再次打开');closeModal()}catch(err){toast(err.message,true);e.currentTarget.disabled=false}
      },'btn primary'));
    }catch(e){toast('无法打开夜幕：'+e.message,true)}
  }
  async function importNightfallDrop(transfer,orientation=state.orientation){
    try{
      const raw=clean(transfer.getData('text/uri-list')).split(/\r?\n/).map(s=>s.trim()).find(s=>s&&!s.startsWith('#'))||'';
      const status=await api('/api/gallery/status'),origin=galleryOrigin(status),u=new URL(raw);
      if(u.origin!==origin||!/^\/(?:media|thumb)\/[0-9a-f]{32}$/i.test(u.pathname)||!['','?download=1'].includes(u.search)||u.hash||u.username||u.password)throw new Error('请从已启用的夜幕组件发送图片，或拖入本机 PNG、JPEG、WebP 图片。');
      u.search='';
      const filename=clean(transfer.getData('text/plain')).split(/[/\\]/).pop()||'夜幕导入.png';
      const item=await api('/api/handoff',{method:'POST',body:{cinemaUrl:u.href,filename,mode:'bgcard'}});
      await openHandoffItem(item,orientation);
    }catch(e){toast(e.message,true)}
  }
  async function handoffCheck(){
    if(state.generation||state.modal)return;
    try {
      const r=await api('/api/handoff');const items=arr(r.items);
      const item=items.find(i=>!state.handoffSeen.has(i.id));
      if(!item)return;
      await openHandoffItem(item);
    }catch{}
  }
  async function updateCheck({interactive=false}={}){
    try {
      const r=await api('/api/update/check');state.update=r;
      $('versionLabel').textContent=r.currentVersion?'v'+r.currentVersion:'';
      $('updateDot').className='dot '+((r.available||(r.skillAvailable&&r.skillVersion!==localStorage.getItem(SKILL_VERSION_KEY)))?'warn':r.configured?'good':'neutral');
      if(r.available){
        const version=clean(r.version||r.latestVersion||'');
        const ignored=localStorage.getItem(VERSION_KEY);
        if(!interactive&&!state.lastUpdateAnnounced&&version&&version!==ignored){
          state.lastUpdateAnnounced=version;
          toast('发现新版 '+version+'，点击「版本更新」查看。',false,8000);
        }
      }
      if(r.skillAvailable&&r.skillVersion!==localStorage.getItem(SKILL_VERSION_KEY)&&state.lastSkillAnnounced!==r.skillVersion){state.lastSkillAnnounced=r.skillVersion; if(!interactive)toast('发现新版提示词 Skill '+r.skillVersion+'，点击「版本更新」查看。',false,8000);}
      if(interactive)renderUpdateModal();
    }catch(e){
      state.update={configured:false,error:e.message};$('updateDot').className='dot neutral';
      if(interactive)renderUpdateModal();
    }
  }
  function renderUpdateModal(){
    const r=state.update||{}, {body,footer}=openModal('版本更新','更新由您选择是否安装，不会自动覆盖您的本地数据。','narrow');
    const form=el('div','form-stack');
    const current=clean(r.currentVersion)||$('versionLabel').textContent||'当前版本';
    form.append(el('div','info-box','当前版本：'+current));
    if(r.currentSkillVersion){
      const label=r.skillAvailable?'提示词 Skill 有新版本：'+clean(r.skillVersion):'本安装包内置提示词 Skill：'+clean(r.currentSkillVersion);
      form.append(el('div','info-box',label+(r.skillNotes?'\n'+clean(r.skillNotes):'')));
      if(r.skillAvailable){
        form.append(el('p','hint','独立 Skill 需要您自行下载并合并；不会自动覆盖已编辑的个人 Skill。'));
        if(r.skillUrl){const l=el('a','btn','查看 GitHub 最新 Skill');l.href=r.skillUrl;l.target='_blank';l.rel='noopener noreferrer';form.append(l)}
        form.append(btn('暂不提醒此 Skill 版本',()=>{localStorage.setItem(SKILL_VERSION_KEY,r.skillVersion);closeModal();updateCheck()},'btn'));
      }
    }

    if(!r.configured&&!r.available){form.append(el('div','info-box warn','尚未配置发布渠道。您仍可使用当前分享版。'+(r.error?'\n'+r.error:'')))}
    else if(r.available){
      const version=clean(r.version||r.latestVersion);
      form.append(el('div','info-box','可用版本：'+version+'\n'+clean(r.notes||r.releaseNotes||'本次更新提供新的内容。')));
      form.append(el('p','hint','请在明确选择安装后再下载并验证更新。'));
      footer.append(btn('暂不更新',()=>{localStorage.setItem(VERSION_KEY,version);closeModal()}),btn('安装更新',()=>{
        const {body:confirmBody,footer:confirmFooter}=openModal('确认安装更新','请确认是否下载并安装版本 '+version+'。','narrow');
        confirmBody.append(el('div','info-box','更新包需通过本机验证。您的本地自定义卡片和生成历史会保留。若暂时不想更新，可继续使用当前版本。'));
        confirmFooter.append(btn('取消',closeModal),btn('确认安装',async e=>{
          e.currentTarget.disabled=true;
          try{
            const result=await api('/api/update/install',{method:'POST',body:{version}});
            toast(clean(result.message)||'更新已安装，请重新加载内容。',false,7000);
            closeModal();await loadCatalog();await loadCustomCards();await updateCheck();
          }catch(err){e.currentTarget.disabled=false;toast('无法安装更新：'+err.message,true,7000)}
        },'btn primary'));
      },'btn primary'));
      body.append(form);return;
    }
    else form.append(el('div','info-box','您已使用最新版本。'));
    body.append(form);footer.append(btn('关闭',closeModal),btn('重新检查',()=>updateCheck({interactive:true}),'btn'));
  }

  async function copyText(){
    const value=$('prompt').value;
    if(!value.trim()){toast('当前没有可复制的提示词');return}
    try{await navigator.clipboard.writeText(value);toast('已复制提示词')}
    catch{$('prompt').select();try{document.execCommand('copy');toast('已复制提示词')}catch{toast('请使用 Ctrl+C 复制选中的提示词')}}
  }
  function downloadCurrent(){
    const item=state.activeResult;
    const image=arr(item?.images)[state.activeImage];
    const src=safeImageUrl(image?.url);if(!src){toast('没有可下载图片');return}
    const a=el('a');a.href=src;a.download=clean(image.filename)||'krea2-result.png';a.rel='noopener';document.body.append(a);a.click();a.remove();
  }
  function randomPick(list){return list.length?list[Math.floor(Math.random()*list.length)]:null}
  function fmtTime(ms){
    if(!Number.isFinite(ms)||ms<0)return '—';
    const seconds=Math.floor(ms/1000),h=Math.floor(seconds/3600),m=Math.floor(seconds%3600/60),s=seconds%60;
    return (h?h+'小时 ':'')+(m?m+'分 ':'')+s+'秒';
  }
  function fmtGiB(n){return Number.isFinite(n)&&n>=0?(n/1073741824).toFixed(1):'—'}
  function renderMetrics(){
    const m=state.status?.metrics||{};
    $('metricCpu').textContent=Number.isFinite(m.cpuPercent)?Math.round(m.cpuPercent)+'%':'—';
    $('metricRam').textContent=Number.isFinite(m.ramUsed)&&Number.isFinite(m.ramTotal)?fmtGiB(m.ramUsed)+'/'+fmtGiB(m.ramTotal)+' GB':'—';
    $('metricVram').textContent=Number.isFinite(m.vramUsed)&&Number.isFinite(m.vramTotal)?fmtGiB(m.vramUsed)+'/'+fmtGiB(m.vramTotal)+' GB':'—';
    $('metricVram').title=clean(m.device)||'显存数据来自实际 ComfyUI 设备';
  }
  function startGeneration(){
    state.generation=true;state.generationStarted=Date.now();state.currentJobs=[];$('generateButton').disabled=true;
    renderJobMetrics();clearInterval(state.generationClock);state.generationClock=setInterval(renderJobMetrics,500);
  }
  function endGeneration(){
    state.generation=false;$('generateButton').disabled=false;clearInterval(state.generationClock);state.generationClock=null;
  }
  function renderJobMetrics(){
    const j=state.currentJobs.find(x=>x.status==='running')||state.currentJobs.find(x=>x.status==='queued')||{};
    const ms=Number.isFinite(j.elapsedMs)?Math.max(j.elapsedMs,Date.now()-state.generationStarted):state.generationStarted?Date.now()-state.generationStarted:0;
    $('elapsedLabel').textContent='已用时 '+fmtTime(ms);
    const measured=typeof j.secondsPerStep==='number'&&j.secondsPerStep>0;
    $('iterationLabel').textContent=measured?(j.secondsPerStep>=1?j.secondsPerStep.toFixed(1)+' s/it':(1/j.secondsPerStep).toFixed(1)+' it/s'):'速度 —';
    $('remainingLabel').textContent='预计剩余 '+(Number.isFinite(j.remainingMs)?fmtTime(j.remainingMs):'—');
    const hasProgress=typeof j.progress==='number'&&Number.isFinite(j.progress);
    toggle('jobProgress',!hasProgress);
    if(hasProgress){$('jobProgress').value=clamp(j.progress,0,100);if(Number.isFinite(j.currentStep)&&Number.isFinite(j.totalSteps))$('progressTitle').textContent='正在采样 '+j.currentStep+' / '+j.totalSteps}
  }
  function recipeName(value){
    const file=clean(value).split(/[/\\]/).pop().replace(/\.(safetensors|ckpt|pt|gguf)$/i,'');
    return /krea.*2.*turbo/i.test(file)?'Krea2 · Turbo':file||'未设置';
  }
  function renderRecipeLabels(){
    if(!state.recipe)return;
    $('baseLabel').textContent=recipeName(state.recipe.unet);
    $('baseButton').title=clean(state.recipe.unet);
    $('loraCount').textContent=String(arr(state.recipe.loras).filter(l=>l.enabled!==false).length);
  }
  function applyRecipeLocal(recipe,{includeDimensions=true}={}){
    if(!recipe||typeof recipe!=='object')return;
    state.recipe=recipe;
    if(includeDimensions){
      if(Number.isFinite(recipe.width))state.width=recipe.width;
      if(Number.isFinite(recipe.height))state.height=recipe.height;
      if(Number.isFinite(recipe.batch))state.batch=recipe.batch;
      if(Number.isSafeInteger(recipe.seed)&&recipe.seed>=0){state.seed=recipe.seed;state.randomSeed=false}
      else {state.seed=null;state.randomSeed=true}
      state.orientation=state.height>state.width?'vertical':'horizontal';
    }
    renderRecipeLabels();renderStyle();renderControlLabels();
  }
  async function loadRecipe({includeDimensions=false}={}){
    try{
      const result=await api('/api/recipe');
      state.recipeChoices=result.choices||{};state.defaults=result.defaults||state.defaults;
      state.recipeReady=result.ready!==false;state.recipeWarnings=arr(result.warnings);
      applyRecipeLocal(result.recipe||state.recipe,{includeDimensions});
      return result;
    }catch(err){state.recipeReady=false;throw err}
  }
  async function saveRecipe(recipe,{includeDimensions=true}={}){
    const result=await api('/api/recipe',{method:'POST',body:{recipe}});
    applyRecipeLocal(result.recipe||recipe,{includeDimensions});
    await statusCheck();
    return result.recipe||recipe;
  }
  function inputNumber(value,min,max,step='1'){
    const input=el('input');input.type='number';input.min=min;input.max=max;input.step=step;input.value=Number.isFinite(Number(value))?String(value):'';return input;
  }
  function selectChoices(values,current){
    const select=el('select'),seen=new Set();
    if(current&&!arr(values).includes(current)){
      const opt=el('option','',current+'（当前配方）');opt.value=current;select.append(opt);seen.add(current);
    }
    for(const value of arr(values)){
      const v=typeof value==='string'?value:clean(value.name||value.filename||value.value);if(!v||seen.has(v))continue;
      const opt=el('option','',v);opt.value=v;select.append(opt);seen.add(v);
    }
    if(!seen.size){const opt=el('option','','未检测到可用选项');opt.value='';select.append(opt)}
    if(current)select.value=current;
    return select;
  }
  async function openRecipe(mode='advanced',preset=null){
    const title=mode==='base'?'底模与编码器':mode==='lora'?'LoRA 配方':mode==='style'?'画风配方编辑':'生成参数';
    const {body,footer}=openModal(preset?'编辑个人画风 · '+preset.name:title,'只修改本机配方。官方 my1 可随时恢复。','medium');const modalToken=state.modal;
    body.append(el('p','hint','正在读取本机模型与参数…'));
    try{await loadRecipe()}catch(err){body.replaceChildren(el('div','info-box warn','无法读取配方：'+err.message));footer.append(btn('关闭',closeModal));return}
    if(state.modal!==modalToken)return;
    body.replaceChildren();
    const data=JSON.parse(JSON.stringify(preset?.recipe||state.recipe||{}));
    const choices=state.recipeChoices||{};
    const form=el('div','form-stack'),metadata=el('div','recipe-section');
    const styleName=el('input');styleName.type='text';styleName.maxLength=100;styleName.value=preset?.name||data.styleName||cardName(state.catalog.style)||'my1 柔光水彩厚涂';
    const styleDesc=el('textarea');styleDesc.rows=2;styleDesc.maxLength=600;styleDesc.value=preset?.description||data.styleDescription||cardDesc(state.catalog.style);
    const cover=el('div','thumb-upload'),mini=el('div','mini-image'),upload=el('input');upload.type='file';upload.accept='image/png,image/jpeg,image/webp';upload.hidden=true;
    let thumbnail=clean(data.styleThumbnail)||cardThumb(state.catalog.style);
    thumb(mini,thumbnail,'✧');cover.append(mini,btn('更换画风参考图',()=>upload.click()),upload);
    upload.addEventListener('change',async()=>{if(!upload.files.length)return;try{thumbnail=await imageData(upload.files[0]);thumb(mini,thumbnail,'✧')}catch(e){toast(e.message,true)}});
    metadata.append(el('h3','section-title','画风信息'),field('画风名称',styleName),field('说明（可选）',styleDesc),cover);
    const models=el('div','recipe-section');
    const unet=selectChoices(choices.unet,data.unet),clip=selectChoices(choices.clip,data.clip),vae=selectChoices(choices.vae,data.vae);
    models.append(el('h3','section-title','底模与基础组件'),field('UNET / 底模',unet,'请选择与此 Krea2 工作流兼容的已安装模型。'),field('文本编码器',clip),field('VAE',vae));
    const lorasec=el('div','recipe-section');
    const loraList=el('div','lora-editor-list');
    let loras=arr(data.loras).map(x=>({name:x.name,strength:Number(x.strength),enabled:x.enabled!==false}));
    function drawLoras(){
      loraList.replaceChildren();
      for(let i=0;i<loras.length;i++){
        const l=loras[i],row=el('div','lora-edit-row');
        const enabled=el('input');enabled.type='checkbox';enabled.checked=l.enabled;enabled.setAttribute('aria-label','启用 '+l.name);enabled.addEventListener('change',()=>l.enabled=enabled.checked);
        const name=selectChoices(choices.loras,l.name);name.addEventListener('change',()=>l.name=name.value);
        const range=el('input');range.type='range';range.min='-2';range.max='2';range.step='.05';range.value=clamp(l.strength,-2,2);
        const number=inputNumber(l.strength,-4,4,'.05');number.setAttribute('aria-label','LoRA 权重');range.addEventListener('input',()=>{l.strength=Number(range.value);number.value=range.value});number.addEventListener('input',()=>{l.strength=Number(number.value);range.value=clamp(l.strength,-2,2)});
        row.append(enabled,name,range,number,btn('删除',()=>{loras.splice(i,1);drawLoras()},'mini-action danger'));loraList.append(row);
      }
      if(!loras.length)loraList.append(el('p','hint','当前配方没有 LoRA。'));
    }
    drawLoras();
    lorasec.append(el('h3','section-title','LoRA 组合'),loraList,btn('+ 添加 LoRA',()=>{
      const available=arr(choices.loras).map(v=>typeof v==='string'?v:clean(v.name||v.filename)).find(v=>v&&!loras.some(l=>l.name===v));
      if(loras.length>=24){toast('最多支持 24 层 LoRA。',true);return}if(!available){toast('没有检测到其他可添加的 LoRA，请检查本机模型目录。',true);return}
      loras.push({name:available,strength:1,enabled:true});drawLoras();
    },'btn dashed full'));
    const advanced=el('div','recipe-section'),g=el('div','form-grid');
    const steps=inputNumber(data.steps,1,150),cfg=inputNumber(data.cfg,0,30,.1),sampler=selectChoices(choices.samplers,data.sampler),scheduler=selectChoices(choices.schedulers,data.scheduler),denoise=inputNumber(data.denoise,.01,1,.01),shift=inputNumber(data.shift,0,30,.1);
    g.append(field('采样步数 Steps',steps),field('CFG 引导强度',cfg),field('采样器',sampler),field('调度器',scheduler),field('降噪 Denoise',denoise),field('Shift',shift));
    advanced.append(el('h3','section-title','采样参数'),g);
    const dimension=el('div','form-grid'),width=inputNumber(preset?data.width:state.width,64,4096,8),height=inputNumber(preset?data.height:state.height,64,4096,8),seed=inputNumber(preset?data.seed:state.seed,0,Number.MAX_SAFE_INTEGER),batch=inputNumber(preset?data.batch:state.batch,1,4);
    dimension.append(field('宽度',width),field('高度',height),field('种子（留空随机）',seed),field('批量',batch));advanced.append(dimension);
    const sections=mode==='base'?[models,lorasec,advanced,metadata]:mode==='lora'?[lorasec,models,advanced,metadata]:mode==='style'?[metadata,models,lorasec,advanced]:[advanced,models,lorasec,metadata];
    form.append(...sections);
    if(arr(state.recipeWarnings).length)form.append(el('div','info-box warn',state.recipeWarnings.map(String).join('\n')));
    body.append(form);
    const collect=()=>{
      if(!unet.value||!clip.value||!vae.value||!sampler.value||!scheduler.value)throw new Error('请选择完整的模型与采样设置');
      const nums=[steps,cfg,denoise,shift,width,height,batch].map(x=>Number(x.value));
      if(nums.some(v=>!Number.isFinite(v)))throw new Error('请输入有效参数');
      const [nSteps,nCfg,nDenoise,nShift,w,h,nBatch]=nums;
      if(w%8||h%8||w<64||h<64||w>4096||h>4096||w*h>8388608)throw new Error('宽高必须为 8 的倍数，范围 64–4096，且总像素不超过 8,388,608');
      if(!Number.isInteger(nSteps)||nSteps<1||nSteps>150||!Number.isInteger(nBatch)||nBatch<1||nBatch>4||nDenoise<.01||nDenoise>1)throw new Error('请检查采样步数、降噪与批量范围');
      if(loras.length>24||loras.some(l=>!l.name||!Number.isFinite(l.strength)||l.strength<-4||l.strength>4))throw new Error('请为每层 LoRA 选择模型和有效权重');
      const sd=seed.value===''?-1:Number(seed.value);if(!Number.isSafeInteger(sd)||sd<-1)throw new Error('种子需为有效非负整数');
      const recipe={...data,unet:unet.value,clip:clip.value,vae:vae.value,loras,steps:nSteps,cfg:nCfg,sampler:sampler.value,scheduler:scheduler.value,denoise:nDenoise,shift:nShift,width:w,height:h,seed:sd,batch:nBatch,styleName:styleName.value.trim(),styleDescription:styleDesc.value.trim()};
      if(thumbnail.startsWith('data:'))recipe.styleThumbnail=thumbnail;else if(!data.styleThumbnail)delete recipe.styleThumbnail;
      return recipe;
    };
    footer.append(btn('取消',closeModal));
    if(!preset)footer.append(btn('恢复官方 my1',()=>confirmResetRecipe(),'btn'));
    footer.append(btn(preset?'保存个人画风':'另存为我的画风',async e=>{
      try{const recipe=collect(),name=styleName.value.trim();if(!name)throw new Error('请填写画风名称');e.currentTarget.disabled=true;
        await api('/api/recipes',{method:'POST',body:{id:preset?.id||'personal-'+crypto.randomUUID(),name,description:styleDesc.value.trim(),recipe}});
        toast('已保存个人画风');openRecipeLibrary();
      }catch(err){e.currentTarget.disabled=false;toast(err.message,true)}
    },'btn'));
    footer.append(btn('应用当前配方',async e=>{
      try{e.currentTarget.disabled=true;await saveRecipe(collect());toast('已保存当前本机配方');closeModal()}
      catch(err){e.currentTarget.disabled=false;toast(err.message,true)}
    },'btn primary'));
  }
  function confirmResetRecipe(){
    const {body,footer}=openModal('恢复官方 my1','只重置当前生成配方，个人画风库不会被删除。','narrow');
    body.append(el('div','info-box warn','恢复后，当前底模、LoRA 与采样参数会回到官方预设。'));
    footer.append(btn('取消',()=>openRecipe('advanced')),btn('确认恢复',async e=>{
      e.currentTarget.disabled=true;try{const r=await api('/api/recipe/reset',{method:'POST',body:{}});await loadRecipe({includeDimensions:true});await statusCheck();closeModal();toast('已恢复官方 my1 配方')}
      catch(err){e.currentTarget.disabled=false;toast(err.message,true)}
    },'btn primary'));
  }
  async function openRecipeLibrary(){
    const {body,footer}=openModal('我的画风库','官方 my1 + 您自己保存的配方。与分享版更新独立。','medium');
    body.append(el('p','hint','正在读取…'));
    try{
      const response=await api('/api/recipes');body.replaceChildren();
      const grid=el('div','card-grid characters');
      const official={...state.catalog.style,id:'official-my1',name:cardName(state.catalog.style),recipe:state.defaults,builtIn:true};
      const items=[official,...arr(response.items)];
      for(const item of items){
        const outer=el('article','gallery-card'),select=el('div','gallery-select');select.setAttribute('role','button');select.tabIndex=0;const selectStyle=async()=>{
          try{if(item.builtIn)return confirmResetRecipe();await saveRecipe(item.recipe);closeModal();toast('已应用 '+item.name)}catch(e){toast(e.message,true)}
        };select.addEventListener('click',selectStyle);select.addEventListener('keydown',e=>{if(e.target===select&&(e.key==='Enter'||e.key===' ')){e.preventDefault();selectStyle()}});const image=el('div','gallery-thumb');
        thumb(image,item.recipe?.styleThumbnail||cardThumb(item)||cardThumb(state.catalog.style),'✧');
        const info=el('div','gallery-info');info.append(el('strong','',item.name),el('small','',item.description||''));if(!item.builtIn)image.append(el('span','card-type personal','自定义'));select.append(image,info);outer.append(select);
        if(!item.builtIn){const tools=el('div','gallery-actions');tools.append(btn('编辑',()=>openRecipe('style',item),'mini-action'),btn('删除',()=>{
          const {body:b,footer:f}=openModal('删除个人画风','只删除已保存配方；当前使用的参数不会改变。','narrow');b.append(el('div','info-box warn','确认删除「'+item.name+'」？'));f.append(btn('取消',openRecipeLibrary),btn('确认删除',async()=>{try{await api('/api/recipes',{method:'DELETE',body:{id:item.id}});openRecipeLibrary()}catch(e){toast(e.message,true)}},'btn dangerous'));
        },'mini-action danger'));tools.addEventListener('click',e=>e.stopPropagation());image.append(tools)}
        grid.append(outer);
      }
      body.append(grid);
    }catch(e){body.replaceChildren(el('div','info-box warn','无法读取个人配方库：'+e.message))}
    footer.append(btn('关闭',closeModal),btn('+ 从当前配方另存',()=>openRecipe('style'),'btn primary'));
  }
  async function reuseHistory(item){
    try{
      if(item.recipe)await saveRecipe(item.recipe,{includeDimensions:true});
      else if(state.recipe)toast('这条旧记录没有完整配方，将仅复用提示词、种子和尺寸。');
      state.sampleId='';state.characterId='';state.outfitId='';state.freeCharacter='';
      state.seed=Number.isSafeInteger(item.seed)?item.seed:null;state.randomSeed=state.seed===null;state.useSampleSeed=false;
      state.width=Number(item.width)||state.width;state.height=Number(item.height)||state.height;
      state.orientation=state.height>state.width?'vertical':'horizontal';state.manualBase=clean(item.prompt);setPrompt(state.manualBase,true);renderMaterials();
      toast(item.recipe?'已复用完整配方、提示词、种子及规格':'已复用历史提示词、种子及规格');
    }catch(e){toast('复用失败：'+e.message,true)}
  }
  async function deleteHistory(item){
    if(item._deleting)return;
    item._deleting=true;
    try{
      await api('/api/history',{method:'DELETE',body:{id:item.id,confirm:true,deleteFiles:true}});
      if(state.activeResult?.id===item.id)resetPreview();await loadHistory();toast('已移至系统回收站');
    }catch(err){toast('回收原图失败：'+err.message,true)}
    finally{item._deleting=false}
  }
  async function openOutputDirectory(){
    if(!state.activeResult){toast('请先选择一张本机生成结果。');return}
    try{await api('/api/history/open-directory',{method:'POST',body:{id:state.activeResult.id,index:state.activeImage}});toast('已请求打开图片目录')}
    catch(e){toast('无法打开目录：'+e.message,true)}
  }
  async function activePreviewImage(){
    const src=safeImageUrl(state.preview?.url||arr(state.activeResult?.images)[state.activeImage]?.url);
    if(!src)throw new Error('请先选择需要操作的图片');
    const img=new Image();img.src=src;await img.decode();return img;
  }
  async function copyImage(){
    try{
      if(!navigator.clipboard?.write||typeof ClipboardItem==='undefined')throw new Error('当前浏览器不支持图片剪贴板');
      const img=await activePreviewImage(),canvas=el('canvas');canvas.width=img.naturalWidth;canvas.height=img.naturalHeight;
      canvas.getContext('2d').drawImage(img,0,0);const blob=await new Promise(r=>canvas.toBlob(r,'image/png'));
      if(!blob)throw new Error('无法读取图片');await navigator.clipboard.write([new ClipboardItem({'image/png':blob})]);toast('已复制图片');
    }catch(e){toast('复制图片失败：'+e.message,true)}
  }
  async function fullscreenImage(){
    if(!state.preview?.url){toast('请先选择一张图片');return}
    try{if(document.fullscreenElement)await document.exitFullscreen();else if($('canvas').requestFullscreen)await $('canvas').requestFullscreen();else throw new Error('当前浏览器不支持全屏')}
    catch(e){toast(e.message,true)}
  }
  function compareImage(){
    if(state.comparing){state.comparing=false;toggle('compareView',true);toggle('mainImage',false);return}
    const current=state.activeResult;
    if(!current){toast('请先选择一张本机生成图片');return}
    const idx=state.history.findIndex(h=>h.id===current.id);
    const previous=idx>=0?state.history.slice(idx+1).find(h=>arr(h.images).length):null;
    const a=safeImageUrl(arr(previous?.images)[0]?.url),b=safeImageUrl(arr(current.images)[state.activeImage]?.url);
    if(!a||!b){toast('暂无可比较的上一张生成结果');return}
    $('comparePrevious').src=a;$('compareCurrent').src=b;state.comparing=true;toggle('mainImage',true);toggle('compareView',false);$('canvasCaption').textContent='对比上一张 · 左：上一张 / 右：当前图';
  }
  async function subtitleEditor(){
    let image;
    try{image=await activePreviewImage()}catch(e){toast(e.message,true);return}
    if(!state.activeResult){toast('字幕保存需要先选择本工作台的生成结果。',true);return}
    const item=state.activeResult,index=state.activeImage;
    const {body,footer}=openModal('图片加字幕','编辑字幕并预览；保存时会备份原图。','medium');
    const wrap=el('div','image-editor-grid'),preview=el('canvas','subtitle-canvas'),form=el('div','form-stack');
    preview.width=image.naturalWidth;preview.height=image.naturalHeight;
    const text=el('textarea');text.rows=3;text.placeholder='输入要叠加的字幕';text.maxLength=500;
    const size=inputNumber(Math.max(20,Math.round(preview.width/28)),10,200),color=el('input');color.type='color';color.value='#ffffff';
    const stroke=el('input');stroke.type='color';stroke.value='#171717';
    const pos=el('select');for(const [v,t] of [['bottom','底部居中'],['top','顶部居中'],['center','画面正中']]){let opt=el('option','',t);opt.value=v;pos.append(opt)}
    const bg=el('input');bg.type='checkbox';bg.checked=true;const bgl=el('label','checkline');bgl.append(bg,el('span','','半透明底色'));
    form.append(field('字幕内容',text),field('字体大小',size),field('位置',pos),field('文字颜色',color),field('描边颜色',stroke),bgl);
    const render=()=>{
      const ctx=preview.getContext('2d');ctx.clearRect(0,0,preview.width,preview.height);ctx.drawImage(image,0,0);
      const fs=clamp(Number(size.value)||30,10,200),lines=[];
      ctx.font='600 '+fs+'px "Microsoft YaHei UI", "Microsoft YaHei",sans-serif';
      for(const row of text.value.split('\n')){
        let line='';for(const ch of row){if(line&&ctx.measureText(line+ch).width>preview.width*.87){lines.push(line);line=ch}else line+=ch}lines.push(line);
      }
      const actual=lines.filter(Boolean);if(!actual.length)return;
      const lineHeight=fs*1.45,total=actual.length*lineHeight,pad=fs*.7;
      const y=pos.value==='top'?pad:pos.value==='center'?(preview.height-total)/2:preview.height-total-pad;
      ctx.textAlign='center';ctx.textBaseline='middle';ctx.lineJoin='round';
      if(bg.checked){ctx.fillStyle='rgba(0,0,0,0.30)';ctx.fillRect(preview.width*.03,Math.max(0,y-pad*.4),preview.width*.94,total+pad*.8)}
      ctx.fillStyle=color.value;ctx.strokeStyle=stroke.value;ctx.lineWidth=Math.max(2,fs*.09);
      actual.forEach((l,i)=>{const cy=y+i*lineHeight+lineHeight/2;ctx.strokeText(l,preview.width/2,cy);ctx.fillText(l,preview.width/2,cy)});
    };
    for(const a of [text,size,pos,color,stroke,bg])a.addEventListener('input',render);
    wrap.append(preview,form);body.append(wrap);render();
    footer.append(btn('取消',closeModal),btn('保存字幕',async e=>{
      if(!text.value.trim()){toast('请先输入字幕',true);return}
      const data=preview.toDataURL('image/png');
      if(!window.confirm('确认保存字幕？会覆盖当前生成图，原图由工作台备份。'))return;
      e.currentTarget.disabled=true;
      try{await api('/api/history/subtitle',{method:'POST',body:{id:item.id,index,imageDataUrl:data,confirm:true}});await loadHistory();const result=state.history.find(x=>x.id===item.id)||item;closeModal();showResult(result,index);if($('mainImage').src){const u=new URL($('mainImage').src);u.searchParams.set('updated',Date.now());$('mainImage').src=u.href}toast('字幕已保存，原图已备份')}
      catch(err){e.currentTarget.disabled=false;toast(err.message,true)}
    },'btn primary'));
  }
  async function openInpaint(){
    if(state.generation){toast('当前正在生成，请等待完成。');return}
    let available;
    const {body,footer}=openModal('局绘修手','用画笔标记局部区域，再由本机 ComfyUI 进行重绘。','medium');
    body.append(el('p','hint','正在检查局绘节点…'));
    try{available=await api('/api/inpaint/presets')}catch(e){body.replaceChildren(el('div','info-box warn','无法读取局绘功能：'+e.message));footer.append(btn('关闭',closeModal));return}
    body.replaceChildren();
    if(!available.available){body.append(el('div','info-box warn','局绘修手暂不可用。请在本机安装所需的兼容节点和模型。\n'+[...arr(available.missingNodes),...arr(available.warnings)].join('\n')));footer.append(btn('关闭',closeModal));return}
    if(!state.activeResult){body.append(el('div','info-box','请先选择本工作台生成的历史图片，再使用局绘修手。'));footer.append(btn('关闭',closeModal));return}
    let image;try{image=await activePreviewImage()}catch(e){body.append(el('div','info-box warn',e.message));footer.append(btn('关闭',closeModal));return}
    const item=state.activeResult,index=state.activeImage;
    const imagePane=el('div','mask-editor'),maskCanvas=el('canvas','mask-overlay'),mask=el('canvas'),mctx=mask.getContext('2d'),overlay=maskCanvas.getContext('2d');
    mask.width=maskCanvas.width=image.naturalWidth;mask.height=maskCanvas.height=image.naturalHeight;
    const base=el('img');base.src=image.src;base.alt='局绘原图';imagePane.append(base,maskCanvas);
    const wrap=el('div','image-editor-grid'),form=el('div','form-stack');
    const brush=el('input');brush.type='range';brush.min='12';brush.max=String(Math.max(150,Math.round(mask.width/5)));brush.value=String(Math.max(50,Math.round(mask.width/14)));
    let drawing=false,drew=false,last=null;
    const clear=()=>{mctx.fillStyle='#000';mctx.fillRect(0,0,mask.width,mask.height);overlay.clearRect(0,0,maskCanvas.width,maskCanvas.height);drew=false};
    clear();
    const point=e=>{const r=maskCanvas.getBoundingClientRect();return {x:(e.clientX-r.left)*maskCanvas.width/r.width,y:(e.clientY-r.top)*maskCanvas.height/r.height}};
    const stroke=(a,b)=>{
      for(const [ctx,color] of [[mctx,'#fff'],[overlay,'rgba(174,87,255,0.44)']]){
        ctx.strokeStyle=color;ctx.fillStyle=color;ctx.lineWidth=Number(brush.value);ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();ctx.moveTo(a.x,a.y);ctx.lineTo(b.x,b.y);ctx.stroke();
      }
      drew=true;
    };
    maskCanvas.addEventListener('pointerdown',e=>{e.preventDefault();maskCanvas.setPointerCapture(e.pointerId);drawing=true;last=point(e);stroke(last,{x:last.x+.01,y:last.y+.01})});
    maskCanvas.addEventListener('pointermove',e=>{if(!drawing)return;const next=point(e);stroke(last,next);last=next});
    const end=()=>{drawing=false;last=null};maskCanvas.addEventListener('pointerup',end);maskCanvas.addEventListener('pointercancel',end);
    const presets=arr(available.presets),preset=el('select');
    for(const row of presets){const opt=el('option','',row.label||row.id);opt.value=row.id;preset.append(opt)}
    const prompt=el('textarea');prompt.rows=5;const denoise=inputNumber(.6,.30,.96,.01),steps=inputNumber(16,8,28),targetSize=selectChoices(['768','1024'],'1024'),contextFactor=inputNumber(1.8,1.25,2.5,.05),maskBlend=inputNumber(28,4,64);
    const use=()=>{const p=presets.find(x=>x.id===preset.value);if(!p)return;prompt.value=clean(p.prompt);denoise.value=p.denoise;steps.value=p.steps;targetSize.value=String(p.targetSize);contextFactor.value=p.contextFactor;maskBlend.value=p.maskBlend};
    preset.addEventListener('change',use);use();
    const g=el('div','form-grid');g.append(field('降噪',denoise),field('步数',steps),field('重绘尺寸',targetSize),field('上下文倍率',contextFactor),field('遮罩羽化',maskBlend));
    form.append(field('画笔大小',brush),btn('清空遮罩',clear),field('修手预设',preset),field('局部重绘提示词',prompt),g,el('p','hint','紫色覆盖区域为重绘遮罩，未涂画区域保留；生成结果作为独立任务，不覆盖原图。'));
    wrap.append(imagePane,form);body.append(wrap);
    footer.append(btn('取消',closeModal),btn('开始局绘重绘',async e=>{
      if(!drew){toast('请先涂画需要重绘的区域',true);return}
      if(!prompt.value.trim()){toast('请填写局部重绘提示词',true);return}
      e.currentTarget.disabled=true;
      try{
        const payload={id:item.id,index,maskDataUrl:mask.toDataURL('image/png'),preset:preset.value,prompt:prompt.value.trim(),denoise:Number(denoise.value),steps:Number(steps.value),targetSize:Number(targetSize.value),contextFactor:Number(contextFactor.value),maskBlend:Number(maskBlend.value),seed:randomSeed()};
        const r=await api('/api/inpaint',{method:'POST',body:payload});
        state.currentJobs=arr(r.jobs).map(j=>({...j,status:j.status||'queued'}));if(!state.currentJobs.length)throw new Error('未创建局绘任务');
        closeModal();startGeneration();state.currentJobs=arr(r.jobs).map(j=>({...j,status:j.status||'queued'}));$('progressTitle').textContent='正在局绘重绘';$('progressDesc').textContent='等待本机 ComfyUI 输出';toggle('canvasProgress',false);await pollJobs();
      }catch(err){endGeneration();toggle('canvasProgress',true);e.currentTarget.disabled=false;toast('局绘失败：'+err.message,true)}
    },'btn primary'));
  }
  const APPEAR_KEY='krea2-share-appearance-v2';
  const THEMES=[
    {name:'夜紫 · 默认',accent:'#9b72ef',accent2:'#7d53dc',panel:'#141721',bg:'#10121a'},
    {name:'暮蓝',accent:'#65aef0',accent2:'#4e75c0',panel:'#121d2b',bg:'#0c1420'},
    {name:'暖金',accent:'#d89d56',accent2:'#a46439',panel:'#251e1c',bg:'#160e14'},
    {name:'森林',accent:'#78c6a2',accent2:'#448f71',panel:'#14271f',bg:'#0b1918'},
    {name:'玫红',accent:'#ee8bad',accent2:'#b55792',panel:'#2b1827',bg:'#180e18'}
  ];
  async function loadAppearance(){
    let legacy={};try{legacy=JSON.parse(localStorage.getItem(APPEAR_KEY)||'{}')}catch{}
    state.appearance=legacy;applyAppearance(legacy);
    try{
      const r=await api('/api/appearance');state.appearanceRemote=true;const stored=r.appearance||{};
      if(!Object.keys(stored).length&&Object.keys(legacy).length){await api('/api/appearance',{method:'POST',body:{appearance:legacy}});state.appearance=legacy}
      else state.appearance=stored;
      localStorage.removeItem(APPEAR_KEY);applyAppearance(state.appearance);
    }catch{state.appearanceRemote=false}
  }
  async function saveAppearance(a){
    if(state.appearanceRemote){await api('/api/appearance',{method:'POST',body:{appearance:a}});localStorage.removeItem(APPEAR_KEY)}
    else localStorage.setItem(APPEAR_KEY,JSON.stringify(a));
    state.appearance=a;applyAppearance(a);
  }
  function applyAppearance(a={}){
    const root=document.documentElement,app=$('app');
    const colors=['accent','accent2','panel','bg'];
    for(const k of colors){if(/^#[0-9a-f]{6}$/i.test(a[k]||''))root.style.setProperty('--'+k,a[k]);else root.style.removeProperty('--'+k)}
    const image=safeImageUrl(a.background);
    if(image&&image.startsWith('data:')){app.style.setProperty('--personal-bg','url("'+image+'")');app.style.setProperty('--personal-opacity',String(clamp(Number(a.opacity)||0.4,.1,.9)));app.classList.add('has-background')}
    else {app.classList.remove('has-background');app.style.removeProperty('--personal-bg')}
    app.classList.toggle('custom-theme',colors.some(k=>/^#[0-9a-f]{6}$/i.test(a[k]||'')));
  }
  function openAppearance(){
    const initial=state.appearance||{},draft={...initial};
    const {body,footer}=openModal('个性背景与主题','本机图片和配色仅保存在当前浏览器，不包含在官方更新包中。','medium');
    const box=el('div','form-stack'),themeGrid=el('div','theme-grid');
    const fields={};
    for(const theme of THEMES){const b=btn(theme.name,()=>{Object.assign(draft,theme);for(const k in fields)fields[k].value=draft[k];applyAppearance(draft)},'btn theme-swatch');b.style.background=theme.panel;b.style.borderColor=theme.accent;b.style.color=theme.accent;themeGrid.append(b)}
    const colorGrid=el('div','form-grid');for(const [k,label,fallback] of [['accent','主题强调色','#9b72ef'],['accent2','辅助色','#7d53dc'],['panel','面板色','#141721'],['bg','背景底色','#10121a']]){
      const input=el('input');input.type='color';input.value=draft[k]||fallback;fields[k]=input;input.addEventListener('input',()=>{draft[k]=input.value;applyAppearance(draft)});colorGrid.append(field(label,input))}
    const preview=el('div','appearance-preview'),file=el('input');file.type='file';file.accept='image/png,image/jpeg,image/webp';file.hidden=true;
    thumb(preview,draft.background||'','▧');const range=el('input');range.type='range';range.min='.1';range.max='.9';range.step='.05';range.value=draft.opacity||.4;
    range.addEventListener('input',()=>{draft.opacity=Number(range.value);applyAppearance(draft)});
    file.addEventListener('change',async()=>{if(!file.files.length)return;try{draft.background=await imageData(file.files[0],1600,.84);thumb(preview,draft.background,'▧');applyAppearance(draft)}catch(e){toast(e.message,true)}});
    const controls=el('div','row');controls.append(btn('导入本机背景',()=>file.click()),btn('移除背景',()=>{draft.background='';thumb(preview,'','▧');applyAppearance(draft)}),file);
    box.append(el('h3','section-title','主题配色'),themeGrid,colorGrid,el('h3','section-title','个人背景'),preview,controls,field('背景可见度',range));body.append(box);
    const cancel=()=>{applyAppearance(initial);closeModal()};
    footer.append(btn('取消',cancel),btn('恢复默认',async()=>{try{await saveAppearance({});closeModal();toast('已恢复默认界面')}catch(e){toast(e.message,true)}}),btn('保存外观',async()=>{
      try{await saveAppearance(draft);closeModal();toast('已保存个性外观')}
      catch(e){toast('无法保存外观：'+e.message,true)}
    },'btn primary'));
  }

  function wire(){
    $('selectCharacter').addEventListener('click',()=>openCards('character'));
    $('randomCharacter').addEventListener('click',()=>{const c=randomPick(allCharacters());if(c)setCharacter(c);else toast('角色库为空')});
    let debounce;
    $('freeCharacter').addEventListener('input',()=>{state.freeCharacter=$('freeCharacter').value;clearTimeout(debounce);debounce=setTimeout(()=>compose({quiet:true}),450)});
    $('selectVertical').addEventListener('click',()=>openCards('sample','vertical'));
    $('selectHorizontal').addEventListener('click',()=>openCards('sample','horizontal'));
    $('clearSample').addEventListener('click',()=>setSample(null));
    $('useSampleSeed').addEventListener('change',()=>{state.useSampleSeed=$('useSampleSeed').checked;if(state.useSampleSeed){const s=selectedSample(),n=Number(s?.seed);if(s&&s.seed!==undefined&&s.seed!==null&&Number.isSafeInteger(n)&&n>=0){state.seed=n;state.randomSeed=false}}else state.randomSeed=true});
    $('saveSample').addEventListener('click',()=>openCardEditor('sample',state.orientation));
    $('dressToggle').addEventListener('change',()=>{state.textDress=$('dressToggle').checked;renderMaterials();compose({quiet:true})});
    $('selectOutfit').addEventListener('click',()=>openCards('outfit'));
    $('randomOutfit').addEventListener('click',()=>{const o=randomPick(allOutfits());if(o)setOutfit(o)});
    $('clearOutfit').addEventListener('click',()=>setOutfit(null));
    $('saveOutfit').addEventListener('click',()=>openCardEditor('outfit'));
    $('importSample').addEventListener('click',()=>$('photoInput').click());
    $('photoInput').addEventListener('change',async()=>{if($('photoInput').files.length)await importFile($('photoInput').files[0]);$('photoInput').value=''});
    for(const id of ['dropCard','canvas']){
      const target=$(id);
      target.addEventListener('dragover',e=>{e.preventDefault();target.classList.add('dragging')});
      target.addEventListener('dragleave',()=>target.classList.remove('dragging'));
      target.addEventListener('drop',async e=>{e.preventDefault();target.classList.remove('dragging');if(e.dataTransfer.files.length)await importFile(e.dataTransfer.files[0]);else await importNightfallDrop(e.dataTransfer)});
    }
    $('styleButton').addEventListener('click',openStyle);$('loraButton').addEventListener('click',()=>openRecipe('lora'));$('baseButton').addEventListener('click',()=>openRecipe('base'));$('advancedButton').addEventListener('click',()=>openRecipe('advanced'));$('appearanceButton').addEventListener('click',openAppearance);
    $('ratioButton').addEventListener('click',openRatio);$('seedButton').addEventListener('click',openSeed);
    $('settingsButton').addEventListener('click',openSettings);$('statusButton').addEventListener('click',()=>statusCheck({showError:true}));
    $('galleryButton').addEventListener('click',openGallery);
    $('updateButton').addEventListener('click',()=>updateCheck({interactive:true}));
    $('prompt').addEventListener('input',()=>{state.prompt=$('prompt').value;state.promptDirty=true;state.composeRevision++;$('promptCount').textContent=state.prompt.length+' 字';if(!state.sampleId&&!state.characterId&&!state.outfitId)state.manualBase=state.prompt});
    $('recompose').addEventListener('click',()=>{if(state.promptDirty&&state.sampleId){const {body,footer}=openModal('重新生成配词','当前的手动修改会被卡片配词替换。','narrow');body.append(el('div','info-box','确定使用当前样片、角色与服装重新生成提示词？'));footer.append(btn('取消',closeModal),btn('重新配词',()=>{closeModal();compose()},'btn primary'))}else compose()});
    $('copyPrompt').addEventListener('click',copyText);$('copyImageButton').addEventListener('click',copyImage);$('subtitleButton').addEventListener('click',subtitleEditor);$('fullscreenButton').addEventListener('click',fullscreenImage);$('compareButton').addEventListener('click',compareImage);$('inpaintButton').addEventListener('click',openInpaint);
    $('clearView').addEventListener('click',resetPreview);
    $('generateButton').addEventListener('click',generate);
    $('refreshHistory').addEventListener('click',async()=>{await loadHistory();toast('已刷新历史')});
    $('openDirectory').addEventListener('click',openOutputDirectory);
    $('canvasPager').addEventListener('click',()=>{const item=state.activeResult;if(item&&arr(item.images).length>1)showResult(item,(state.activeImage+1)%item.images.length)});
    for(const b of document.querySelectorAll('[data-filter]'))b.addEventListener('click',()=>{state.historyFilter=b.dataset.filter;for(const other of document.querySelectorAll('[data-filter]'))other.classList.toggle('active',other===b);renderHistory()});
    $('closeModal').addEventListener('click',closeModal);$('modalBackdrop').addEventListener('click',e=>{if(e.target===$('modalBackdrop'))closeModal()});
    document.addEventListener('keydown',e=>{
      if(e.key==='Escape'&&state.modal){e.preventDefault();closeModal()}
      if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!state.modal){e.preventDefault();generate()}
      if(e.key==='Tab'&&state.modal){
        const n=[...$('modal').querySelectorAll('button:not(:disabled),input:not(:disabled):not([hidden]),textarea:not(:disabled),select:not(:disabled),a[href]')].filter(v=>v.offsetParent!==null);
        if(n.length){if(e.shiftKey&&document.activeElement===n[0]){e.preventDefault();n[n.length-1].focus()}else if(!e.shiftKey&&document.activeElement===n[n.length-1]){e.preventDefault();n[0].focus()}}
      }
    });
  }
  async function ready(){
    wire();await loadAppearance();renderHistory();renderMaterials();renderStyle();renderDefault();
    await Promise.allSettled([
      reloadCatalog().catch(e=>toast('无法读取分享版卡片库：'+e.message,true,9000)),
      statusCheck(),loadHistory(),updateCheck(),loadRecipe({includeDimensions:true})
    ]);
    startupComfy();
    setInterval(()=>{if(document.visibilityState==='visible')statusCheck()},15000);
    setInterval(()=>updateCheck(),60000);
    setInterval(()=>{if(document.visibilityState==='visible')handoffCheck()},3500);
    handoffCheck();
  }
  ready().catch(e=>toast('初始化失败：'+e.message,true,10000));
})();
