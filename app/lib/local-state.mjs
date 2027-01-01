import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { inflateSync } from 'node:zlib';
import { HttpError } from './workflow.mjs';

export function within(root, candidate) {
  const rel=path.relative(root,candidate);
  return rel !== '' && rel !== '..' && !rel.startsWith('..'+path.sep) && !path.isAbsolute(rel);
}
export async function safeFile(root, relative) {
  if (typeof relative !== 'string' || relative.length > 512 || /[\\:\0]/.test(relative)
    || relative.split('/').some(s=>!s||s==='.'||s==='..')) throw new HttpError(404,'文件不存在。');
  try {
    const base=await realpath(root), actual=await realpath(path.join(base,...relative.split('/')));
    if (!within(base,actual) || !(await stat(actual)).isFile()) throw new Error('outside');
    return actual;
  } catch { throw new HttpError(404,'文件不存在。'); }
}
export function imageType(bytes) {
  if (!Buffer.isBuffer(bytes)) return null;
  if (bytes.length>=8 && bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return {mime:'image/png',ext:'.png'};
  if (bytes.length>=3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return {mime:'image/jpeg',ext:'.jpg'};
  if (bytes.length>=12 && bytes.subarray(0,4).toString('ascii')==='RIFF' && bytes.subarray(8,12).toString('ascii')==='WEBP') return {mime:'image/webp',ext:'.webp'};
  return null;
}
export function decodeBase64Image(raw, limit = 20 * 1024 * 1024) {
  if (typeof raw !== 'string' || raw.length > Math.ceil(limit/3)*4+64) throw new HttpError(400,'图片过大或格式不正确。');
  let data = raw.trim();
  if (data.startsWith('data:')) {
    const m=data.match(/^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=\r\n]+)$/i);
    if (!m) throw new HttpError(400,'仅支持 PNG、JPEG 和 WebP 图片。');
    data=m[1];
  }
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(data)) throw new HttpError(400,'无效图片。');
  const bytes=Buffer.from(data,'base64');
  const type=imageType(bytes);
  if (!type || bytes.length>limit) throw new HttpError(400,'仅支持 PNG、JPEG 和 WebP，且文件不得过大。');
  return {...type,bytes};
}
function readPngText(bytes) {
  if (imageType(bytes)?.ext!=='.png') return {};
  let result={};
  for (let offset=8;offset+12<=bytes.length;) {
    let len=bytes.readUInt32BE(offset);
    if (offset+12+len>bytes.length) break;
    const kind=bytes.subarray(offset+4,offset+8).toString('ascii'), chunk=bytes.subarray(offset+8,offset+8+len);
    offset+=len+12;
    if (!['tEXt','zTXt','iTXt'].includes(kind) || len>1_500_000) continue;
    try {
      const n=chunk.indexOf(0); if(n<1)continue;
      const key=chunk.subarray(0,n).toString('latin1');
      if (!['prompt','parameters','Description'].includes(key))continue;
      let text;
      if(kind==='tEXt')text=chunk.subarray(n+1);
      else if(kind==='zTXt'&&chunk[n+1]===0)text=inflateSync(chunk.subarray(n+2),{maxOutputLength:1_500_000});
      else if(kind==='iTXt'){
        const flag=chunk[n+1], a=chunk.indexOf(0,n+3), b=a<0?-1:chunk.indexOf(0,a+1);
        if(b<0)continue;
        text=flag===1?inflateSync(chunk.subarray(b+1),{maxOutputLength:1_500_000}):chunk.subarray(b+1);
      }
      if(text&&text.length<=1_500_000)result[key]=text.toString('utf8');
    } catch {}
  }
  return result;
}
export function extractPrompt(bytes) {
  const meta=readPngText(bytes);
  try {
    const p=JSON.parse(meta.prompt);
    if(p&&typeof p==='object') {
      const preferred=p['7'];
      if(preferred?.class_type==='CLIPTextEncode'&&typeof preferred.inputs?.text==='string')return preferred.inputs.text.slice(0,24000);
      const sampler=Object.values(p).find(n=>n?.class_type==='KSampler');
      const pos=sampler?.inputs?.positive;
      const posNode=Array.isArray(pos)?p[pos[0]]:null;
      if(posNode?.class_type==='CLIPTextEncode'&&typeof posNode.inputs?.text==='string')return posNode.inputs.text.slice(0,24000);
      const any=Object.values(p).find(n=>n?.class_type==='CLIPTextEncode'&&typeof n.inputs?.text==='string');
      if(any)return any.inputs.text.slice(0,24000);
    }
  }catch{}
  if(typeof meta.parameters==='string')return meta.parameters.split(/\nNegative prompt:|\nSteps:/i)[0].slice(0,24000);
  return '';
}
const EMPTY_CARDS = { characters:[], samples:{vertical:[],horizontal:[]}, outfits:[] };
function normalizeCardStore(x={}){
  return {characters:Array.isArray(x?.characters)?x.characters:[],outfits:Array.isArray(x?.outfits)?x.outfits:[],
    samples:{vertical:Array.isArray(x?.samples?.vertical)?x.samples.vertical:[],horizontal:Array.isArray(x?.samples?.horizontal)?x.samples.horizontal:[]}};
}
export class LocalState {
  constructor(dataRoot, defaultUrl) {
    this.dataRoot=dataRoot;
    this.file=path.join(dataRoot,'state.json');
    this.value={version:2,settings:{comfyUrl:defaultUrl,portableMode:false,outputRoot:'',startPath:''},jobs:[],cards:structuredClone(EMPTY_CARDS),tombstones:structuredClone(EMPTY_CARDS),recipe:null,recipes:[]};
    this.writeChain=Promise.resolve();
  }
  async init() {
    try {
      const parsed=JSON.parse(await readFile(this.file,'utf8'));
      if(![1,2].includes(parsed?.version) || !parsed.settings || !Array.isArray(parsed.jobs) || !parsed.cards) throw new Error('state structure');
      const settings={...this.value.settings,...parsed.settings};
      Object.assign(this.value,parsed,{version:2,settings});
      this.value.cards=normalizeCardStore(parsed.cards);
      this.value.tombstones=normalizeCardStore(parsed.tombstones);
      this.value.recipe=parsed.recipe||null;
      this.value.recipes=Array.isArray(parsed.recipes)?parsed.recipes:[];
      // Unknown pending submissions cannot be replayed. Leave a clear note.
      for(const job of this.value.jobs)if(!job.promptId && ['queued','running'].includes(job.status)){
        job.status='error';job.error='上次提交状态未确认，请检查 ComfyUI 队列，工作台不会自动重发。';
      }
    }catch(e) {
      if(e.code!=='ENOENT')throw new Error('独立分享版本地状态无法读取；为保护已有记录，未覆盖该文件。',{cause:e});
    }
    return this;
  }
  persist() {
    const bytes=JSON.stringify(this.value,null,2)+'\n';
    this.writeChain=this.writeChain.catch(()=>{}).then(async()=>{
      await mkdir(this.dataRoot,{recursive:true});
      const tmp=path.join(this.dataRoot,'.state-'+randomUUID()+'.tmp');
      await writeFile(tmp,bytes,{encoding:'utf8',flag:'wx'});
      await rename(tmp,this.file);
    });
    return this.writeChain;
  }
}
export function validateCard(body) {
  const kind=body?.kind, orientation=body?.orientation==='horizontal'?'horizontal':'vertical';
  if(!['character','sample','outfit'].includes(kind))throw new HttpError(400,'请选择有效的卡片类型。');
  const input=body.card;
  if(!input || typeof input !=='object' || Array.isArray(input))throw new HttpError(400,'无效卡片。');
  const name=typeof input.name==='string'?input.name.trim():'', prompt=typeof input.prompt==='string'?input.prompt.trim():'';
  if(!name || name.length>100 || !prompt || prompt.length>24000)throw new HttpError(400,'卡片需填写名称（最多100字符）与提示词（最多24000字符）。');
  let id=input.id;
  if(id!==undefined && (typeof id!=='string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id)))throw new HttpError(400,'无效卡片编号。');
  id=id || 'personal-'+randomUUID();
  const card={id,name,description:typeof input.description==='string'?input.description.slice(0,600):'',prompt,thumbnail:'',userAdded:true};
  if(kind==='character'){
    card.identity_zh=typeof input.identity_zh==='string'?input.identity_zh.slice(0,12000):prompt;
    card.identity_en=typeof input.identity_en==='string'?input.identity_en.slice(0,12000):'';
    card.guard=typeof input.guard==='string'?input.guard.slice(0,2000):'';
    if(input.defaultOutfit&&typeof input.defaultOutfit==='object')card.defaultOutfit={name:String(input.defaultOutfit.name||'').slice(0,100),prompt:String(input.defaultOutfit.prompt||'').slice(0,6000)};
  }
  if(kind==='sample'){
    card.seed=Number.isSafeInteger(input.seed)&&input.seed>=0?input.seed:null;
    card.stylePrefix=typeof input.stylePrefix==='string'?input.stylePrefix.slice(0,3000):'';
    card.personAtEnd=input.personAtEnd!==false;
    card.outfitLineIndex=Number.isInteger(input.outfitLineIndex)&&input.outfitLineIndex>=0?input.outfitLineIndex:null;
  }
  if(kind==='outfit'&&typeof input.category==='string')card.category=input.category.slice(0,100);
  return {kind,orientation,card,thumbnail:typeof input.thumbnail==='string'?input.thumbnail:''};
}
export function cardsFor(st,kind,orientation) {
  if(kind==='character')return st.cards.characters;
  if(kind==='outfit')return st.cards.outfits;
  if(kind==='sample')return st.cards.samples[orientation==='horizontal'?'horizontal':'vertical'];
  throw new HttpError(400,'无效卡片类型。');
}
