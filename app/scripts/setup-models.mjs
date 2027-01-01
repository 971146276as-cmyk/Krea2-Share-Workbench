import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

const appRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const manifestFile = path.join(appRoot, 'content', 'model-manifest.json');
const categories = new Set(['diffusion_models', 'text_encoders', 'vae', 'loras']);
const say = console.log;
const gb = n => (n / (1024 ** 3)).toFixed(2) + ' GiB';
function isBelow(parent, candidate) {
  const rel = path.relative(parent, candidate);
  return rel && !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}
function validSegment(x) {
  return typeof x === 'string' && x.length > 0 && x !== '.' && x !== '..' &&
    !/[<>:"/\\|?*\x00-\x1f]/.test(x) && !/[ .]$/.test(x) &&
    !/^(?:CON|NUL|PRN|AUX|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(x);
}
function checkedEntry(m) {
  const pieces = typeof m.relativePath === 'string' ? m.relativePath.split('/') : [];
  if (pieces.length < 2 || !categories.has(pieces[0]) || !pieces.every(validSegment) ||
      !pieces.at(-1).endsWith('.safetensors') || !Number.isSafeInteger(m.bytes) || m.bytes < 1 ||
      typeof m.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(m.sha256)) {
    throw new Error('依赖清单包含不安全的路径、大小或校验值。');
  }
  const names = [pieces.at(-1)];
  if (m.publisherFilename !== undefined && validSegment(m.publisherFilename) && m.publisherFilename.endsWith('.safetensors'))
    names.push(m.publisherFilename);
  if (m.filename && m.filename !== pieces.at(-1)) throw new Error('依赖文件名称不一致。');
  return {...m, pieces, names:[...new Set(names)], sha256:m.sha256.toLowerCase()};
}
export function validateManifest(manifest) {
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.models) ||
      !manifest.models.length || manifest.models.length > 64) throw new Error('模型清单无效。');
  const entries = manifest.models.map(checkedEntry);
  const paths = entries.map(x => x.relativePath.toLowerCase());
  if (new Set(paths).size !== paths.length) throw new Error('清单包含重复目标。');
  return entries;
}
async function getStat(p) {
  try {return await fs.lstat(p);} catch(e) {if(e.code === 'ENOENT')return null; throw e;}
}
async function plainFile(p) {
  try {
    const s = await fs.stat(p);
    return s.isFile() ? s : null;
  } catch(e) { if(e.code === 'ENOENT'||e.code === 'ENOTDIR') return null; throw e; }
}
async function directory(p) {
  try {return (await fs.stat(p)).isDirectory();} catch(e) {if(e.code === 'ENOENT'||e.code === 'ENOTDIR')return false;throw e;}
}
export async function locateComfyRoot(chosen) {
  const input = path.resolve(chosen.trim().replace(/^"(.*)"$/,'$1'));
  for (const p of [input,path.join(input,'ComfyUI')]) {
    if (await plainFile(path.join(p,'main.py')) && await directory(path.join(p,'models'))) {
      return {comfyRoot: await fs.realpath(p), modelsRoot: await fs.realpath(path.join(p,'models'))};
    }
  }
  throw new Error('请选择已经安装的 ComfyUI 根目录（包含 main.py 和 models），或者其 Windows Portable 上一级。脚本不会安装 Python 或显卡运行时。');
}
async function sha256(p) {
  const h=createHash('sha256');
  for await (const b of createReadStream(p, {highWaterMark: 8 * 1024 * 1024})) h.update(b);
  return h.digest('hex');
}
async function matchFile(p,m) {
  const s = await plainFile(p);
  if (!s) return 'missing';
  if (s.size !== m.bytes) return 'size-mismatch';
  return (await sha256(p)) === m.sha256 ? 'verified' : 'hash-mismatch';
}
async function checkParent(modelsRoot,pieces,{create=false}={}) {
  // The chosen models root may itself be a user-controlled junction; its real path
  // is resolved before any operations. Do not follow other junctions outside it.
  let current = modelsRoot;
  for (const token of pieces.slice(0,-1)) {
    const next=path.join(current,token);
    if(!isBelow(modelsRoot,next)) throw new Error('目标路径越界。');
    let meta = await getStat(next);
    if(!meta) {
      if(!create) {
        current=next;
        continue;
      }
      await fs.mkdir(next).catch(e=>{if(e.code!=='EEXIST')throw e;});
      meta=await getStat(next);
    }
    if(!meta.isDirectory() || meta.isSymbolicLink()) throw new Error('目标目录为文件或额外链接；请先手动检查：'+next);
    const real=await fs.realpath(next);
    if(!isBelow(modelsRoot,real)) throw new Error('目标目录的真实位置越界。');
    current=real;
  }
  return current;
}
async function candidates(source,m) {
  if (!source) return [];
  const root=await fs.realpath(source);
  const options = [];
  for (const base of [root,path.join(root,'models'),path.join(root,'ComfyUI','models')]) {
    options.push(path.join(base,...m.pieces));
    // Also recognize an original publisher filename in the target's relative folder.
    for(const n of m.names)options.push(path.join(base,...m.pieces.slice(0,-1),n));
  }
  for(const n of m.names)options.push(path.join(root,n));
  return [...new Set(options)];
}
async function findSource(source,m,logger) {
  for(const candidate of await candidates(source,m)) {
    const s=await plainFile(candidate);
    if(!s)continue;
    if(s.size!==m.bytes) {
      logger('  来源大小不匹配，跳过：'+path.basename(candidate));
      continue;
    }
    logger('  正在校验来源 SHA-256：'+path.basename(candidate));
    const match = await matchFile(candidate,m);
    if(match === 'verified') return candidate;
    logger('  来源 SHA-256 不匹配，跳过：'+path.basename(candidate));
  }
  return null;
}
export async function inspectModels(modelsRoot,manifest,sourceRoot=null,logger=say) {
  const base=await fs.realpath(modelsRoot);
  if (!await directory(base)) throw new Error('models 目录无效。');
  if(sourceRoot && !await directory(sourceRoot))throw new Error('模型来源文件夹不存在或不是目录。');
  const entries=validateManifest(manifest), rows=[];
  for(const m of entries) {
    const parent=await checkParent(base,m.pieces);
    const target=path.join(parent,m.pieces.at(-1));
    let state, source=null, problem=null;
    const st=await getStat(target);
    if(st?.isSymbolicLink()) {
      state='blocked-existing';
      problem='目标是链接，脚本不会覆盖或写入链接。';
    } else if(st) {
      logger('检查 '+m.relativePath+' ('+gb(m.bytes)+')');
      state=await matchFile(target,m);
      if(state!=='verified'){state='blocked-existing';problem='目标现有文件不匹配，保留原文件；请手动核对。'}
    } else {
      const sourcePath=await findSource(sourceRoot,m,logger);
      state=sourcePath?'copy-ready':'missing';
      source=sourcePath;
    }
    const row={m,target,state,source,problem};rows.push(row);
    logger('  '+state+' '+m.relativePath+(problem?' — '+problem:''));
    if(state==='missing') {
      logger('  请从原作者/官方页面合法下载（不自动登录）：'+m.sourcePage);
      if(m.publisherFilename && m.publisherFilename!==m.filename) logger('  原始文件名：'+m.publisherFilename+'，导入后使用：'+m.filename);
      logger('  预期 SHA-256：'+m.sha256);
    }
  }
  return {modelsRoot:base,rows};
}
async function copyOne(base,row,logger) {
  const m=row.m, parent=await checkParent(base,m.pieces,{create:true}), target=path.join(parent,m.pieces.at(-1));
  if(await getStat(target)) {
    logger('目标在检查之后已出现，未覆盖：'+m.relativePath);
    return {state:'blocked-existing',target};
  }
  const temporary=path.join(parent,'.krea2-setup-'+randomBytes(10).toString('hex')+'.partial');
  let ownsTemp=false;
  try {
    logger('复制并校验 '+m.relativePath+' ('+gb(m.bytes)+')');
    // Open exclusively first. Copy to this run's unique name, then verify bytes.
    const h=await fs.open(temporary,'wx');
    ownsTemp=true;
    await h.close();
    await fs.copyFile(row.source,temporary,0);
    if(await matchFile(temporary,m)!=='verified') throw new Error('复制后的大小或 SHA-256 不匹配。');
    // NTFS hard-link commit creates the target atomically and fails if it exists.
    // Never fall back to overwrite-prone rename/copy. On filesystems without link
    // support, report failure; the recipient can import manually.
    const verifiedParent=await checkParent(base,m.pieces);
    if(path.relative(parent,verifiedParent)!=='')throw new Error('目标目录在复制期间变化，已停止。');
    await fs.link(temporary,target);
    logger('已校验并安装：'+m.relativePath);
    return {state:'installed',target};
  } catch(e) {
    logger('安装未完成：'+m.relativePath+'；'+e.message);
    return {state:'copy-error',target,problem:e.message};
  } finally {
    if(ownsTemp)await fs.unlink(temporary).catch(e=>{logger('临时文件未能清理（仅本次创建的文件）：'+temporary+'；'+e.message);});
  }
}
export async function installReady(plan,logger=say) {
  const entries=plan.rows.filter(r=>r.state==='copy-ready');
  const needed=entries.reduce((n,r)=>n+BigInt(r.m.bytes),0n);
  if(!entries.length)return plan;
  const space=await fs.statfs(plan.modelsRoot,{bigint:true});
  if(space.bavail*space.bsize < needed)throw new Error('目标盘空间不足，需要 '+gb(Number(needed))+' 的可用空间。');
  for(const row of entries)Object.assign(row,await copyOne(plan.modelsRoot,row,logger));
  return plan;
}
function outputSummary(plan) {
  const summary={total:plan.rows.length,verified:0,installed:0,copyReady:0,missing:0,blocked:0,copyError:0};
  for(const row of plan.rows) {
    const key=({'verified':'verified','installed':'installed','copy-ready':'copyReady','missing':'missing','blocked-existing':'blocked','copy-error':'copyError'})[row.state];
    if(key)summary[key]++;
  }
  console.log('结果：'+JSON.stringify(summary));
  const ok=summary.verified+summary.installed===summary.total;
  if(!ok)console.log('尚未完整就绪。未覆盖任何现有文件；请按原作者链接补齐，重启 ComfyUI 后检查连接。');
  return ok;
}
function options(argv) {
  const opts={copy:false,interactive:false,help:false};
  for(let i=0;i<argv.length;i++){
    const a=argv[i];
    if(a==='--copy')opts.copy=true;
    else if(a==='--dry-run')opts.dryRun=true;
    else if(a==='--interactive')opts.interactive=true;
    else if(a==='--help'||a==='-h')opts.help=true;
    else if(a==='--comfy'||a==='--source'){
      if(!argv[i+1]||argv[i+1].startsWith('--'))throw new Error('参数缺少文件夹：'+a);
      opts[a==='--comfy'?'comfy':'source']=argv[++i];
    }else throw new Error('未知参数：'+a);
  }
  if(opts.copy&&opts.dryRun)throw new Error('--copy 与 --dry-run 不能同时使用。');
  if(!argv.length)opts.interactive=true;
  return opts;
}
async function main() {
  const opts=options(process.argv.slice(2));
  if(opts.help){console.log('node app/scripts/setup-models.mjs --comfy "<ComfyUI>" [--source "<现有 ComfyUI/models/下载目录>"] [--dry-run|--copy]\n不指定 --copy 默认只校验；--interactive 可引导并确认。不会自动下载或覆盖。');return;}
  let rl;
  try{
    if(opts.interactive){
      rl=createInterface({input:stdin,output:stdout});
      if(!opts.comfy)opts.comfy=(await rl.question('已安装的 ComfyUI 根目录（含 main.py 和 models）: ')).trim();
      if(!opts.source)opts.source=(await rl.question('现有模型目录或合法下载文件夹（回车跳过）: ')).trim().replace(/^"(.*)"$/,'$1');
    }
    if(!opts.comfy)throw new Error('请提供 --comfy "<已安装的 ComfyUI 根目录>"，或 --interactive。');
    const {comfyRoot,modelsRoot}=await locateComfyRoot(opts.comfy);
    console.log('ComfyUI：'+comfyRoot+'\n模型实际目录：'+modelsRoot);
    if(opts.source)opts.source=path.resolve(opts.source);
    if(opts.copy&&!opts.source)throw new Error('--copy 必须显式提供 --source。');
    const manifest=JSON.parse(await fs.readFile(manifestFile,'utf8'));
    console.log('正在只读校验模型，约 '+gb(manifest.totalBytes||0)+'，较大文件可能花几分钟。此工具不联网、不下载、不修改应用设置。');
    const plan=await inspectModels(modelsRoot,manifest,opts.source||null);
    let copy=opts.copy;
    if(!copy&&!opts.dryRun&&rl&&opts.source&&plan.rows.some(r=>r.state==='copy-ready')){
      const answer=(await rl.question('是否仅复制 SHA-256 已验证且目标不存在的缺失文件？会占用磁盘空间，[y/N]：')).trim().toLowerCase();
      copy=answer==='y'||answer==='yes';
    }
    if(copy)await installReady(plan);
    else console.log('仅检查，未写入；如需安装，使用 --copy 或在交互式流程确认。');
    if(!outputSummary(plan))process.exitCode=1;
  }finally{rl?.close();}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)
  main().catch(e=>{console.error('错误：'+e.message);process.exitCode=2;});
