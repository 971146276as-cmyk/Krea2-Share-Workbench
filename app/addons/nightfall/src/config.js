import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, resolve, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = fileURLToPath(new URL('../', import.meta.url));
export const EDITION = 'nightfall-share';
function inside(root, path) { const r=relative(resolve(root),resolve(path));return r!=='..'&&!r.startsWith('..'+sep)&&!isAbsolute(r); }
function key(path) { const p=resolve(path);return process.platform==='win32'?p.toLowerCase():p; }
function localPath(value, label) {
  if (!isAbsolute(value) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value)) || value.includes('\0')) throw new Error(label + '必须为本机完整路径');
  return resolve(value);
}
export function safePort(value, label) {
  if(!/^\d{1,5}$/.test(String(value)) || +value<1 || +value>65535) throw new Error(label+'端口无效');
  return +value;
}
export function localStudioUrl(raw) {
  let u;
  try {u=new URL(raw);} catch {throw new Error('工作台地址必须为本机 HTTP 地址');}
  if (u.protocol!=='http:' || !['127.0.0.1','localhost'].includes(u.hostname) || u.username || u.password || u.pathname!=='/' || u.search || u.hash) throw new Error('工作台地址仅支持本机 HTTP 端口');
  const port=u.port || '80';
  return 'http://127.0.0.1:'+safePort(port,'工作台');
}
export function resolveConfig(env=process.env) {
  const port=safePort(env.NIGHTFALL_PORT || '7880','夜幕');
  const rawState=env.NIGHTFALL_DATA_DIR || env.NIGHTFALL_STATE_DIR || join(env.LOCALAPPDATA || join(homedir(),'.local','share'),'Krea2StudioShare','Nightfall',String(port));
  const data=localPath(rawState,'夜幕数据目录');
  if (inside(project,data) || inside(data,project)) throw new Error('夜幕数据目录必须独立于应用目录');
  const root=env.NIGHTFALL_OUTPUT_ROOT ? localPath(env.NIGHTFALL_OUTPUT_ROOT,'素材目录') : null;
  if (root && (inside(project,root) || inside(data,root))) throw new Error('不能将应用或缓存作为素材库');
  const studioUrl=localStudioUrl(env.NIGHTFALL_STUDIO_URL || 'http://127.0.0.1:'+(env.NIGHTFALL_WORKBENCH_PORT || '3819'));
  const stateId=createHash('sha256').update(key(data)).digest('hex').slice(0,24);
  return {port,data,root,studioUrl,stateId};
}
// Never claim an unrelated existing gallery database/cache. The share edition
// creates its own marker. No user data is migrated into the addon automatically.
export function initializeStateDir(config) {
  const {data}=config;
  mkdirSync(data,{recursive:true});
  if (key(realpathSync(data))!==key(data) || !statSync(data).isDirectory()) throw new Error('夜幕数据目录必须是非链接目录');
  const marker=join(data,'.nightfall-share-state');
  if (existsSync(marker)) {
    if (key(realpathSync(marker))!==key(marker) || readFileSync(marker,'utf8').trim()!=='nightfall-share-v1') throw new Error('无法识别夜幕分享版数据目录');
  } else {
    if (readdirSync(data).length) throw new Error('夜幕数据目录已有其他文件；请指定一个独立空目录，原版数据不迁移');
    writeFileSync(marker,'nightfall-share-v1\n',{flag:'wx'});
  }
  for (const name of ['cinema.sqlite','cinema.sqlite-shm','cinema.sqlite-wal','service.pid','service.stop','service.log','thumbs']) {
    const path=join(data,name);
    if (existsSync(path) && (key(realpathSync(path))!==key(path) || (name==='thumbs' ? !statSync(path).isDirectory() : !statSync(path).isFile()))) throw new Error('夜幕数据目录包含异常链接或文件类型');
  }
  return config;
}
