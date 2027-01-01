import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export function normalizeComfyUrl(value) {
  if (typeof value !== 'string' || value.length > 180) throw new HttpError(400, '请输入本机 ComfyUI 地址。');
  let u;
  try { u = new URL(value.trim()); }
  catch { throw new HttpError(400, '地址格式错误，例如 http://127.0.0.1:8189'); }
  if (!['http:', 'https:'].includes(u.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname)
    || u.username || u.password || u.pathname !== '/' || u.search || u.hash || !u.port) {
    throw new HttpError(400, '仅允许本机回环 ComfyUI 地址（含端口），不允许任意远程地址或路径。');
  }
  if (u.hostname === 'localhost') u.hostname = '127.0.0.1';
  return u.origin;
}
export async function limitedBuffer(response, max = 32 * 1024 * 1024) {
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > max) throw new HttpError(502, '本机服务返回内容过大。');
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  let size = 0, chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) { await reader.cancel(); throw new HttpError(502, '本机服务返回内容过大。'); }
      chunks.push(Buffer.from(value));
    }
  } finally { reader.releaseLock(); }
  return Buffer.concat(chunks, size);
}
export async function fetchLocal(origin, path, options = {}) {
  const base = normalizeComfyUrl(origin);
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) throw new HttpError(400, '无效的本机服务路径。');
  const url = new URL(path, base);
  if (url.origin !== base) throw new HttpError(400, '外部网络请求已阻止。');
  return fetch(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(options.timeout || 10000) });
}
export async function fetchLocalJson(origin, path, options = {}) {
  const r = await fetchLocal(origin, path, options);
  const b = await limitedBuffer(r, options.maxBytes || 32 * 1024 * 1024);
  let j;
  try { j = JSON.parse(b.toString('utf8')); } catch { throw new HttpError(502, 'ComfyUI 返回无效 JSON。'); }
  if (!r.ok) {
    const e = j?.error?.message || j?.error || '';
    throw new HttpError(502, 'ComfyUI 拒绝请求 (HTTP ' + r.status + ')' + (typeof e === 'string' ? '：' + e.slice(0,300) : '。'));
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) throw new HttpError(502, 'ComfyUI 返回结构无效。');
  return j;
}
export async function loadLockedWorkflow(file) {
  const data = JSON.parse(await readFile(file, 'utf8'));
  if (data.id !== 'krea2-my1-turbo' || data.model !== 'Krea2 Turbo' || Object.keys(data.api || {}).length !== 17
    || data.api['3']?.inputs?.unet_name !== 'Krea-2\\krea2_turbo_fp8_scaled.safetensors'
    || data.api['7']?.class_type !== 'CLIPTextEncode' || data.api['10']?.class_type !== 'KSampler'
    || data.api['18']?.class_type !== 'SaveImage') throw new Error('Invalid bundled Krea2 workflow');
  return data.api;
}
const REQUIRED_MODEL_FIELDS = new Map([
  ['3','unet_name'], ['4','clip_name'], ['5','vae_name'],
  ['100','lora_name'], ['101','lora_name'], ['102','lora_name'], ['103','lora_name'], ['104','lora_name'], ['105','lora_name'],
]);
const portableNodes = new Set(['XB_ROCmVAEDecode', 'XB_SageAttentionAccelerator']);
const normalizeName = (v) => String(v).replaceAll('\\','/').toLowerCase();
const filenameOf = (v) => normalizeName(v).split('/').at(-1);
const stemOf = (v) => filenameOf(v).replace(/\.(safetensors|pt|pth|ckpt|bin)$/i, '');
function optionList(schema, c, f) {
  const info = schema[c]?.input?.required?.[f] || schema[c]?.input?.optional?.[f];
  const values=Array.isArray(info?.[0])?info[0]:Array.isArray(info?.[1]?.options)?info[1].options:null;
  return values?values.filter(x=>typeof x==='string'):null;
}
function resolveOption(options, expected, allowStem = false) {
  if (!options) return undefined;
  if (options.includes(expected)) return expected;
  const matches = options.filter(n => normalizeName(n) === normalizeName(expected));
  if (matches.length === 1) return matches[0];
  // The original custom card stores five LoRA names as bare stems. Resolve only
  // a unique same stem; never substitute a similarly named model or weight.
  if (allowStem && !/[\\/]/.test(expected) && !/\.[a-z0-9]+$/i.test(expected)) {
    const names = options.filter(n => stemOf(n) === stemOf(expected));
    if (names.length === 1) return names[0];
  }
  return undefined;
}
const KREA_UNET = /(?:^|[\\/_. -])krea[-_ ]?2(?:[\\/_. -]|$)/i;
const KREA_CLIP = /(?:qwen[-_ ]?3[-_ ]?vl|krea[-_ ]?2)/i;
const KREA_VAE = /(?:qwen[-_ ]?image[-_ ]?vae|krea[-_ ]?2)/i;
const CANONICAL_LORAS = [
  'Krea\\light_c1-st2000.safetensors','Krea\\Krea2Rella_c1-st8000.safetensors','Krea\\KREA_MIDJ_1.safetensors',
  'Krea\\z3zz4-k2-4_c1-st5000.safetensors','Krea\\si_(wooupp)_000001000.safetensors','Krea-2\\ai娘 V1.safetensors',
];
export function defaultRecipe(template) {
  return {unet:template['3'].inputs.unet_name,clip:template['4'].inputs.clip_name,vae:template['5'].inputs.vae_name,
    loras:['100','101','102','103','104','105'].map((id,i)=>({name:CANONICAL_LORAS[i],strength:template[id].inputs.strength_model,enabled:true})),
    steps:template['10'].inputs.steps,cfg:template['10'].inputs.cfg,sampler:template['10'].inputs.sampler_name,
    scheduler:template['10'].inputs.scheduler,denoise:template['10'].inputs.denoise,shift:template['6'].inputs.shift,
    width:template['9'].inputs.width,height:template['9'].inputs.height,seed:template['10'].inputs.seed,batch:1,
    styleName:'my1 柔光水彩厚涂',styleDescription:'Krea2 Turbo · 6 层 LoRA',styleThumbnail:''};
}
export function recipeChoices(schema) {
  return {unet:(optionList(schema,'UNETLoader','unet_name')||[]).filter(v=>KREA_UNET.test(v)),
    clip:(optionList(schema,'CLIPLoader','clip_name')||[]).filter(v=>KREA_CLIP.test(v)),
    vae:(optionList(schema,'VAELoader','vae_name')||[]).filter(v=>KREA_VAE.test(v)),
    loras:optionList(schema,'LoraLoaderModelOnly','lora_name')||[],
    samplers:optionList(schema,'KSampler','sampler_name')||[],schedulers:optionList(schema,'KSampler','scheduler')||[]};
}
function recipeName(v,max=300){return typeof v==='string'&&v.length>0&&v.length<=max&&!/[\u0000-\u001f]/.test(v);}
function safeModelName(v){return recipeName(v)&&!/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(v)&&!/^[/\\]|:/.test(v);}
export function validateRecipe(raw,template,schema=null) {
  if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new HttpError(400,'配方格式错误。');
  const d=defaultRecipe(template),r={...d};
  for(const key of ['unet','clip','vae','sampler','scheduler']){
    if(Object.hasOwn(raw,key)){if(!recipeName(raw[key]))throw new HttpError(400,'无效配方项：'+key);r[key]=raw[key];}
  }
  if(!safeModelName(r.unet)||!safeModelName(r.clip)||!safeModelName(r.vae)||!KREA_UNET.test(r.unet)||!KREA_CLIP.test(r.clip)||!KREA_VAE.test(r.vae))throw new HttpError(400,'仅可使用 Krea2 兼容底模、Qwen3-VL 编码器及兼容 VAE。');
  const number=(k,min,max,integer=false)=>{if(Object.hasOwn(raw,k))r[k]=raw[k];if(typeof r[k]!=='number'||!Number.isFinite(r[k])||r[k]<min||r[k]>max||(integer&&!Number.isInteger(r[k])))throw new HttpError(400,'配方数值超出范围：'+k);};
  number('steps',1,150,true);number('cfg',0,30);number('denoise',0.01,1);number('shift',0,30);
  number('width',64,4096,true);number('height',64,4096,true);number('seed',-1,Number.MAX_SAFE_INTEGER-4,true);number('batch',1,4,true);
  if(r.width%8||r.height%8||r.width*r.height>8_388_608)throw new HttpError(400,'宽高须为 8 的倍数，总像素不超过 8,388,608。');
  if(Object.hasOwn(raw,'loras')){
    if(!Array.isArray(raw.loras)||raw.loras.length>24)throw new HttpError(400,'最多 24 层 LoRA。');
    r.loras=raw.loras.map(x=>{
      if(!x||!safeModelName(x.name)||typeof x.strength!=='number'||!Number.isFinite(x.strength)||x.strength<-4||x.strength>4||typeof x.enabled!=='boolean')throw new HttpError(400,'LoRA 配方不合法。');
      return {name:x.name,strength:x.strength,enabled:x.enabled};
    });
  }
  for(const key of ['styleName','styleDescription']){
    if(Object.hasOwn(raw,key)){if(typeof raw[key]!=='string'||raw[key].length>(key==='styleName'?100:600))throw new HttpError(400,'画风卡信息过长。');r[key]=raw[key];}
  }
  if(Object.hasOwn(raw,'styleThumbnail')){
    if(typeof raw.styleThumbnail!=='string'||raw.styleThumbnail.length>1400000||(!raw.styleThumbnail.startsWith('data:image/')&&raw.styleThumbnail!==''))throw new HttpError(400,'画风卡缩略图格式错误。');
    r.styleThumbnail=raw.styleThumbnail;
  }
  if(schema){
    const c=recipeChoices(schema);
    for(const key of ['unet','clip','vae']){
      if(!resolveOption(c[key],r[key]))throw new HttpError(409,'本机没有所选兼容模型：'+r[key]);
    }
    if(!c.samplers.includes(r.sampler)||!c.schedulers.includes(r.scheduler))throw new HttpError(409,'本机没有所选采样器或调度器。');
    for(const l of r.loras)if(l.enabled&&!resolveOption(c.loras,l.name,true))throw new HttpError(409,'本机没有所选 LoRA 或名称不唯一：'+l.name);
    // Keep choices exactly as advertised by this installation. Disabled entries are
    // retained for portability even if their weights are not currently installed.
    for(const key of ['unet','clip','vae'])r[key]=resolveOption(c[key],r[key]);
    for(const l of r.loras)if(l.enabled)l.name=resolveOption(c.loras,l.name,true);
  }
  return r;
}
export function recipeGraph(template,recipe) {
  const p=structuredClone(template);
  p['3'].inputs.unet_name=recipe.unet;p['4'].inputs.clip_name=recipe.clip;p['5'].inputs.vae_name=recipe.vae;
  p['6'].inputs.shift=recipe.shift;
  Object.assign(p['10'].inputs,{steps:recipe.steps,cfg:recipe.cfg,sampler_name:recipe.sampler,scheduler:recipe.scheduler,denoise:recipe.denoise});
  for(const id of Object.keys(p))if(p[id].class_type==='LoraLoaderModelOnly')delete p[id];
  let link=['3',0],i=100;
  for(const l of recipe.loras)if(l.enabled){const id=String(i++);p[id]={class_type:'LoraLoaderModelOnly',inputs:{model:link,lora_name:l.name,strength_model:l.strength}};link=[id,0];}
  p['6'].inputs.model=link;
  return p;
}
export function checkCompatibility(template, schema, portableMode = false, recipe = null) {
  const prompt = recipe?recipeGraph(template,recipe):structuredClone(template);
  const missingModels = [], warnings = [], unavailable = [];
  for (const [id, node] of Object.entries(prompt)) {
    const c = node.class_type;
    if (!schema[c]) {
      if (portableNodes.has(c)) unavailable.push(c);
      else missingModels.push('缺少节点：' + c);
      continue;
    }
    const f = node.class_type==='LoraLoaderModelOnly'?'lora_name':REQUIRED_MODEL_FIELDS.get(id);
    if (f) {
      const expected = node.inputs[f], opts = optionList(schema, c, f);
      const actual = resolveOption(opts, expected, f === 'lora_name');
      if (actual === undefined) missingModels.push('缺少或存在同名冲突：' + expected);
      else node.inputs[f] = actual;
    }
    for (const field of ['type','weight_dtype','device','sampler_name','scheduler','preset','cleanup']) {
      if (!(field in node.inputs) || typeof node.inputs[field] !== 'string') continue;
      const options = optionList(schema, c, field);
      if (options && !options.includes(node.inputs[field])) missingModels.push('节点不支持：' + c + '.' + field + ' = ' + node.inputs[field]);
    }
  }
  const portableRequired = unavailable.length > 0;
  if (portableRequired) {
    if (!portableMode) warnings.push('缺少 AMD 专用加速/解码节点：' + unavailable.join('、') + '。如希望使用兼容其他显卡的通用节点，请在设置中主动开启兼容模式。');
    else {
      if (unavailable.includes('XB_ROCmVAEDecode')) {
        if (!schema.VAEDecodeTiled) missingModels.push('兼容模式仍需标准 VAEDecodeTiled 节点。');
        else {
          const inputs={samples:['10',0],vae:['5',0],tile_size:320,overlap:32};
          const required=schema.VAEDecodeTiled.input?.required||{};
          for(const key of ['temporal_size','temporal_overlap'])if(Object.hasOwn(required,key)){
            inputs[key]=required[key]?.[1]?.default ?? (key==='temporal_size'?64:8);
          }
          prompt['11']={class_type:'VAEDecodeTiled',inputs};
        }
      }
      if (unavailable.includes('XB_SageAttentionAccelerator')) {
        delete prompt['12'];
        prompt['10'].inputs.model = ['6',0];
      }
      warnings.push('兼容模式：仅缺失专用节点时使用标准分块 VAE 解码或跳过专用加速；模型、LoRA、采样器及步数不变，速度/显存表现可能不同。');
    }
  }
  return { prompt, missingModels, warnings, portableRequired, ready:missingModels.length===0 && (!portableRequired || portableMode) };
}
export function validateGeneration(body) {
  if (typeof body?.prompt !== 'string' || !body.prompt.trim() || body.prompt.length > 24000 || body.prompt.includes('\u0000')) throw new HttpError(400,'请输入非空提示词（不超过 24,000 字符）。');
  const width = body.width ?? 1080, height = body.height ?? 1920;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 64 || height < 64 || width > 4096 || height > 4096
    || width % 8 || height % 8 || width * height > 8_388_608) throw new HttpError(400,'宽高须为 64 至 4096 之间的 8 的倍数，总像素不超过 8,388,608。');
  const batch = body.batch ?? 1;
  if (!Number.isInteger(batch) || batch < 1 || batch > 4) throw new HttpError(400,'每次生成 1 至 4 张。');
  const random = body.seed === undefined || body.seed === null || body.seed === -1 || body.seed === '';
  const seed = random ? randomInt(2**32) : body.seed;
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > Number.MAX_SAFE_INTEGER-batch) throw new HttpError(400,'种子须为非负安全整数，或留空随机。');
  return { prompt:body.prompt.trim(), seed, width, height, batch };
}
export function buildGeneration(compatible, params, jobId) {
  if (!compatible.ready) throw new HttpError(409,'模型资源尚未就绪，请先检查本机连接和所需模型。');
  const p = structuredClone(compatible.prompt);
  p['7'].inputs.text = params.prompt;
  p['9'].inputs.width = params.width;
  p['9'].inputs.height = params.height;
  p['9'].inputs.batch_size = 1;
  p['10'].inputs.seed = params.seed;
  p['18'].inputs.filename_prefix = 'Krea2Share/job-' + jobId;
  return p;
}
export function mergedCatalog(builtIn, custom, tombstones={}) {
  const merge=(base=[],additions=[],hidden=[])=>{
    const originals=new Map(base.map(x=>[x.id,{...x,builtIn:true,edited:false}]));
    for(const x of additions){
      const original=originals.get(x.id);
      originals.set(x.id,original?{...original,...x,builtIn:true,edited:true,userAdded:false}:{...x,builtIn:false,edited:false,userAdded:true});
    }
    return [...originals.values()].filter(x=>!hidden.includes(x.id));
  };
  return {...builtIn,characters:merge(builtIn.characters,custom.characters,tombstones.characters),
    outfits:merge(builtIn.outfits,custom.outfits,tombstones.outfits),
    samples:{vertical:merge(builtIn.samples?.vertical,custom.samples?.vertical,tombstones.samples?.vertical),
      horizontal:merge(builtIn.samples?.horizontal,custom.samples?.horizontal,tombstones.samples?.horizontal)}};
}
export function composePrompt(body, catalog) {
  const manual = typeof body.manualPrompt === 'string' ? body.manualPrompt.trim() : '';
  if (manual.length > 24000) throw new HttpError(400,'提示词过长。');
  const orientation = body.orientation === 'horizontal' ? 'horizontal' : 'vertical';
  const sample = body.sampleId ? catalog.samples?.[orientation]?.find(x=>x.id===body.sampleId) : undefined;
  if (body.sampleId && !sample) throw new HttpError(400,'样片卡不存在。');
  const character = body.characterId ? catalog.characters?.find(x=>x.id===body.characterId) : undefined;
  if (body.characterId && !character && !['free','自由角色'].includes(body.characterId)) throw new HttpError(400,'角色卡不存在。');
  const outfit = body.outfitId ? catalog.outfits?.find(x=>x.id===body.outfitId) : undefined;
  if (body.outfitId && !outfit) throw new HttpError(400,'服装卡不存在。');
  const free = typeof body.freeCharacter === 'string' ? body.freeCharacter.trim() : '';
  if (free.length > 6000) throw new HttpError(400,'自由角色描述过长。');
  // Sample body is the original scene/camera/pose/clothing; no random rewrite.
  let lines = (sample?.prompt || manual || '').split(/\r?\n/);
  if (outfit && body.textDress !== false) {
    const clothing = String(outfit.prompt || '').trim();
    if (clothing) {
      const stored = sample?.outfitLineIndex;
      const index = Number.isInteger(stored) && stored >= 0 && stored < lines.length ? stored
        : lines.findIndex(line=>/^\s*(?:她|少女|人物|主角)?(?:身穿|穿着|身着|换穿|一身)/.test(line));
      const replacement = (/^(?:她|少女|人物|主角)?(?:身穿|穿着|身着|换穿|一身)/.test(clothing) ? clothing : '身穿' + clothing).replace(/[。．.]+$/, '')+'。';
      if (index >= 0) lines[index] = replacement;
      else {
        // An imported manual prompt may contain a garment clause inside another line.
        // Remove only explicit wearing clauses before adding the selected outfit.
        lines=lines.map(line=>String(line).replace(/[，,]?\s*(?:她)?(?:身穿|穿着|身着)[^，。；\n]{2,90}/g,'').replace(/\b(?:wearing|dressed in)\s+[^,.\n]{3,90}/gi,'').replace(/^[，,\s]+/,'').trim()).filter(Boolean);
        const framing=/^(?:9:16|16:9|3:4|4:3|1:1|竖幅|横幅|宽银幕|方幅)/.test(lines[0]||'');
        lines.splice(framing?1:0,0,replacement);
      }
    }
  }
  if (sample?.stylePrefix) lines.push(String(sample.stylePrefix));
  if (character?.prompt) {
    if(!sample && !manual && !outfit && character.defaultOutfit?.prompt)lines.push('身穿'+String(character.defaultOutfit.prompt).replace(/[。．.]+$/,'')+'。');
    lines.push(String(character.prompt));
  }
  else if (free) lines.push(free);
  else if (sample?.personAtEnd) lines.push('画面主角是一位二次元清秀美少女。');
  const prompt = lines.map(s=>String(s).trim()).filter(Boolean).join('\n');
  if (prompt.length > 24000) throw new HttpError(400,'组合后的提示词过长。');
  return {prompt, seed:Number.isSafeInteger(sample?.seed)&&sample.seed>=0 ? sample.seed : null};
}

export const INPAINT_PRESETS = [
  {id:'hands_rebuild',label:'重塑五指骨相',badge:'d=0.82',denoise:0.82,steps:16,targetSize:1024,contextFactor:1.8,maskBlend:28,
    tip:'适合蜷缩、缺指、融合、多指或姿态僵硬的手，遮罩请包住袖口边缘与接触道具。',
    prompt:'Close-up anime illustration detail of graceful slender hands of a young woman, relaxed wrists and five slender, straight, naturally articulated fingers with neat natural nails. Soft warm frontal bounce light gives pure luminous peach-pink anime skin from wrists to fingertips with gentle pastel shading, fine clean Japanese anime linework, watercolor washes.'},
  {id:'hands_clean',label:'去灰去泥提亮',badge:'d=0.60',denoise:0.60,steps:16,targetSize:1024,contextFactor:1.7,maskBlend:28,
    tip:'适合手部骨相已经不错，但发灰、发黑或有白粉泥斑；遮罩紧贴皮肤、避开瓶口/道具边缘。',
    prompt:'Close-up anime illustration detail of spotless, silky-smooth, fair luminous peach-pink hands of a young woman, pure uniform warm porcelain skin from wrists to fingertips, delicate slender fingers with neat glossy natural nails, soft warm sunlight, gentle pastel watercolor shading, fine clean anime linework.'},
  {id:'warm_skin',label:'暖粉柔和肤光',badge:'d=0.52',denoise:0.52,steps:16,targetSize:1024,contextFactor:1.65,maskBlend:32,
    tip:'轻度柔和提亮暗面肌肤或微调局部细节，尽量保持原轮廓不变。',
    prompt:'Close-up anime illustration detail with soft warm frontal bounce light, luminous fair peach-pink anime skin, smooth delicate pastel shading, refined clean hand-painted Japanese anime linework, airy watercolor highlights.'},
  {id:'custom',label:'自定义纯正向词',badge:'d=0.75',denoise:0.75,steps:16,targetSize:1024,contextFactor:1.75,maskBlend:28,
    tip:'Krea2 在 CFG=1 下使用纯正向描述想要的画面。',prompt:''},
];
export function inpaintAvailability(schema,compatibility){
  const classes=['LoadImage','ImageToMask','InpaintCropImproved','InpaintStitchImproved','VAEEncode','SetLatentNoiseMask','DifferentialDiffusion','SaveImage'];
  const missingNodes=classes.filter(c=>!schema[c]);
  const sampler=optionList(schema,'KSampler','sampler_name'), scheduler=optionList(schema,'KSampler','scheduler');
  if(!sampler?.includes('euler')||!scheduler?.includes('simple'))missingNodes.push('KSampler: euler / simple');
  return {available:missingNodes.length===0&&compatibility.ready,missingNodes,warnings:[...compatibility.missingModels,...compatibility.warnings],presets:INPAINT_PRESETS};
}
export function validateInpaint(body){
  const preset=INPAINT_PRESETS.find(p=>p.id===body.preset)||INPAINT_PRESETS[0];
  const prompt=typeof body.prompt==='string'&&body.prompt.trim()?body.prompt.trim():preset.prompt;
  if(!prompt||prompt.length>12000)throw new HttpError(400,'请填写纯正向局部重绘描述。');
  const range=(key,min,max,integer=false)=>{
    const val=body[key]??preset[key];
    if(typeof val!=='number'||!Number.isFinite(val)||val<min||val>max||(integer&&!Number.isInteger(val)))throw new HttpError(400,'局绘数值超出范围：'+key);
    return val;
  };
  const targetSize=body.targetSize??preset.targetSize;
  if(![768,1024].includes(targetSize))throw new HttpError(400,'局绘目标尺寸可选择 768 或 1024。');
  const seed=body.seed===null||body.seed===undefined||body.seed===-1?randomInt(2**32):body.seed;
  if(!Number.isSafeInteger(seed)||seed<0)throw new HttpError(400,'局绘种子无效。');
  return {preset:preset.id,prompt,denoise:range('denoise',0.30,0.96),steps:range('steps',8,28,true),
    targetSize,contextFactor:range('contextFactor',1.25,2.5),maskBlend:range('maskBlend',4,64,true),seed};
}
export function buildInpaint(compatible,schema,params,jobId,sourceFile,maskFile){
  const available=inpaintAvailability(schema,compatible);
  if(!available.available)throw new HttpError(409,'局绘依赖缺失：'+[...available.missingNodes,...available.warnings].join('；'));
  const original=compatible.prompt, wf={};
  // Retain only the chosen Krea2 model/CLIP/VAE/LoRA stack and model sampling
  // shift. No user-uploaded workflow or arbitrary node graph is executed.
  for(const [id,n] of Object.entries(original)){
    if(['UNETLoader','CLIPLoader','VAELoader','LoraLoaderModelOnly','ModelSamplingAuraFlow'].includes(n.class_type))wf[id]=structuredClone(n);
  }
  wf['2001']={class_type:'LoadImage',inputs:{image:sourceFile}};
  wf['2002']={class_type:'LoadImage',inputs:{image:maskFile}};
  wf['2003']={class_type:'ImageToMask',inputs:{image:['2002',0],channel:'red'}};
  wf['2004']={class_type:'InpaintCropImproved',inputs:{
    image:['2001',0],mask:['2003',0],downscale_algorithm:'bilinear',upscale_algorithm:'bicubic',preresize:false,
    preresize_mode:'ensure minimum resolution',preresize_min_width:1024,preresize_min_height:1024,preresize_max_width:16384,preresize_max_height:16384,
    mask_fill_holes:true,mask_expand_pixels:8,mask_invert:false,mask_blend_pixels:params.maskBlend,mask_hipass_filter:0.1,
    extend_for_outpainting:false,extend_up_factor:1,extend_down_factor:1,extend_left_factor:1,extend_right_factor:1,
    context_from_mask_extend_factor:params.contextFactor,output_resize_to_target_size:true,output_target_width:params.targetSize,
    output_target_height:params.targetSize,output_padding:'32',device_mode:'cpu (compatible)'}};
  wf['2005']={class_type:'VAEEncode',inputs:{pixels:['2004',1],vae:['5',0]}};
  wf['2006']={class_type:'SetLatentNoiseMask',inputs:{samples:['2005',0],mask:['2004',2]}};
  const diff={model:['6',0]};
  if(schema.DifferentialDiffusion.input?.optional?.strength||schema.DifferentialDiffusion.input?.required?.strength)diff.strength=1;
  wf['2007']={class_type:'DifferentialDiffusion',inputs:diff};
  wf['2008']={class_type:'CLIPTextEncode',inputs:{text:params.prompt,clip:['4',0]}};
  wf['2009']={class_type:'ConditioningZeroOut',inputs:{conditioning:['2008',0]}};
  wf['2010']={class_type:'KSampler',inputs:{seed:params.seed,steps:params.steps,cfg:1,sampler_name:'euler',scheduler:'simple',denoise:params.denoise,
    model:['2007',0],positive:['2008',0],negative:['2009',0],latent_image:['2006',0]}};
  wf['2011']=structuredClone(original['11']);
  wf['2011'].inputs.samples=['2010',0];
  if(wf['2011'].class_type==='XB_ROCmVAEDecode'&&optionList(schema,'XB_ROCmVAEDecode','cleanup')?.includes('卸载显存模型'))wf['2011'].inputs.cleanup='卸载显存模型';
  wf['2012']={class_type:'InpaintStitchImproved',inputs:{stitcher:['2004',0],inpainted_image:['2011',0]}};
  wf['18']={class_type:'SaveImage',inputs:{images:['2012',0],filename_prefix:'Krea2Share/job-'+jobId}};
  return wf;
}
