import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {spawn,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createInterface} from 'node:readline/promises';
import {stdin,stdout} from 'node:process';
import {fileURLToPath} from 'node:url';
import {createGallery} from '../lib/gallery.mjs';
const appRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url))),base=path.dirname(appRoot);
const preview=process.argv.includes('--preview'),disable=process.argv.includes('--disable');
const dataRoot=path.resolve(process.env.KREA2_SHARE_DATA_DIR||(preview?path.join(base,'preview-data'):path.join(process.env.LOCALAPPDATA||os.homedir(),'Krea2ShareWorkbench','user-data')));
const flag=path.join(dataRoot,'gallery.json');
async function get(port,route){
 try{const r=await fetch('http://127.0.0.1:'+port+route,{signal:AbortSignal.timeout(1500),redirect:'error'});return r.ok?await r.json():null}catch{return null}
}
async function free(port){return new Promise(resolve=>{const s=net.createServer();s.once('error',()=>resolve(false));s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(()=>resolve(true)))})}
let conf=null;
try{conf=JSON.parse(await fs.readFile(flag,'utf8'))}catch{}
if(disable){
 if(!conf?.enabled){console.log('夜幕本来就未启用。');process.exit(0)}
 const h=await get(conf.port,'/health');
 if(h?.edition==='nightfall-share'){
   const dir=path.join(dataRoot,'nightfall-data');
   const expected=createHash('sha256').update(process.platform==='win32'?path.resolve(dir).toLowerCase():path.resolve(dir)).digest('hex').slice(0,24);
   if(h.stateId!==expected)throw new Error('The port belongs to another Nightfall profile; no process stopped.');
   const result=spawnSync(process.execPath,[path.join(appRoot,'addons','nightfall','src','stop.js')],{cwd:path.join(appRoot,'addons','nightfall'),stdio:'inherit',windowsHide:true,env:{...process.env,NIGHTFALL_PORT:String(conf.port),NIGHTFALL_DATA_DIR:dir,NIGHTFALL_OUTPUT_ROOT:conf.outputRoot||'',NIGHTFALL_STUDIO_URL:h.studioUrl}});
   if(result.status!==0)throw new Error('Nightfall stop not verified.');
 }
 // No gallery content, images, favorites, or database is removed.
 await fs.writeFile(flag,JSON.stringify({...conf,enabled:false},null,2)+'\n');
 console.log('已停用可选夜幕，私人画廊数据保留。');process.exit(0)
}
if(Number(process.versions.node.split('.')[0])<24)throw new Error('可选夜幕需 Node.js 24 或更新版本；主工作台仍可单独使用。');
const record=JSON.parse(await fs.readFile(path.join(dataRoot,'server-instance.json'),'utf8'));
const main=await get(record.port,'/health');
if(!main?.ok||main.edition!=='krea2-share'||main.pid!==record.pid||main.instanceId!==record.instanceId)throw new Error('请先启动此分享版工作台。');
const rl=createInterface({input:stdin,output:stdout});
try{
 console.log('夜幕是可选的本地作品画廊，不启用时不影响生图。不会扫描私人记录。');
 const answer=(await rl.question('启用可选夜幕？[y/N] ')).trim().toLowerCase();
 if(answer!=='y'&&answer!=='yes'){console.log('已跳过夜幕安装。');process.exitCode=0;returnFromFlow();}
 else{
  let out=conf?.outputRoot||'';
  const a=(await rl.question(out?'现有目录 '+out+'；回车保留，输入新目录修改，输入 - 清空：':'输入自己授权扫描的 ComfyUI 输出目录（回车=空画廊）：')).trim();
  if(a==='-')out=''; else if(a)out=path.resolve(a.replace(/^"|"$/g,''));
  if(out&&!(await fs.stat(out)).isDirectory())throw new Error('目录不存在');
  let port=Number.isInteger(conf?.port)?conf.port:(preview?7883:7880);
  for(let i=0;i<20;i++,port++){
   if(await free(port))break;
   const h=await get(port,'/health');if(h?.edition==='nightfall-share'&&conf?.enabled&&conf.port===port&&h.stateId===createHash('sha256').update(process.platform==='win32'?path.resolve(dataRoot,'nightfall-data').toLowerCase():path.resolve(dataRoot,'nightfall-data')).digest('hex').slice(0,24))break;
   if(i===19)throw new Error('没有可用画廊端口');
  }
  await fs.mkdir(dataRoot,{recursive:true});
  const draft=flag+'.tmp-'+Date.now();await fs.writeFile(draft,JSON.stringify({enabled:true,port,outputRoot:out},null,2)+'\n',{flag:'wx'});await fs.rename(draft,flag);
  const gallery=createGallery({appRoot,dataRoot,workbenchPort:record.port});
  const s=await gallery.start();
  if(!s.running||!s.url)throw new Error('夜幕没有运行');
  console.log('夜幕已启用 '+s.url);
  if(!process.argv.includes('--no-open')){
   const native=path.join(appRoot,'desktop','KreaDesktop.exe');
   if(process.platform==='win32'&&existsSync(native)){const ch=spawn(native,[s.url,path.join(dataRoot,'nightfall-webview-profile'),'gallery'],{detached:true,stdio:'ignore',windowsHide:false});ch.unref()}
  }
 }
}finally{rl.close()}
function returnFromFlow(){}
