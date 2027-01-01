import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, writeFile, mkdir, stat, lstat, realpath, rename, unlink, copyFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import os from 'node:os';
import { recycleFile } from './lib/recycler.mjs';
import { spawn } from 'node:child_process';
import { randomUUID, createHash } from 'node:crypto';
import { HttpError, normalizeComfyUrl, limitedBuffer, fetchLocal, fetchLocalJson, loadLockedWorkflow, checkCompatibility, validateGeneration, buildGeneration, mergedCatalog, composePrompt, defaultRecipe, validateRecipe, recipeChoices, inpaintAvailability, validateInpaint, buildInpaint, INPAINT_PRESETS } from './lib/workflow.mjs';
import { safeFile, imageType, decodeBase64Image, extractPrompt, LocalState, validateCard, cardsFor, within } from './lib/local-state.mjs';

// Respect an explicitly configured Node environment proxy for the signed public update
// channel, while keeping all ComfyUI / local gallery traffic on loopback.
// Older Node releases may not expose this API; direct HTTPS remains available.
if (typeof http.setGlobalProxyFromEnv === 'function' &&
    (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy)) {
  const bypass=[process.env.NO_PROXY,process.env.no_proxy,'127.0.0.1','localhost','[::1]','::1'].filter(Boolean).join(',');
  try { http.setGlobalProxyFromEnv({...process.env,NO_PROXY:bypass,no_proxy:bypass}); }
  catch { console.warn('Update proxy settings could not be applied; local ComfyUI remains direct.'); }
}

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const EDITION = 'krea2-share';
const MAX_JSON = 2 * 1024 * 1024;
const MAX_IMAGE_JSON = 29 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 48 * 1024 * 1024;
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp','.svg':'image/svg+xml','.ico':'image/x-icon','.woff2':'font/woff2'};
const ACTIVE = new Set(['queued','running']);
const idPattern = /^[0-9a-f-]{36}$/i;
function json(res,status,value) {
  if(res.writableEnded)return;
  const body=Buffer.from(JSON.stringify(value));
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','content-length':body.length});
  res.end(body);
}
function fail(res,status,message) {json(res,status,{ok:false,error:message});}
function sendBytes(req,res,bytes,mime,headers={}) {
  res.writeHead(200,{'content-type':mime,'content-length':bytes.length,'cache-control':'no-store',...headers});
  res.end(req.method==='HEAD'?undefined:bytes);
}
async function readBody(req,max=MAX_JSON) {
  if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw new HttpError(415,'请发送 application/json。');
  const length=Number(req.headers['content-length']);
  if(Number.isFinite(length)&&length>max)throw new HttpError(413,'请求内容过大。');
  const chunks=[];let total=0;
  for await(const chunk of req){
    total+=chunk.length;
    if(total>max){throw new HttpError(413,'请求内容过大。');}
    chunks.push(chunk);
  }
  let data;
  try{data=JSON.parse(Buffer.concat(chunks,total).toString('utf8'));}
  catch{throw new HttpError(400,'无效的 JSON 请求。');}
  if(!data||typeof data!=='object'||Array.isArray(data))throw new HttpError(400,'无效的请求结构。');
  return data;
}
function decodeRoute(raw) {
  try{return decodeURIComponent(raw);}
  catch{throw new HttpError(400,'无效地址。');}
}
function publicJob(job) {
  const end=job.completedAt||Date.now(),start=job.startedAt||null;
  return {id:job.id,prompt:job.prompt,seed:job.seed,width:job.width,height:job.height,status:job.status,
    images:(job.images||[]).map((image,index)=>({url:'/api/image/'+job.id+'/'+index,filename:image.filename})),
    error:job.error||'',createdAt:job.createdAt,favorite:!!job.favorite,warnings:job.warnings||[],recipe:job.recipe||null,
    kind:job.kind||'generate',elapsedMs:start?Math.max(0,end-start):null,waitMs:start?Math.max(0,start-job.createdAt):Math.max(0,end-job.createdAt),
    progress:job.status==='complete'?100:job.stepMax>0&&Number.isFinite(job.stepValue)?Math.min(100,Math.round(job.stepValue/job.stepMax*100)):null,
    currentStep:job.stepValue??null,totalSteps:job.stepMax??job.recipe?.steps??null,secondsPerStep:job.secondsPerStep??null,
    remainingMs:job.stepMax>0&&Number.isFinite(job.secondsPerStep)&&Number.isFinite(job.stepValue)&&ACTIVE.has(job.status)?Math.max(0,Math.round((job.stepMax-job.stepValue)*job.secondsPerStep*1000)):null};
}
function modelError(e) {
  return e instanceof HttpError ? e.message : '无法连接本机 ComfyUI，请启动服务并检查地址。';
}
function displayName(raw,fallback='image.png') {
  if(typeof raw !=='string')return fallback;
  const name=raw.replaceAll('\\','/').split('/').at(-1).replace(/[\x00-\x1f\x7f]/g,'').slice(0,200);
  return name||fallback;
}
function normalizeOutput(item,jobId) {
  if(!item || item.type!=='output' || typeof item.filename!=='string' || typeof item.subfolder!=='string')return null;
  const subfolder=item.subfolder.replaceAll('\\','/').replace(/\/$/,'');
  if(subfolder !== 'Krea2Share' || !item.filename.startsWith('job-'+jobId+'_') || /[\\/:\x00-\x1f]/.test(item.filename)
    || !/\.(png|jpe?g|webp)$/i.test(item.filename) || item.filename.length>250) return null;
  return {filename:item.filename,subfolder,type:'output'};
}
const loopback = x => ['127.0.0.1','::1','::ffff:127.0.0.1'].includes(x);
function sendOriginAllowed(req,port,pathname,galleryPort=null) {
  if(!loopback(req.socket.remoteAddress))return false;
  const hosts=['127.0.0.1:'+port,'localhost:'+port,'[::1]:'+port];
  if(!hosts.includes((req.headers.host||'').toLowerCase()))return false;
  if(!req.headers.origin)return req.headers['sec-fetch-site']!=='cross-site';
  const accepted=hosts.map(h=>'http://'+h);
  if(pathname==='/comfy-workbench/photo-cards/handoff'&&galleryPort)accepted.push('http://127.0.0.1:'+galleryPort,'http://localhost:'+galleryPort);
  return accepted.includes(req.headers.origin);
}
function setHeaders(res) {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
}
async function readApprovedFile(req,res,dir,rel) {
  const file=await safeFile(dir,rel);
  const mime=MIME[path.extname(file).toLowerCase()];
  if(!mime)throw new HttpError(404,'文件不存在。');
  const bytes=await readFile(file);
  sendBytes(req,res,bytes,mime);
}
function assertCatalog(value) {
  if(!value || typeof value!=='object' || value.version!==1 || !value.style || !Array.isArray(value.characters)
    || !Array.isArray(value.outfits)||!Array.isArray(value.samples?.vertical)||!Array.isArray(value.samples?.horizontal))throw new HttpError(500,'分享版素材卡配置无效。');
  return value;
}

export async function createStudio({appRoot=ROOT,dataRoot,port,updaterFactory,recycler=recycleFile}={}) {
  appRoot=path.resolve(appRoot);
  dataRoot=path.resolve(dataRoot || process.env.KREA2_SHARE_DATA_DIR || path.join(process.env.LOCALAPPDATA||os.homedir(),'Krea2ShareWorkbench','user-data'));
  const instanceId=createHash('sha256').update(appRoot+'\0'+dataRoot,'utf8').digest('hex').slice(0,16);
  if(dataRoot===appRoot || within(appRoot,dataRoot))throw new Error('KREA2_SHARE_DATA_DIR must be outside the application folder.');
  const listeningPort=port===undefined?Number(process.env.KREA2_SHARE_PORT || 3819):port;
  if(!Number.isInteger(listeningPort)||listeningPort<0||listeningPort>65535)throw new Error('Invalid KREA2_SHARE_PORT');
  const defaultUrl=normalizeComfyUrl(process.env.KREA2_SHARE_COMFY_URL || 'http://127.0.0.1:8189');
  let version='0.2.0';
  try { const pkg=JSON.parse(await readFile(path.join(appRoot,'package.json'),'utf8')); if(typeof pkg.version==='string')version=pkg.version; } catch {}
  const template=await loadLockedWorkflow(path.join(appRoot,'content','workflow-amd.json'));
  const stock=JSON.parse(await readFile(path.join(appRoot,'content','workflow-nvidia.json'),'utf8'));
  const expectedStock=structuredClone(template);delete expectedStock['12'];expectedStock['10'].inputs.model=['6',0];
  expectedStock['11']={class_type:'VAEDecodeTiled',inputs:{samples:['10',0],vae:['5',0],tile_size:320,overlap:32,temporal_size:64,temporal_overlap:8}};
  const equal=(a,b)=>a===b||(a&&b&&typeof a==='object'&&typeof b==='object'&&Object.keys(a).length===Object.keys(b).length&&Object.keys(a).every(k=>Object.hasOwn(b,k)&&equal(a[k],b[k])));
  if(stock.id!=='krea2-my1-turbo'||!equal(stock.api,expectedStock))throw new Error('Invalid stock NVIDIA graph');
  const graphFor=settings=>settings.gpuProfile==='nvidia'?stock.api:template;
  const state=await new LocalState(dataRoot,defaultUrl).init();
  state.value.settings.comfyUrl=normalizeComfyUrl(state.value.settings.comfyUrl);
  state.value.settings.gpuProfile=['amd','nvidia'].includes(state.value.settings.gpuProfile)?state.value.settings.gpuProfile:(state.value.settings.portableMode===true?'nvidia':'amd');
  state.value.settings.portableMode=state.value.settings.gpuProfile==='nvidia';
  if(!state.value.settings.outputRoot&&process.env.KREA2_SHARE_OUTPUT_ROOT)state.value.settings.outputRoot=process.env.KREA2_SHARE_OUTPUT_ROOT;
  if(!state.value.settings.startPath&&process.env.KREA2_SHARE_START_PATH)state.value.settings.startPath=process.env.KREA2_SHARE_START_PATH;
  state.value.settings.outputRoot=typeof state.value.settings.outputRoot==='string'?state.value.settings.outputRoot:'';
  state.value.settings.startPath=typeof state.value.settings.startPath==='string'?state.value.settings.startPath:'';
  state.value.settings.autoStartComfy=state.value.settings.autoStartComfy===true;
  if(!updaterFactory)({createUpdater:updaterFactory}=await import('./lib/updater.mjs'));
  const updater=await updaterFactory({appRoot,dataRoot});
  const clientId=randomUUID();
  const schemaCache=new Map();
  const inFlight=new Map();
  const lastRefresh=new Map();
  const handoffs=new Map();
  let handoffSeq=0,lastPoll=0;
  let submitChain=Promise.resolve(),submitRequests=0;
  let actualPort=listeningPort;
  let gallery=null;
  async function galleryService(){
    if(!gallery){
      const {createGallery}=await import('./lib/gallery.mjs');
      gallery=await createGallery({appRoot,dataRoot,workbenchPort:actualPort});
    }
    return gallery;
  }
  async function galleryStatus(){
    try{return await (await galleryService()).status();}
    catch{return {installed:false,enabled:false,running:false,url:null,port:null,message:'可选夜幕组件未安装或不可用。'};}
  }
  async function allowedGalleryPort(){
    const g=await galleryStatus();
    return g.enabled&&g.running&&Number.isInteger(g.port)&&g.port>=1&&g.port<=65535?g.port:null;
  }
  const getSettings=()=>({...state.value.settings});
  const getCatalog=async()=>assertCatalog(JSON.parse(await readFile(await updater.catalogPath(),'utf8')));
  const effectiveCatalog=async()=>mergedCatalog(await getCatalog(),state.value.cards,state.value.tombstones);
  const getRecipe=()=>validateRecipe(state.value.recipe||defaultRecipe(template),template);
  const initialDefaults=defaultRecipe(template);
  let lastCpu=null;
  function cpuPercent(){
    const cpus=os.cpus();if(!cpus.length)return null;
    let idle=0,total=0;for(const c of cpus){idle+=c.times.idle;total+=Object.values(c.times).reduce((n,x)=>n+x,0);}
    const prev=lastCpu;lastCpu={idle,total};if(!prev||total<=prev.total)return null;
    return Math.max(0,Math.min(100,Math.round((1-(idle-prev.idle)/(total-prev.total))*1000)/10));
  }
  function hardware(stats=null){
    const device=Array.isArray(stats?.devices)?stats.devices[0]:null;
    const total=Number.isFinite(stats?.system?.ram_total)?stats.system.ram_total:os.totalmem();
    const free=Number.isFinite(stats?.system?.ram_free)?stats.system.ram_free:os.freemem();
    const vramTotal=Number.isFinite(device?.vram_total)?device.vram_total:null;
    const vramFree=Number.isFinite(device?.vram_free)?device.vram_free:null;
    return {cpuPercent:cpuPercent(),ramUsed:Math.max(0,total-free),ramTotal:total,vramUsed:vramTotal!==null&&vramFree!==null?Math.max(0,vramTotal-vramFree):null,
      vramTotal,device:typeof device?.name==='string'?device.name:null};
  }
  let progressSocket=null,progressOrigin='',activePromptId=null,activeNodeId=null,lastSocketAttempt=0;
  function closeProgress(){if(progressSocket){try{progressSocket.close();}catch{}progressSocket=null;}progressOrigin='';activePromptId=null;activeNodeId=null;}
  function ensureProgress(url){
    if(typeof WebSocket!=='function')return;
    if(progressSocket&&progressOrigin===url&&(progressSocket.readyState===0||progressSocket.readyState===1))return;
    if(Date.now()-lastSocketAttempt<3000&&progressOrigin===url)return;
    closeProgress();lastSocketAttempt=Date.now();progressOrigin=url;
    try{
      const wsUrl=new URL('/ws',url);wsUrl.protocol=wsUrl.protocol==='https:'?'wss:':'ws:';wsUrl.searchParams.set('clientId',clientId);
      const socket=new WebSocket(wsUrl);progressSocket=socket;
      socket.addEventListener('error',()=>{if(progressSocket===socket){progressSocket=null;}});
      socket.addEventListener('close',()=>{if(progressSocket===socket)progressSocket=null;});
      socket.addEventListener('message',event=>{
        if(progressSocket!==socket||typeof event.data!=='string'||event.data.length>200000)return;
        let message;try{message=JSON.parse(event.data);}catch{return;}
        const d=message.data;if(!d||typeof d!=='object')return;
        if(message.type==='execution_start'||message.type==='executing'){
          if(typeof d.prompt_id==='string')activePromptId=d.prompt_id;
          if(message.type==='executing')activeNodeId=d.node;
        }
        const id=typeof d.prompt_id==='string'?d.prompt_id:activePromptId;
        const job=state.value.jobs.find(j=>j.promptId===id&&j.comfyUrl===url&&ACTIVE.has(j.status));if(!job)return;
        if(message.type==='execution_start'||message.type==='executing'||message.type==='progress'){
          job.status='running';job.startedAt=job.startedAt||Date.now();
        }
        if(message.type==='progress'&&String(d.node??activeNodeId)===(job.kind==='inpaint'?'2010':'10')&&Number.isFinite(d.value)&&Number.isFinite(d.max)&&d.max>0&&d.value>=0&&d.value<=d.max){
          const now=Date.now();
          if(job.stepMax===d.max&&Number.isFinite(job.stepValue)&&d.value>job.stepValue&&job.stepAt){
            const observed=(now-job.stepAt)/1000/(d.value-job.stepValue);
            if(observed>0)job.secondsPerStep=job.secondsPerStep?job.secondsPerStep*.65+observed*.35:observed;
          }
          if(job.stepValue!==d.value||job.stepMax!==d.max)job.stepAt=now;
          job.stepValue=d.value;job.stepMax=d.max;
        }
        if(message.type==='executing'&&d.node===null){activePromptId=null;activeNodeId=null;}
      });
    }catch{progressSocket=null;}
  }
  async function getSchema(url,refresh=false) {
    const now=Date.now(), entry=schemaCache.get(url);
    if(!refresh&&entry&&entry.expiresAt>now)return entry.value;
    const value=await fetchLocalJson(url,'/object_info',{timeout:15000});
    schemaCache.clear();
    schemaCache.set(url,{value,expiresAt:Date.now()+20000});
    return value;
  }
  function ownCounts(){
    const ownRunning=state.value.jobs.filter(j=>j.status==='running').length,ownPending=state.value.jobs.filter(j=>j.status==='queued').length;
    return {ownRunning,ownPending:ownPending+submitRequests,ownActive:ownRunning+ownPending+submitRequests};
  }
  async function status() {
    const settings=getSettings();
    try{
      const [schema,queue,stats]=await Promise.all([getSchema(settings.comfyUrl),fetchLocalJson(settings.comfyUrl,'/queue',{timeout:5000}),fetchLocalJson(settings.comfyUrl,'/system_stats',{timeout:5000}).catch(()=>null)]);
      const c=checkCompatibility(graphFor(settings),schema,false,getRecipe());
      const metrics=hardware(stats);
      const recommendedGpuProfile=/nvidia|geforce|quadro|tesla/i.test(metrics.device||'')?'nvidia':/amd|radeon|hip|rocm/i.test(metrics.device||'')?'amd':null;
      await Promise.allSettled(state.value.jobs.filter(j=>ACTIVE.has(j.status)).slice(0,8).map(refreshJob));
      return {ok:true,edition:EDITION,version,connected:true,comfyUrl:settings.comfyUrl,portableMode:settings.portableMode,gpuProfile:settings.gpuProfile,
        portableRequired:c.portableRequired,ready:c.ready,missingModels:c.missingModels,warnings:c.warnings,metrics,recommendedGpuProfile,...ownCounts(),
        queue:{running:Array.isArray(queue.queue_running)?queue.queue_running.length:0,pending:Array.isArray(queue.queue_pending)?queue.queue_pending.length:0}};
    }catch(e){
      return {ok:true,edition:EDITION,version,connected:false,comfyUrl:settings.comfyUrl,portableMode:settings.portableMode,gpuProfile:settings.gpuProfile,
        portableRequired:false,ready:false,missingModels:[],warnings:[modelError(e)],metrics:hardware(),recommendedGpuProfile:null,...ownCounts(),queue:{running:0,pending:0}};
    }
  }
  async function refreshJob(job) {
    if(!ACTIVE.has(job.status)||!job.promptId)return;
    if(inFlight.has(job.id))return inFlight.get(job.id);
    if(Date.now()-(lastRefresh.get(job.id)||0)<1000)return;
    lastRefresh.set(job.id,Date.now());
    const operation=(async()=>{
      try {
        const history=await fetchLocalJson(job.comfyUrl,'/history/'+encodeURIComponent(job.promptId),{timeout:8000});
        const entry=Object.hasOwn(history,job.promptId)?history[job.promptId]:null;
        if(entry){
          const messages=Array.isArray(entry.status?.messages)?entry.status.messages:[];
          for(const row of messages){
            if(Array.isArray(row)&&Number.isFinite(row[1]?.timestamp)){
              if(row[0]==='execution_start')job.startedAt=row[1].timestamp;
              if(['execution_success','execution_error','execution_interrupted'].includes(row[0]))job.completedAt=row[1].timestamp;
            }
          }
          const images=Array.isArray(entry.outputs?.['18']?.images)?entry.outputs['18'].images.map(x=>normalizeOutput(x,job.id)).filter(Boolean):[];
          if(entry.status?.status_str==='error'||entry.status?.status_str==='failed'){
            job.status='error';job.completedAt=job.completedAt||Date.now();job.error='ComfyUI 执行失败，请检查本机控制台。';
          }else if(entry.status?.completed===true||entry.status?.status_str==='success'){
            job.status=images.length?'complete':'error';job.images=images;job.completedAt=job.completedAt||Date.now();
            if(!images.length)job.error='任务已结束，但没有返回本工作台可读取的图片。';
          }else {job.status='running';}
          await state.persist();
        }else{
          const queue=await fetchLocalJson(job.comfyUrl,'/queue',{timeout:5000});
          const found=(list)=>Array.isArray(list)&&list.some(x=>Array.isArray(x)&&x[1]===job.promptId);
          const next=found(queue.queue_running)?'running':found(queue.queue_pending)?'queued':null;
          if(next){if(next==='running'){job.startedAt=job.startedAt||Date.now();ensureProgress(job.comfyUrl);}if(next!==job.status){job.status=next;await state.persist();}}
          else if(!next&&Date.now()-job.createdAt>120000){
            job.status='error';job.completedAt=Date.now();job.error='任务不在队列或历史中，可能已取消或 ComfyUI 已重启。';await state.persist();
          }
        }
      }catch(e){ /* Connection failure is transient. Do not resubmit or guess completion. */ }
    })();
    inFlight.set(job.id,operation);
    try{await operation;}finally{inFlight.delete(job.id);if(!ACTIVE.has(job.status))lastRefresh.delete(job.id);}
  }
  async function generateNow(params,requestedRecipe) {
    const settings=getSettings();
    if(state.value.jobs.filter(j=>ACTIVE.has(j.status)).length+params.batch>32)throw new HttpError(429,'待处理任务过多，请等待后再提交。');
    let compatible,recipe;
    try{
      const schema=await getSchema(settings.comfyUrl,true);
      recipe=validateRecipe(requestedRecipe||getRecipe(),template,schema);
      compatible=checkCompatibility(graphFor(settings),schema,false,recipe);
    }
    catch(e){if(e instanceof HttpError)throw e;throw new HttpError(502,modelError(e));}
    ensureProgress(settings.comfyUrl);
    if(!compatible.ready)throw new HttpError(409,[...compatible.missingModels,...compatible.warnings].join('；') || '请先检查模型及兼容模式。');
    const jobs=[];
    for(let i=0;i<params.batch;i++){
      const id=randomUUID(), seed=params.seed+i;
      const job={id,prompt:params.prompt,seed,width:params.width,height:params.height,status:'queued',images:[],error:'',
        createdAt:Date.now(),favorite:false,comfyUrl:settings.comfyUrl,outputRoot:settings.outputRoot||'',recipe:{...recipe,width:params.width,height:params.height,seed,batch:params.batch},warnings:compatible.warnings,promptId:null,kind:'generate'};
      state.value.jobs.unshift(job);jobs.push(job);
      // Persist before submission so a restart never automatically replays a request.
      await state.persist();
      try{
        const prompt=buildGeneration(compatible,{...params,seed},id);
        const reply=await fetchLocalJson(settings.comfyUrl,'/prompt',{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({prompt,client_id:clientId}),timeout:15000,maxBytes:4*1024*1024});
        if(typeof reply.prompt_id!=='string'||reply.prompt_id.length>160||!reply.prompt_id)throw new Error('Missing prompt id');
        job.promptId=reply.prompt_id;
      }catch(e){
        job.status='error';job.completedAt=Date.now();
        job.error=e instanceof HttpError?e.message:'提交状态未确认，请检查 ComfyUI 队列；本工作台不会自动重发。';
      }
      await state.persist();
    }
    return {ok:true,jobs:jobs.map(publicJob)};
  }
  function pruneHandoffs() {
    const cutoff=Date.now()-10*60*1000;
    for(const [id,item] of handoffs)if(item.createdAt<cutoff)handoffs.delete(id);
    let size=[...handoffs.values()].reduce((n,x)=>n+x.bytes.length,0);
    while(handoffs.size>16||size>64*1024*1024){const id=handoffs.keys().next().value;size-=handoffs.get(id).bytes.length;handoffs.delete(id);}
  }
  const handoffPublic=item=>({id:item.id,token:item.id,seq:item.seq,mode:item.mode,filename:item.filename,url:'/api/handoff-image/'+item.id,
    prompt:item.prompt,stylePrefix:item.stylePrefix||'',matchedCharacter:item.matchedCharacter||null,
    matchedPreset:item.matchedPreset||null,createdAt:item.createdAt});
  async function receiveHandoff(body) {
    let bytes,type,filename;
    if(typeof body.pngBase64==='string'||typeof body.imageBase64==='string'){
      type=decodeBase64Image(body.pngBase64||body.imageBase64);bytes=type.bytes;
      filename=displayName(body.filename,'imported'+type.ext);
    }else if(typeof body.cinemaUrl==='string'){
      // Only a user-selected Nightfall item; not a generic URL downloader.
      let u;
      try{u=new URL(body.cinemaUrl);}catch{throw new HttpError(400,'无效的夜幕图片地址。');}
      const galleryPort=await allowedGalleryPort();
      if(!galleryPort||!['http://127.0.0.1:'+galleryPort,'http://localhost:'+galleryPort].includes(u.origin)||u.username||u.password||u.hash||!['','?download=1'].includes(u.search)
        || !/^\/(?:media|thumb)\/[0-9a-f]{32}$/i.test(u.pathname))throw new HttpError(400,'仅支持夜幕私人影院本机图片拖放。');
      const r=await fetchLocal('http://127.0.0.1:'+galleryPort,u.pathname,{timeout:12000});
      if(!r.ok)throw new HttpError(502,'无法读取夜幕中选择的图片。');
      bytes=await limitedBuffer(r,20*1024*1024);type=imageType(bytes);
      if(!type)throw new HttpError(400,'仅支持 PNG、JPEG 和 WebP 图片。');
      filename=displayName(body.filename,'nightfall'+type.ext);
    }else throw new HttpError(400,'请提供要导入的图片。');
    const id=randomUUID();
    const originalPrompt=extractPrompt(bytes);
    let prompt=originalPrompt, stylePrefix='', matchedCharacter=null, matchedPreset=null;
    // Only exact known identity blocks from the three approved character cards
    // are removed. Unrecognized/ambiguous text is kept for explicit user editing.
    if(prompt && body.mode==='bgcard'){
      const cat=await getCatalog();
      for(const character of cat.characters){
        for(const phrase of new Set([character.prompt,character.identity_zh,character.identity_en])){
          if(typeof phrase==='string'&&phrase.length>=24&&prompt.includes(phrase)){
            prompt=prompt.split(phrase).join('\n');
            matchedCharacter=matchedCharacter||{id:character.id,name:character.name};
          }
        }
      }
      for(const sample of [...cat.samples.vertical,...cat.samples.horizontal]){
        if(typeof sample.prompt==='string'&&sample.prompt.length>=24&&originalPrompt.includes(sample.prompt)){
          matchedPreset={id:sample.id,name:sample.name,seed:sample.seed,orientation:sample.orientation};
          break;
        }
      }
      for(const sample of [...cat.samples.vertical,...cat.samples.horizontal]){
        const phrase=sample.stylePrefix;
        if(typeof phrase==='string'&&phrase.length>=20&&prompt.includes(phrase)){
          stylePrefix=phrase;prompt=prompt.split(phrase).join('\n');break;
        }
      }
      prompt=prompt.replace(/画面主角是一位二次元清秀美少女。/g,'').split(/\r?\n/).map(x=>x.trim().replace(/^[，,;；]+|[，,;；]+$/g,'')).filter(Boolean).join('\n');
    }
    const item={id,seq:++handoffSeq,mode:body.mode==='bgcard'?'bgcard':'import',filename,bytes,mime:type.mime,ext:type.ext,
      prompt,stylePrefix,matchedCharacter,matchedPreset,createdAt:Date.now()};
    handoffs.set(id,item);pruneHandoffs();
    return {ok:true,...handoffPublic(item),deliveredToOpenWindow:Date.now()-lastPoll<3500,
      openUrl:'http://127.0.0.1:'+actualPort+'/?handoff='+encodeURIComponent(id)};
  }
  async function saveCard(body) {
    const kind=body.kind,orientation=body.orientation==='horizontal'?'horizontal':'vertical';
    const list=cardsFor(state.value,kind,orientation);
    const official=cardsFor({cards:await getCatalog()},kind,orientation);
    const existing=body.card?.id&&(list.find(x=>x.id===body.card.id)||official.find(x=>x.id===body.card.id));
    let proposed={...existing,...body.card};
    if(kind==='character'&&existing&&typeof body.card?.prompt==='string'&&body.card.prompt!==existing.prompt&&!Object.hasOwn(body.card,'identity_zh'))proposed.identity_zh=body.card.prompt;
    const {card,thumbnail}=validateCard({...body,kind,orientation,card:proposed});
    if(list.length>=1000&&!list.some(x=>x.id===card.id))throw new HttpError(400,'本地自定义卡片数量已达上限。');
    if(thumbnail){
      if(thumbnail.startsWith('data:')){
        const image=decodeBase64Image(thumbnail,2*1024*1024);
        const name=randomUUID()+image.ext;
        const dir=path.join(dataRoot,'card-images');await mkdir(dir,{recursive:true});
        await writeFile(path.join(dir,name),image.bytes,{flag:'wx'});
        card.thumbnail='/api/card-image/'+name;
      }else if(thumbnail.startsWith('/api/handoff-image/')){
        pruneHandoffs();
        const item=handoffs.get(thumbnail.slice('/api/handoff-image/'.length));
        if(!item)throw new HttpError(400,'导入图片已过期，请重新导入。');
        const name=randomUUID()+item.ext;
        const dir=path.join(dataRoot,'card-images');await mkdir(dir,{recursive:true});
        await writeFile(path.join(dir,name),item.bytes,{flag:'wx'});
        card.thumbnail='/api/card-image/'+name;
      }else if(thumbnail.startsWith('/api/image/')){
        const m=thumbnail.match(/^\/api\/image\/([0-9a-f-]{36})\/(\d+)$/i);
        const job=m&&state.value.jobs.find(j=>j.id===m[1]);
        const output=job&&job.images?.[Number(m[2])];
        if(!output||!normalizeOutput(output,job.id))throw new HttpError(400,'未知的本工作台生成图片。');
        const response=await fetchLocal(job.comfyUrl,'/view?'+new URLSearchParams(output),{timeout:15000});
        if(!response.ok)throw new HttpError(400,'原图暂不可用。');
        const bytes=await limitedBuffer(response,20*1024*1024), type=imageType(bytes);
        if(!type)throw new HttpError(400,'图片格式不支持。');
        const name=randomUUID()+type.ext,dir=path.join(dataRoot,'card-images');
        await mkdir(dir,{recursive:true});await writeFile(path.join(dir,name),bytes,{flag:'wx'});
        card.thumbnail='/api/card-image/'+name;
      }else if(thumbnail.startsWith('/content/assets/')){
        await safeFile(await updater.assetRoot(),thumbnail.slice('/content/assets/'.length));card.thumbnail=thumbnail;
      }else if(thumbnail.startsWith('/api/card-image/')){
        const all=[...state.value.cards.characters,...state.value.cards.outfits,...state.value.cards.samples.vertical,...state.value.cards.samples.horizontal];
        if(all.some(c=>c.thumbnail===thumbnail))card.thumbnail=thumbnail;
        else throw new HttpError(400,'未知缩略图。');
      }else throw new HttpError(400,'只支持本地卡片缩略图。');
    }
    const index=list.findIndex(x=>x.id===card.id);
    if(index>=0)list[index]=card;else list.push(card);
    const hidden=cardsFor({cards:state.value.tombstones},kind,orientation),hiddenIndex=hidden.indexOf(card.id);
    if(hiddenIndex>=0)hidden.splice(hiddenIndex,1);
    await state.persist();
    return {ok:true,card:{...card,builtIn:official.some(c=>c.id===card.id),edited:official.some(c=>c.id===card.id)}};
  }
  async function configuredPath(value,kind) {
    if(value==='')return '';
    if(typeof value!=='string'||value.length>1000||!path.isAbsolute(value)||/^[\\/]{2}/.test(value)||/[\x00-\x1f]/.test(value))throw new HttpError(400,'请填写本机绝对路径。');
    let resolved,info;
    try{resolved=await realpath(value);info=await stat(resolved);}catch{throw new HttpError(400,'指定的本机路径不存在。');}
    if(/^[\\/]{2}/.test(resolved))throw new HttpError(400,'不支持网络共享路径。');
    if(kind==='dir'&&!info.isDirectory())throw new HttpError(400,'请填写本机文件夹路径。');
    if(kind==='start'&&(!info.isFile()||!/[.](exe|bat|cmd)$/i.test(resolved)))throw new HttpError(400,'只支持本机 .exe、.bat、.cmd 启动文件。');
    // Batch paths are passed as one quoted literal. Disallow shell metacharacters and expansions.
    if(kind==='start'&&/[.](bat|cmd)$/i.test(resolved)&&/[%!&|<>^"'\r\n()]/.test(resolved))throw new HttpError(400,'批处理文件路径包含不安全的命令行字符，请移至普通目录。');
    return resolved;
  }
  async function connected(url){
    try{const x=await fetchLocalJson(url,'/system_stats',{timeout:2200});return !!x.system&&Array.isArray(x.devices);}catch{return false;}
  }
  async function detectComfy(){
    const urls=[...new Set([getSettings().comfyUrl,'http://127.0.0.1:8188','http://127.0.0.1:8189'])];
    return {ok:true,choices:await Promise.all(urls.map(async comfyUrl=>({comfyUrl,connected:await connected(comfyUrl)})))};
  }
  let startBusy=false,lastStart=0;
  async function startComfy(body){
    if(body?.confirm!==true)throw new HttpError(400,'请确认启动本机 ComfyUI。');
    if(startBusy||Date.now()-lastStart<15000)throw new HttpError(409,'刚刚已请求启动，请等待后重新检查连接。');
    startBusy=true;
    try{
      const setting=getSettings();
      const available=(await detectComfy()).choices.find(x=>x.connected);
      if(available)return {ok:true,alreadyRunning:true,started:false,comfyUrl:available.comfyUrl};
      if(process.platform!=='win32')throw new HttpError(400,'本机一键启动目前仅支持 Windows，请手动启动 ComfyUI。');
      const file=await configuredPath(setting.startPath,'start');
      if(!file)throw new HttpError(400,'请先在设置中指定自己的 ComfyUI 启动文件。');
      let child;
      const options={cwd:path.dirname(file),detached:true,stdio:'ignore',windowsHide:true,shell:false};
      if(/[.]exe$/i.test(file))child=spawn(file,[],options);
      else child=spawn(process.env.ComSpec||'C:\\Windows\\System32\\cmd.exe',['/d','/s','/c','""'+file+'""'],{...options,windowsVerbatimArguments:true});
      await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);}).catch(()=>{throw new HttpError(502,'无法启动指定的本机程序。');});
      child.unref();lastStart=Date.now();
      return {ok:true,alreadyRunning:false,started:true};
    }finally{startBusy=false;}
  }
  async function recipeInfo(){
    const recipe=getRecipe(),settings=getSettings();
    try{
      const schema=await getSchema(settings.comfyUrl);
      const c=checkCompatibility(graphFor(settings),schema,false,recipe);
      return {ok:true,recipe,defaults:initialDefaults,choices:recipeChoices(schema),ready:c.ready,
        warnings:[...c.missingModels,...c.warnings,'LoRA 须与 Krea2 架构匹配；本机 LoRA 名称列表不代表风格或模型结构兼容认证。']};
    }catch(e){return {ok:true,recipe,defaults:initialDefaults,choices:{unet:[],clip:[],vae:[],loras:[],samplers:[],schedulers:[]},ready:false,warnings:[modelError(e)]};}
  }
  async function checkedRecipe(raw){
    const schema=await getSchema(getSettings().comfyUrl,true).catch(()=>{throw new HttpError(409,'请先连接本机 ComfyUI，才能验证配方中的模型。');});
    const recipe=validateRecipe(raw,template,schema);
    if(recipe.styleThumbnail)decodeBase64Image(recipe.styleThumbnail,1024*1024);
    return recipe;
  }
  async function saveRecipePreset(body){
    const id=body.id||'recipe-'+randomUUID();
    if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(id)||typeof body.name!=='string'||!body.name.trim()||body.name.length>100)throw new HttpError(400,'配方名称或编号无效。');
    const recipe=await checkedRecipe(body.recipe);
    const item={id,name:body.name.trim(),description:typeof body.description==='string'?body.description.slice(0,600):'',recipe,thumbnail:recipe.styleThumbnail||''};
    const index=state.value.recipes.findIndex(x=>x.id===id);
    if(index<0){if(state.value.recipes.length>=100)throw new HttpError(400,'最多保存 100 份本地配方。');state.value.recipes.push(item);}
    else state.value.recipes[index]=item;
    await state.persist();return {ok:true,item};
  }
  async function cardManagement(){
    const official=await getCatalog(),hiddenCards=[];
    for(const [kind,orientation] of [['character','vertical'],['outfit','vertical'],['sample','vertical'],['sample','horizontal']]){
      const ids=cardsFor({cards:state.value.tombstones},kind,orientation),o=cardsFor({cards:official},kind,orientation),l=cardsFor(state.value,kind,orientation);
      for(const id of ids){const c=l.find(x=>x.id===id)||o.find(x=>x.id===id);hiddenCards.push({id,kind,orientation,name:c?.name||id,builtIn:o.some(x=>x.id===id)});}
    }
    return {ok:true,...state.value.cards,tombstones:state.value.tombstones,hiddenCards};
  }
  async function changeCard(body,reset=false){
    const {kind,id}=body,orientation=body.orientation==='horizontal'?'horizontal':'vertical';
    if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,100}$/.test(id))throw new HttpError(400,'无效卡片编号。');
    const official=cardsFor({cards:await getCatalog()},kind,orientation);
    const local=cardsFor(state.value,kind,orientation),hidden=cardsFor({cards:state.value.tombstones},kind,orientation);
    const present=official.some(x=>x.id===id)||local.some(x=>x.id===id);
    if(!present&&!hidden.includes(id))throw new HttpError(404,'卡片不存在。');
    if(reset){
      if(official.some(x=>x.id===id)){const i=local.findIndex(x=>x.id===id);if(i>=0)local.splice(i,1);}
      const j=hidden.indexOf(id);if(j>=0)hidden.splice(j,1);
    }else if(!hidden.includes(id))hidden.push(id);
    await state.persist();return {ok:true};
  }

  function ownedRecord(body){
    const job=state.value.jobs.find(j=>j.id===body.id);
    if(!job||job.status!=='complete')throw new HttpError(404,'找不到已完成的本工作台作品。');
    const index=body.index??0;
    if(!Number.isInteger(index)||index<0||index>=job.images.length)throw new HttpError(404,'图片不存在。');
    const image=job.images[index];
    if(!normalizeOutput(image,job.id))throw new HttpError(404,'不是本工作台记录的图片。');
    return {job,image,index};
  }
  async function readOwned(job,image){
    if(!normalizeOutput(image,job.id))throw new HttpError(404,'不是本工作台记录的图片。');
    const reply=await fetchLocal(job.comfyUrl,'/view?'+new URLSearchParams(image),{timeout:15000});
    if(!reply.ok)throw new HttpError(404,'原图暂不可用。');
    const bytes=await limitedBuffer(reply,MAX_OUTPUT_BYTES),type=imageType(bytes);
    if(!type)throw new HttpError(502,'原图格式不支持。');
    return {bytes,type};
  }
  async function resolveOwnedFile(job,image){
    if(!normalizeOutput(image,job.id))throw new HttpError(404,'不是本工作台记录的图片。');
    const setting=getSettings();
    const configured=setting.outputRoot||job.outputRoot;
    if(!configured)throw new HttpError(409,'请先在设置中填写当前 ComfyUI 的本机输出目录。');
    if(job.comfyUrl!==setting.comfyUrl&&!job.outputRoot)throw new HttpError(409,'该作品来自不同 ComfyUI 实例，请先切换回原服务。');
    const root=await configuredPath(job.outputRoot||configured,'dir');
    const rel=image.subfolder.replaceAll('\\','/')+'/'+image.filename;
    const actual=await safeFile(root,rel);
    const expected=path.resolve(root,...rel.split('/'));
    const info=await lstat(expected);
    if(info.isSymbolicLink()||!info.isFile()||path.resolve(actual)!==expected)throw new HttpError(403,'作品路径不是本机输出目录中的普通文件。');
    return actual;
  }
  async function openDirectory(body){
    const {job,image}=ownedRecord(body);
    const file=await resolveOwnedFile(job,image);
    if(process.platform!=='win32')throw new HttpError(400,'目前仅支持 Windows 资源管理器。');
    // Use the directory as one argument; no command interpreter or arbitrary executable.
    const child=spawn('explorer.exe',[path.dirname(file)],{stdio:'ignore',detached:true,shell:false,windowsHide:false});
    await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);}).catch(()=>{throw new HttpError(502,'无法打开作品目录。');});
    child.unref();return {ok:true};
  }
  async function trashCopy(job,file,reason){
    const root=path.join(dataRoot,'trash');await mkdir(root,{recursive:true});
    const name=Date.now()+'-'+reason+'-'+job.id+'-'+randomUUID()+path.extname(file);
    const dest=path.join(root,name);
    await copyFile(file,dest,fsConstants.COPYFILE_EXCL);
    return dest;
  }
  const deleting=new Set();
  async function deleteHistory(body){
    if(body.confirm!==true||typeof body.deleteFiles!=='boolean')throw new HttpError(400,'请明确确认删除范围。');
    const job=state.value.jobs.find(j=>j.id===body.id);
    if(!job)throw new HttpError(404,'任务不存在。');
    if(ACTIVE.has(job.status))throw new HttpError(409,'任务尚在执行，不能删除记录。');
    if(deleting.has(job.id))throw new HttpError(409,'正在回收作品，请稍候。');
    deleting.add(job.id);
    try{
      let recycled=0;
      if(body.deleteFiles&&job.images?.length){
        // Preflight every recorded image before making any change. Deduplicate exact paths.
        const files=[...new Set(await Promise.all(job.images.map(image=>resolveOwnedFile(job,image))))];
        for(const file of files){
          try{await recycler(file);recycled++;}
          catch{throw new HttpError(502,'Windows 回收站仅确认 '+recycled+'/'+files.length+' 张图片；本条记录已保留。请检查回收站和原目录，不会永久删除或自动重试。');}
        }
      }
      state.value.jobs.splice(state.value.jobs.indexOf(job),1);
      try{await state.persist();}catch(e){state.value.jobs.push(job);throw new HttpError(502,'回收已完成，但记录保存失败，记录仍保留。');}
      return {ok:true,deletedFiles:body.deleteFiles,recycled};
    }finally{deleting.delete(job.id);}
  }
  async function subtitle(body){
    if(body.confirm!==true)throw new HttpError(400,'请确认将字幕写入原作品。');
    const {job,image}=ownedRecord(body),file=await resolveOwnedFile(job,image);
    const data=decodeBase64Image(body.imageDataUrl,30*1024*1024);
    if(data.ext.toLowerCase()!==path.extname(file).toLowerCase()&&!(data.ext==='.jpg'&&path.extname(file).toLowerCase()==='.jpeg'))throw new HttpError(400,'字幕图像格式必须与原作品一致。');
    const backup=await trashCopy(job,file,'subtitle-original');
    const temp=path.join(path.dirname(file),'.subtitle-'+randomUUID()+path.extname(file));
    try{await writeFile(temp,data.bytes,{flag:'wx'});await rename(temp,file);}catch{
      await unlink(temp).catch(()=>{});throw new HttpError(502,'无法写入字幕，原图备份仍保留。');
    }
    job.subtitledAt=Date.now();await state.persist();
    return {ok:true,image:{url:'/api/image/'+job.id+'/'+(body.index??0)+'?rev='+job.subtitledAt,filename:image.filename}};
  }
  async function getInpaintPresets(){
    const settings=getSettings();
    try{
      const schema=await getSchema(settings.comfyUrl);
      return {ok:true,...inpaintAvailability(schema,checkCompatibility(graphFor(settings),schema,false,getRecipe()))};
    }catch(e){return {ok:true,available:false,missingNodes:[],warnings:[modelError(e)],presets:INPAINT_PRESETS};}
  }
  async function uploadInpaintImage(url,bytes,extension,tag,suffix){
    const filename='krea2share-'+tag+'-'+suffix+extension;
    const form=new FormData();form.set('image',new Blob([bytes],{type:imageType(bytes).mime}),filename);
    form.set('type','input');form.set('subfolder','Krea2ShareInpaint');form.set('overwrite','false');
    const reply=await fetchLocalJson(url,'/upload/image',{method:'POST',body:form,timeout:20000,maxBytes:1024*1024});
    if(reply.name!==filename||reply.type!=='input'||String(reply.subfolder).replaceAll('\\','/')!=='Krea2ShareInpaint')throw new HttpError(502,'局绘临时图片上传结果异常。');
    return 'Krea2ShareInpaint/'+filename;
  }
  async function inpaintNow(body){
    const {job:source,image}=ownedRecord(body),settings=getSettings();
    if(source.comfyUrl!==settings.comfyUrl)throw new HttpError(409,'请先连接作品所属的 ComfyUI 服务。');
    if(state.value.jobs.filter(j=>ACTIVE.has(j.status)).length>=32)throw new HttpError(429,'待处理任务过多。');
    const params=validateInpaint(body),mask=decodeBase64Image(body.maskDataUrl,20*1024*1024);
    if(mask.ext!=='.png')throw new HttpError(400,'遮罩必须为 PNG。');
    const original=await readOwned(source,image);
    const size=(b)=>imageType(b)?.ext==='.png'&&b.length>=24?[b.readUInt32BE(16),b.readUInt32BE(20)]:null;
    const srcSize=size(original.bytes),maskSize=size(mask.bytes);
    if(srcSize&&maskSize&&(srcSize[0]!==maskSize[0]||srcSize[1]!==maskSize[1]))throw new HttpError(400,'遮罩尺寸必须与原图一致。');
    const schema=await getSchema(settings.comfyUrl,true);
    const recipe=validateRecipe(source.recipe||getRecipe(),template,schema);
    const compatible=checkCompatibility(graphFor(settings),schema,false,recipe),availability=inpaintAvailability(schema,compatible);
    if(!availability.available)throw new HttpError(409,'局绘依赖缺失：'+[...availability.missingNodes,...availability.warnings].join('；'));
    const id=randomUUID(),job={id,prompt:params.prompt,seed:params.seed,width:source.width,height:source.height,status:'queued',images:[],error:'',
      createdAt:Date.now(),favorite:false,comfyUrl:settings.comfyUrl,outputRoot:settings.outputRoot||'',recipe:{...recipe,steps:params.steps,cfg:1,sampler:'euler',scheduler:'simple',denoise:params.denoise,seed:params.seed,batch:1},warnings:compatible.warnings,promptId:null,kind:'inpaint'};
    state.value.jobs.unshift(job);await state.persist();
    ensureProgress(settings.comfyUrl);
    try{
      const srcName=await uploadInpaintImage(settings.comfyUrl,original.bytes,original.type.ext,id,'src'),maskName=await uploadInpaintImage(settings.comfyUrl,mask.bytes,'.png',id,'mask');
      const prompt=buildInpaint(compatible,schema,params,id,srcName,maskName);
      const reply=await fetchLocalJson(settings.comfyUrl,'/prompt',{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({prompt,client_id:clientId}),timeout:15000,maxBytes:4*1024*1024});
      if(typeof reply.prompt_id!=='string'||reply.prompt_id.length>160||!reply.prompt_id)throw new Error('Missing prompt id');
      job.promptId=reply.prompt_id;
    }catch(e){job.status='error';job.completedAt=Date.now();job.error=e instanceof HttpError?e.message:'局绘提交状态未确认，请检查 ComfyUI 队列，本地不会自动重发。';}
    await state.persist();return {ok:true,jobs:[publicJob(job)]};
  }

  function validateAppearance(raw){
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new HttpError(400,'外观配置格式错误。');
    const a={};
    for(const key of ['accent','accent2','panel','bg'])if(Object.hasOwn(raw,key)){
      if(typeof raw[key]!=='string'||!/^#[0-9a-fA-F]{6}$/.test(raw[key]))throw new HttpError(400,'无效主题颜色。');
      a[key]=raw[key].toLowerCase();
    }
    if(Object.hasOwn(raw,'name')){
      if(typeof raw.name!=='string'||raw.name.length>100)throw new HttpError(400,'主题名称过长。');a.name=raw.name;
    }
    if(Object.hasOwn(raw,'opacity')){
      if(typeof raw.opacity!=='number'||!Number.isFinite(raw.opacity)||raw.opacity<.1||raw.opacity>.9)throw new HttpError(400,'背景可见度须在 10%–90% 之间。');
      a.opacity=raw.opacity;
    }
    if(Object.hasOwn(raw,'background')){
      if(typeof raw.background!=='string'||(raw.background&&!raw.background.startsWith('data:image/')))throw new HttpError(400,'背景须为本机 PNG、JPEG 或 WebP 图片。');
      if(raw.background){const image=decodeBase64Image(raw.background,4*1024*1024);a.background='data:'+image.mime+';base64,'+image.bytes.toString('base64');}
      else a.background='';
    }
    return a;
  }
  const appearanceFile=path.join(dataRoot,'appearance.json');
  async function getAppearance(){
    try{return validateAppearance(JSON.parse(await readFile(appearanceFile,'utf8')));}
    catch(error){if(error.code==='ENOENT')return {};throw new HttpError(409,'已有外观配置无法读取，请在个性外观设置中重新保存。');}
  }
  let appearanceWrite=Promise.resolve();
  async function saveAppearance(raw){
    const a=validateAppearance(raw);
    const bytes=JSON.stringify(a,null,2)+'\n';
    const operation=appearanceWrite.catch(()=>{}).then(async()=>{
      await mkdir(dataRoot,{recursive:true});
      const temp=path.join(dataRoot,'.appearance-'+randomUUID()+'.tmp');
      await writeFile(temp,bytes,{flag:'wx',encoding:'utf8'});await rename(temp,appearanceFile);
    });
    appearanceWrite=operation;await operation;return a;
  }

  async function handle(req,res) {
    setHeaders(res);
    let url;
    try{url=new URL(req.url,'http://127.0.0.1:'+actualPort);}catch{throw new HttpError(400,'无效地址。');}
    const pn=url.pathname,method=req.method;
    const galleryPort=pn==='/comfy-workbench/photo-cards/handoff'&&req.headers.origin?await allowedGalleryPort():null;
    if(!sendOriginAllowed(req,actualPort,pn,galleryPort))throw new HttpError(403,'只接受本机工作台的请求。');
    if(pn.startsWith('/api/update/')){
      if(await updater.handle(req,res,url))return;
      throw new HttpError(404,'更新接口不存在。');
    }
    if(pn==='/health'&&method==='GET')return json(res,200,{ok:true,edition:EDITION,version,instanceId,pid:process.pid});
    if(pn==='/api/gallery/status'&&method==='GET')return json(res,200,{ok:true,...await galleryStatus()});
    if(pn==='/api/gallery/start'&&method==='POST'){
      const b=await readBody(req);if(b.confirm!==true)throw new HttpError(400,'请确认启动可选夜幕组件。');
      const service=await galleryService().catch(()=>{throw new HttpError(409,'未安装可选夜幕组件。');});
      return json(res,200,{ok:true,...await service.start()});
    }
    if(pn==='/api/status'&&method==='GET')return json(res,200,await status());
    if(pn==='/api/catalog'&&method==='GET')return json(res,200,await effectiveCatalog());
    if(pn==='/api/appearance'){
      if(method==='GET')return json(res,200,{ok:true,appearance:await getAppearance()});
      if(method==='POST'){const b=await readBody(req,6*1024*1024);return json(res,200,{ok:true,appearance:await saveAppearance(b.appearance)});}
    }
    if(pn==='/content/model-manifest.json'&&(method==='GET'||method==='HEAD'))return readApprovedFile(req,res,path.join(appRoot,'content'),'model-manifest.json');
    if(pn==='/api/settings') {
      if(method==='GET')return json(res,200,{ok:true,...getSettings()});
      if(method==='POST'){
        const b=await readBody(req);
        const settings=getSettings();
        if(Object.hasOwn(b,'comfyUrl'))settings.comfyUrl=normalizeComfyUrl(b.comfyUrl);
        if(Object.hasOwn(b,'portableMode')){
          if(typeof b.portableMode!=='boolean')throw new HttpError(400,'兼容模式设置错误。');
          settings.gpuProfile=b.portableMode?'nvidia':'amd';
        }
        if(Object.hasOwn(b,'gpuProfile')){
          if(!['amd','nvidia'].includes(b.gpuProfile))throw new HttpError(400,'Invalid GPU profile');
          settings.gpuProfile=b.gpuProfile;
        }
        settings.portableMode=settings.gpuProfile==='nvidia';
        if(Object.hasOwn(b,'outputRoot'))settings.outputRoot=await configuredPath(b.outputRoot,'dir');
        if(Object.hasOwn(b,'startPath'))settings.startPath=await configuredPath(b.startPath,'start');
        if(Object.hasOwn(b,'autoStartComfy')){
          if(typeof b.autoStartComfy!=='boolean')throw new HttpError(400,'自动启动设置无效。');
          settings.autoStartComfy=b.autoStartComfy;
        }
        if(!settings.startPath&&settings.autoStartComfy)throw new HttpError(400,'启用自动启动前，请指定 ComfyUI 启动文件。');
        if(settings.comfyUrl!==state.value.settings.comfyUrl)closeProgress();
        state.value.settings=settings;schemaCache.clear();await state.persist();
        return json(res,200,{ok:true,...settings});
      }
    }
    if(pn==='/api/compose'&&method==='POST') {
      const body=await readBody(req);
      return json(res,200,{ok:true,...composePrompt(body,await effectiveCatalog())});
    }
    if(pn==='/api/comfy/detect'&&(method==='GET'||method==='POST')){
      if(method==='POST')await readBody(req);
      return json(res,200,await detectComfy());
    }
    if(pn==='/api/comfy/start'&&method==='POST')return json(res,200,await startComfy(await readBody(req)));
    if(pn==='/api/recipe'){
      if(method==='GET')return json(res,200,await recipeInfo());
      if(method==='POST'){const b=await readBody(req);state.value.recipe=await checkedRecipe(b.recipe);await state.persist();return json(res,200,await recipeInfo());}
    }
    if(pn==='/api/recipe/reset'&&method==='POST'){
      await readBody(req);state.value.recipe=null;await state.persist();return json(res,200,await recipeInfo());
    }
    if(pn==='/api/recipes'){
      if(method==='GET')return json(res,200,{ok:true,items:state.value.recipes});
      if(method==='POST')return json(res,200,await saveRecipePreset(await readBody(req)));
      if(method==='DELETE'){
        const b=await readBody(req),i=state.value.recipes.findIndex(x=>x.id===b.id);
        if(i<0)throw new HttpError(404,'本地配方不存在。');
        state.value.recipes.splice(i,1);await state.persist();return json(res,200,{ok:true});
      }
    }
    if(pn==='/api/generate'&&method==='POST') {
      const body=await readBody(req),requestedRecipe=body.recipe?validateRecipe(body.recipe,template):getRecipe();
      const params=validateGeneration({width:requestedRecipe.width,height:requestedRecipe.height,seed:requestedRecipe.seed,batch:requestedRecipe.batch,...body});
      submitRequests++;const op=submitChain.catch(()=>{}).then(()=>generateNow(params,requestedRecipe)).finally(()=>{submitRequests--;});
      submitChain=op;
      return json(res,200,await op);
    }
    if(pn==='/api/inpaint/presets'&&method==='GET')return json(res,200,await getInpaintPresets());
    if(pn==='/api/inpaint'&&method==='POST'){
      const body=await readBody(req,MAX_IMAGE_JSON);
      submitRequests++;const op=submitChain.catch(()=>{}).then(()=>inpaintNow(body)).finally(()=>{submitRequests--;});submitChain=op;return json(res,200,await op);
    }
    if(pn==='/api/history'){
      if(method==='GET'){
        const recent=state.value.jobs.slice(0,250);
        // Reconcile only this app's most recent pending jobs on reload; no global history scan.
        await Promise.all(recent.filter(j=>ACTIVE.has(j.status)).slice(0,8).map(refreshJob));
        return json(res,200,{ok:true,items:recent.map(publicJob)});
      }
      if(method==='POST'){
        const b=await readBody(req),job=state.value.jobs.find(x=>x.id===b.id);
        if(!job)throw new HttpError(404,'任务不存在。');
        if(typeof b.favorite!=='boolean')throw new HttpError(400,'请选择收藏状态。');
        job.favorite=b.favorite;await state.persist();
        return json(res,200,{ok:true,item:publicJob(job)});
      }
      if(method==='DELETE')return json(res,200,await deleteHistory(await readBody(req)));
    }
    if(pn==='/api/history/open-directory'&&method==='POST')return json(res,200,await openDirectory(await readBody(req)));
    if(pn==='/api/history/subtitle'&&method==='POST')return json(res,200,await subtitle(await readBody(req,MAX_IMAGE_JSON)));
    if(pn.startsWith('/api/jobs/')&&method==='GET'){
      const id=pn.slice('/api/jobs/'.length);
      if(!idPattern.test(id))throw new HttpError(404,'任务不存在。');
      const job=state.value.jobs.find(x=>x.id===id);
      if(!job)throw new HttpError(404,'任务不存在。');
      await refreshJob(job);return json(res,200,{ok:true,...publicJob(job)});
    }
    if(pn.startsWith('/api/image/')&&(method==='GET'||method==='HEAD')){
      const m=pn.match(/^\/api\/image\/([0-9a-f-]{36})\/(\d+)$/i);
      const job=m&&state.value.jobs.find(j=>j.id===m[1]);
      const image=job&&job.images?.[Number(m[2])];
      if(!image||!normalizeOutput(image,job.id))throw new HttpError(404,'图片不存在。');
      const args=new URLSearchParams(image);
      const reply=await fetchLocal(job.comfyUrl,'/view?'+args,{timeout:15000});
      if(!reply.ok)throw new HttpError(404,'ComfyUI 中原图暂不可用，历史记录仍保留。');
      const bytes=await limitedBuffer(reply,MAX_OUTPUT_BYTES),type=imageType(bytes);
      if(!type)throw new HttpError(502,'返回的图片格式不正确。');
      const headers=url.searchParams.get('download')==='1'?{'content-disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(image.filename)}:{};
      return sendBytes(req,res,bytes,type.mime,headers);
    }
    if(pn==='/api/cards'){
      if(method==='GET')return json(res,200,await cardManagement());
      if(method==='POST')return json(res,200,await saveCard(await readBody(req,MAX_IMAGE_JSON)));
      if(method==='DELETE')return json(res,200,await changeCard(await readBody(req)));
    }
    if(pn==='/api/cards/reset'&&method==='POST')return json(res,200,await changeCard(await readBody(req),true));
    if(pn.startsWith('/api/card-image/')&&(method==='GET'||method==='HEAD')){
      const name=pn.slice('/api/card-image/'.length);
      const all=[...state.value.cards.characters,...state.value.cards.outfits,...state.value.cards.samples.vertical,...state.value.cards.samples.horizontal];
      if(!all.some(c=>c.thumbnail===pn)||!/^[0-9a-f-]{36}\.(?:png|jpg|webp)$/i.test(name))throw new HttpError(404,'卡片缩略图不存在。');
      return readApprovedFile(req,res,path.join(dataRoot,'card-images'),name);
    }
    if((pn==='/api/handoff'||pn==='/comfy-workbench/photo-cards/handoff')&&method==='POST')return json(res,200,await receiveHandoff(await readBody(req,MAX_IMAGE_JSON)));
    if(pn==='/api/handoff'&&method==='GET'){
      pruneHandoffs();lastPoll=Date.now();
      const after=Number(url.searchParams.get('after')||0);
      const token=url.searchParams.get('token')||'';
      return json(res,200,{ok:true,seq:handoffSeq,items:[...handoffs.values()].filter(x=>token?x.id===token:x.seq>after&&Date.now()-x.createdAt<90000).map(handoffPublic)});
    }
    if(pn==='/comfy-workbench/photo-cards/handoff/pending'&&method==='GET'){
      pruneHandoffs();lastPoll=Date.now();
      const token=url.searchParams.get('token')||'',after=Number(url.searchParams.get('after')||0);
      const item=token?handoffs.get(token):url.searchParams.get('init')==='1'?null:[...handoffs.values()].filter(x=>x.seq>after&&Date.now()-x.createdAt<90000).at(-1);
      return json(res,200,{ok:true,seq:handoffSeq,item:item?{token:item.id,seq:item.seq,mode:item.mode,analysis:{filename:item.filename,prompt:item.prompt,previewDataUrl:'data:'+item.mime+';base64,'+item.bytes.toString('base64')}}:null});
    }
    if(pn.startsWith('/api/handoff-image/')&&(method==='GET'||method==='HEAD')){
      pruneHandoffs();const item=handoffs.get(pn.slice('/api/handoff-image/'.length));
      if(!item)throw new HttpError(404,'图片已过期。');
      return sendBytes(req,res,item.bytes,item.mime);
    }
    if(pn.startsWith('/content/assets/')&&(method==='GET'||method==='HEAD')){
      return readApprovedFile(req,res,await updater.assetRoot(),decodeRoute(pn.slice('/content/assets/'.length)));
    }
    if(method==='GET'||method==='HEAD'){
      if(pn.startsWith('/api/')||pn.startsWith('/content/')||pn.startsWith('/comfy-workbench/'))throw new HttpError(404,'接口不存在。');
      const rel=pn==='/'?'index.html':decodeRoute(pn.slice(1));
      // Public directory only; never serve code roots, state, or model directories.
      return readApprovedFile(req,res,path.join(appRoot,'public'),rel);
    }
    throw new HttpError(404,'接口不存在。');
  }
  const server=http.createServer((req,res)=>{
    handle(req,res).catch(error=>{
      if(res.headersSent){res.destroy();return;}
      const status=Number.isInteger(error?.status)&&error.status>=400&&error.status<=599?error.status:500;
      const message=status===500?'工作台内部错误，请查看本机服务控制台。':String(error.message||'请求失败。');
      if(status===500)console.error('[Krea2 Share] Internal request error:',error?.code||error?.name||'Error');
      fail(res,status,message);
    });
  });
  server.requestTimeout=60000;
  server.headersTimeout=10000;
  server.keepAliveTimeout=5000;
  await new Promise((resolve,reject)=>{
    server.once('error',reject);
    server.listen(listeningPort,'127.0.0.1',()=>{server.off('error',reject);actualPort=server.address().port;resolve();});
  });
  return {server,port:actualPort,version,dataRoot,close:()=>new Promise(resolve=>{closeProgress();server.close(resolve);})};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const app=await createStudio();
    console.log('Krea2 Share '+app.version+' listening on http://127.0.0.1:'+app.port);
    const shutdown=()=>app.close().finally(()=>process.exit(0));
    process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);
  }catch(error){console.error('Krea2 Share 启动失败：'+(error?.code==='EADDRINUSE'?'端口已被占用，请使用独立预览端口。':error?.message||'Unknown error'));process.exitCode=1;}
}
