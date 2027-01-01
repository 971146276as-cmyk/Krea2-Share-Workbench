import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomBytes, verify } from 'node:crypto';

const MAX_MANIFEST = 64 * 1024;
const MAX_PACK = 160 * 1024 * 1024;
const MAX_ASSET = 20 * 1024 * 1024;
const MAX_FILES = 1000;
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;
const HASH = /^[a-f0-9]{64}$/;
const ASSET = /^(?:[\p{L}\p{N}_-][\p{L}\p{N} ._-]{0,119}\/)*[\p{L}\p{N}_-][\p{L}\p{N} ._-]{0,119}\.(png|jpe?g|webp)$/iu;
const bytesHash = b => createHash('sha256').update(b).digest('hex');
export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k)+':'+canonical(value[k])).join(',') + '}';
}
function versionCmp(a,b) {
  if (!VERSION.test(a) || !VERSION.test(b)) throw new Error('Invalid version');
  const x=a.split('.').map(Number), y=b.split('.').map(Number);
  for(let i=0;i<3;i++) if(x[i]!==y[i]) return x[i]-y[i];
  return 0;
}
function allowedURL(s,allowLoopback=false) {
  const u=new URL(s);
  if(u.username||u.password||u.hash) throw new Error('Invalid release URL');
  const local=allowLoopback && u.protocol==='http:' && ['127.0.0.1','localhost','[::1]'].includes(u.hostname);
  if(u.protocol!=='https:' && !local) throw new Error('Release channel must use HTTPS');
  return u;
}
function validAssetName(name) {
  if(typeof name!=='string'||name.length>400||!ASSET.test(name)||name.includes('..')||name.includes('\\')||name.includes(':')||name.split('/').some(x=>x.endsWith(' ')||x.endsWith('.'))) return false;
  // Windows reserved names must not produce device writes.
  return !name.split('/').some(x=>/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(x));
}
function isImage(data,name) {
  if(/\.png$/i.test(name))return data.length>=8 && data.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if(/\.jpe?g$/i.test(name))return data.length>=4 && data[0]===255 && data[1]===216 && data[2]===255;
  return data.length>=12 && data.toString('ascii',0,4)==='RIFF' && data.toString('ascii',8,12)==='WEBP';
}
function validateCatalog(c,names){
  if(!c || c.version!==1 || !c.style || typeof c.style.id!=='string' || (c.styles!==undefined&&!Array.isArray(c.styles)) || !Array.isArray(c.characters)||!Array.isArray(c.samples?.horizontal)||!Array.isArray(c.samples?.vertical)||!Array.isArray(c.outfits))throw new Error('Invalid content catalog');
  // Updates may add/edit cards, but cannot expand model choice, change the approved style or LoRA recipe.
  const all=[c.style,...(c.styles||[]),...c.characters,...c.samples.horizontal,...c.samples.vertical,...c.outfits];
  if(all.length>MAX_FILES)throw new Error('Too many cards');
  const ids=new Set();
  for(const item of all){
    if(!item || typeof item.id!=='string'||item.id.length>160||typeof item.name!=='string'||item.name.length>240||ids.has(item.id))throw new Error('Invalid or duplicate card ID');
    ids.add(item.id);
    if(item.thumbnail){
      if(typeof item.thumbnail!=='string'||!item.thumbnail.startsWith('/content/assets/'))throw new Error('Nonlocal thumbnail');
      let file;try{file=decodeURIComponent(item.thumbnail.slice('/content/assets/'.length));}catch{throw new Error('Invalid thumbnail URL')}
      if(!validAssetName(file)||!names.has(file))throw new Error('Catalog thumbnail missing from pack');
    }
  }
}
function catalogItems(c){return [c.style,...(c.styles||[]),...c.characters,...c.samples.vertical,...c.samples.horizontal,...c.outfits]}
function assetName(item){
  if(!item.thumbnail)return null;
  if(typeof item.thumbnail!=='string'||!item.thumbnail.startsWith('/content/assets/'))throw new Error('Nonlocal thumbnail');
  const v=decodeURIComponent(item.thumbnail.slice('/content/assets/'.length));
  if(!validAssetName(v))throw new Error('Unsafe thumbnail path');
  return v;
}
// Official content is an additive layer. Stable IDs and prior asset bytes
// are immutable, even when a new manifest repeats or changes a prior ID.
// User-created cards, overrides, recipes, settings and themes live outside
// this layer and are never touched here.
async function mergeOfficial(previous,previousAssets,incoming,incomingAssets,version){
  const oldItems=catalogItems(previous),oldNames=new Set();
  for(const item of oldItems){const n=assetName(item);if(n)oldNames.add(n)}
  validateCatalog(previous,oldNames);
  const merged=structuredClone(previous),usedIds=new Set(oldItems.map(x=>x.id)),files=new Map(),fileNames=new Map();
  const oldRoot=oldNames.size?await fs.realpath(previousAssets):previousAssets;
  async function oldFile(name){
    const f=path.join(oldRoot,...name.split('/')),real=await fs.realpath(f),st=await fs.lstat(f);
    if(!real.startsWith(oldRoot+path.sep)||!st.isFile()||st.isSymbolicLink()||st.size>MAX_ASSET)throw new Error('Prior official asset missing or unsafe');
    const raw=await fs.readFile(real);
    if(!isImage(raw,name))throw new Error('Prior official asset is invalid');
    return raw;
  }
  for(const name of oldNames){
    const lower=name.toLowerCase();
    if(fileNames.has(lower))throw new Error('Prior asset name collision');
    files.set(name,await oldFile(name));fileNames.set(lower,name);
  }
  let added=0,preserved=0,renamedAssets=0;
  async function add(dst,item){
    if(usedIds.has(item.id)){preserved++;return;}
    const copy=structuredClone(item),name=assetName(item);
    if(name){
      const raw=incomingAssets.get(name);if(!raw)throw new Error('New content asset missing');
      let chosen=name, existing=fileNames.get(name.toLowerCase());
      if(existing&&bytesHash(files.get(existing))!==bytesHash(raw)){
        // Never change bytes that any existing card or local override uses.
        let seq=0;
        do{chosen='release-'+version+(seq?'-'+seq:'')+'/'+name;seq++;existing=fileNames.get(chosen.toLowerCase())}while(existing&&bytesHash(files.get(existing))!==bytesHash(raw));
        renamedAssets++;
      }
      if(!existing){files.set(chosen,raw);fileNames.set(chosen.toLowerCase(),chosen);}
      else chosen=existing;
      copy.thumbnail='/content/assets/'+chosen.split('/').map(encodeURIComponent).join('/');
    }
    dst.push(copy);usedIds.add(item.id);added++;
  }
  // The original default style stays as it was. A new official style may be
  // added by a new ID, but may not replace it.
  if(!merged.styles)merged.styles=[];
  await add(merged.styles,incoming.style);
  for(const v of incoming.styles||[])await add(merged.styles,v);
  for(const v of incoming.characters)await add(merged.characters,v);
  for(const v of incoming.samples.vertical)await add(merged.samples.vertical,v);
  for(const v of incoming.samples.horizontal)await add(merged.samples.horizontal,v);
  for(const v of incoming.outfits)await add(merged.outfits,v);
  validateCatalog(merged,new Set(files.keys()));
  let total=0;for(const b of files.values())total+=b.length;
  if(total>MAX_PACK||files.size>MAX_FILES)throw new Error('Merged content exceeds pack limits');
  return {catalog:merged,files,added,preserved,renamedAssets};
}
async function loadJson(file){return JSON.parse(await fs.readFile(file,'utf8'));}
async function atomicWrite(file,data){
  const tmp=file+'.tmp-'+randomBytes(6).toString('hex');
  await fs.writeFile(tmp,data,{flag:'wx'});
  try{await fs.rename(tmp,file)}catch(e){await fs.unlink(tmp).catch(()=>{});throw e}
}
function send(res,status,obj){
  const data=JSON.stringify(obj);
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','content-length':Buffer.byteLength(data)});
  res.end(data);
}
async function bodyJson(req,limit=8192){
  let size=0,chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>limit)throw new Error('Request too large');chunks.push(chunk)}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function getBounded(u,limit,timeout){
  const response=await fetch(u,{redirect:'error',signal:AbortSignal.timeout(timeout),headers:{accept:'application/json'}});
  if(!response.ok)throw new Error('Release host returned HTTP '+response.status);
  const length=Number(response.headers.get('content-length')||0);
  if(length>limit)throw new Error('Update exceeds size limit');
  const reader=response.body.getReader();const parts=[];let total=0;
  try{while(true){const {value,done}=await reader.read();if(done)break;total+=value.byteLength;if(total>limit)throw new Error('Update exceeds size limit');parts.push(Buffer.from(value));}}
  catch(e){await reader.cancel().catch(()=>{});throw e}
  finally{reader.releaseLock()}
  return Buffer.concat(parts,total);
}
function assertManifest(m,c,manifestUrl,allowLoopback){
  if(!m||m.schemaVersion!==1||m.type!=='content'||!VERSION.test(m.version||'')||typeof m.notes!=='string'||m.notes.length>6000||typeof m.signature!=='string'||m.signature.length>256||typeof m.publishedAt!=='string'||!Number.isFinite(Date.parse(m.publishedAt))||!m.asset||!HASH.test(m.asset.sha256||'')||!Number.isSafeInteger(m.asset.size)||m.asset.size<1||m.asset.size>MAX_PACK)throw new Error('Invalid release manifest');
  if(m.skill!==undefined&&(!m.skill||!VERSION.test(m.skill.version||'')||typeof m.skill.notes!=='string'||m.skill.notes.length>2000))throw new Error('Invalid skill update notice');
  const unsigned={...m};delete unsigned.signature;
  if(!verify(null,Buffer.from(canonical(unsigned)),c.publisherPublicKey,Buffer.from(m.signature,'base64')))throw new Error('Release signature verification failed');
  const u=allowedURL(new URL(m.asset.url,manifestUrl).href,allowLoopback);
  if(u.origin!==manifestUrl.origin)throw new Error('Update payload must be on the release origin');
  return u;
}
export function createUpdater({appRoot,dataRoot,allowLoopback=false}){
  const bundled=path.join(appRoot,'content'), root=path.join(dataRoot,'updates'), packs=path.join(root,'packs'), pointer=path.join(root,'active.json');
  let cachedManifest=null,cachedAt=0,checking=null,installing=false;
  async function release(){return loadJson(path.join(appRoot,'release.json'))}
  async function channel(){return loadJson(path.join(appRoot,'channel.json'))}
  async function active(){
    try{
      const m=await loadJson(pointer);
      if(!m||!VERSION.test(m.version||'')||!HASH.test(m.sha256||'')||m.directory!==m.version+'-'+m.sha256.slice(0,16))return null;
      const dir=path.join(packs,m.directory);
      const st=await fs.lstat(dir);if(!st.isDirectory()||st.isSymbolicLink())return null;
      const catalogStat=await fs.lstat(path.join(dir,'catalog.json'));if(!catalogStat.isFile()||catalogStat.isSymbolicLink())return null;
      return {...m,dir};
    }catch{return null}
  }
  async function current(){
    const r=await release();const a=await active();
    return a&&versionCmp(a.version,r.version)>0?a.version:r.version;
  }
  async function skillInfo(m,c){
    const currentSkillVersion=(await release()).skillVersion;
    const latest=m?.skill?.version;
    if(!VERSION.test(currentSkillVersion||'')||!VERSION.test(latest||''))return {};
    let skillUrl='';
    try{const u=new URL(c.skillReleasePage);if(u.protocol==='https:'&&u.hostname==='github.com'&&!u.username&&!u.password&&!u.search&&!u.hash&&/^\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/releases\/?$/.test(u.pathname))skillUrl=u.href}catch{}
    return {currentSkillVersion,skillVersion:latest,skillAvailable:versionCmp(latest,currentSkillVersion)>0,skillUrl,skillNotes:m.skill.notes};
  }
  async function check(force=false){
    const cur=await current(), c=await channel();
    if(c.schemaVersion!==1||!c.manifestUrl)return {configured:false,currentVersion:cur,available:false,reason:'尚未配置发布渠道'};
    if(typeof c.publisherPublicKey!=='string')throw new Error('Publisher public key missing');
    if(!force&&cachedManifest&&Date.now()-cachedAt<30000){
      const m=cachedManifest;return {configured:true,currentVersion:cur,available:versionCmp(m.version,cur)>0,version:m.version,notes:m.notes,publishedAt:m.publishedAt,...await skillInfo(m,c)};
    }
    if(!checking){
      checking=(async()=>{
        const u=allowedURL(c.manifestUrl,allowLoopback);
        const b=await getBounded(u,MAX_MANIFEST,10000);
        const m=JSON.parse(b.toString('utf8'));
        assertManifest(m,c,u,allowLoopback);
        cachedManifest=m;cachedAt=Date.now();
      })().finally(()=>checking=null);
    }
    await checking;
    const m=cachedManifest;
    return {configured:true,currentVersion:cur,available:versionCmp(m.version,cur)>0,version:m.version,notes:m.notes,publishedAt:m.publishedAt,...await skillInfo(m,c)};
  }
  async function install(version){
    if(installing)throw new Error('Another update is in progress');
    installing=true;
    try{
      if(typeof version!=='string'||!VERSION.test(version))throw new Error('Invalid requested version');
      const result=await check(true);
      if(!result.configured||!result.available||result.version!==version)throw new Error('Requested update is no longer available');
      const c=await channel(), m=cachedManifest, manifestURL=allowedURL(c.manifestUrl,allowLoopback);
      const u=assertManifest(m,c,manifestURL,allowLoopback);
      const payload=await getBounded(u,Math.min(m.asset.size,MAX_PACK),120000);
      if(payload.length!==m.asset.size||bytesHash(payload)!==m.asset.sha256)throw new Error('Update integrity check failed');
      const pack=JSON.parse(payload.toString('utf8'));
      if(!pack||pack.schemaVersion!==1||pack.version!==version||!Array.isArray(pack.assets)||pack.assets.length>MAX_FILES)throw new Error('Invalid content pack');
      const names=new Set(),lower=new Set(),assets=new Map();
      let total=0;
      for(const a of pack.assets){
        if(!a||!validAssetName(a.path)||lower.has(a.path.toLowerCase())||!HASH.test(a.sha256||'')||typeof a.data!=='string'||a.data.length>Math.ceil(MAX_ASSET/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(a.data))throw new Error('Invalid content asset');
        const raw=Buffer.from(a.data,'base64');total+=raw.length;
        if(raw.length>MAX_ASSET||total>MAX_PACK||bytesHash(raw)!==a.sha256||!isImage(raw,a.path))throw new Error('Invalid image asset');
        names.add(a.path);lower.add(a.path.toLowerCase());assets.set(a.path,raw);
      }
      validateCatalog(pack.catalog,names);
      const previous=await active();
      const sourceRoot=previous?.dir||bundled;
      const source=await loadJson(path.join(sourceRoot,'catalog.json'));
      const merged=await mergeOfficial(source,path.join(sourceRoot,'assets'),pack.catalog,assets,version);
      await fs.mkdir(packs,{recursive:true});
      const directory=version+'-'+m.asset.sha256.slice(0,16);
      const target=path.join(packs,directory);
      // Build in a new directory; update the pointer only when every file is verified and written.
      const temp=await fs.mkdtemp(path.join(packs,'.pack-'));
      await fs.mkdir(path.join(temp,'assets'),{recursive:true});
      for(const [name,buf] of merged.files){
        const dest=path.join(temp,'assets',...name.split('/'));
        await fs.mkdir(path.dirname(dest),{recursive:true});
        await fs.writeFile(dest,buf,{flag:'wx'});
      }
      await fs.writeFile(path.join(temp,'catalog.json'),JSON.stringify(merged.catalog,null,2)+'\n',{flag:'wx'});
      // Version+digest directory is immutable. If retry finds it present, fail safely rather than trust external edits.
      await fs.rename(temp,target);
      await atomicWrite(pointer,JSON.stringify({schemaVersion:1,version,sha256:m.asset.sha256,directory},null,2)+'\n');
      return {ok:true,version,reload:true,added:merged.added,preserved:merged.preserved,renamedAssets:merged.renamedAssets};
    }finally{installing=false}
  }
  return {
    async catalogPath(){const a=await active();return a?path.join(a.dir,'catalog.json'):path.join(bundled,'catalog.json')},
    async assetRoot(){const a=await active();return a?path.join(a.dir,'assets'):path.join(bundled,'assets')},
    async handle(req,res,url){
      const p=url.pathname;
      if(p!=='/api/update/check'&&p!=='/api/update/install')return false;
      try{
        if(p==='/api/update/check'&&req.method==='GET'){send(res,200,await check(url.searchParams.get('force')==='1'));return true;}
        if(p==='/api/update/install'&&req.method==='POST'){
          const body=await bodyJson(req);
          send(res,200,await install(body.version));return true;
        }
        send(res,405,{error:'Method not allowed'});
      }catch(e){send(res,400,{error:e instanceof Error?e.message:'Update failed'});}
      return true;
    }
  };
}


