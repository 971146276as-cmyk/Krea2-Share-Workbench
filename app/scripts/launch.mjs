import fs from 'node:fs/promises';
import { openSync, closeSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import { createHash } from 'node:crypto';

const appRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const base=path.dirname(appRoot),preview=process.argv.includes('--preview'),noOpen=process.argv.includes('--no-open');
const stableRoot=path.join(process.env.LOCALAPPDATA||os.homedir(),'Krea2ShareWorkbench','user-data');
const dataRoot=path.resolve(process.env.KREA2_SHARE_DATA_DIR||(preview?path.join(base,'preview-data'):stableRoot));
const instanceId=createHash('sha256').update(path.resolve(appRoot)+'\0'+path.resolve(dataRoot)).digest('hex').slice(0,16);
const program=JSON.parse(await fs.readFile(path.join(appRoot,'release.json'),'utf8'));
const preferred=Number(process.env.KREA2_SHARE_PORT|| (preview?3825:3819));
if(!Number.isInteger(preferred)||preferred<1024||preferred>65535)throw new Error('Invalid workbench port');
if(!preview&&!process.env.KREA2_SHARE_DATA_DIR){
 const legacy=path.join(base,'krea2-share-data');
 if(!existsSync(path.join(dataRoot,'state.json'))&&existsSync(path.join(legacy,'state.json'))){
  let legacyActive=false;
  try{const old=JSON.parse(await fs.readFile(path.join(legacy,'server-instance.json'),'utf8'));if(Number.isInteger(old.pid)){process.kill(old.pid,0);legacyActive=true}}catch{}
  if(legacyActive)throw new Error('Old share workbench may still be running; stop it before migrating personal data.');
  await fs.mkdir(dataRoot,{recursive:true});
  for(const name of ['state.json','card-images','updates','theme-images','background-images']){
   const from=path.join(legacy,name),to=path.join(dataRoot,name);
   if(existsSync(from)&&!existsSync(to))await fs.cp(from,to,{recursive:true,errorOnExist:true,force:false});
  }
 }
}
await fs.mkdir(dataRoot,{recursive:true});
const logPath=path.join(dataRoot,'workbench-server.log');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function health(port){
 try{
   const r=await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1200)});
   if(!r.ok)return null;
   const j=await r.json();
   return j?.ok&&j.edition==='krea2-share'?j:null;
 }catch{return null}
}
function free(port){return new Promise(resolve=>{
 const s=net.createServer();
 s.once('error',()=>resolve(false));
 s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(()=>resolve(true)));
});}
let port=preferred,existing=null;
const instanceFile=path.join(dataRoot,'server-instance.json');
try{
 const prior=JSON.parse(await fs.readFile(instanceFile,'utf8'));
 if(Number.isInteger(prior.port)){
  const h=await health(prior.port);
  if(h&&h.pid===prior.pid&&h.instanceId===prior.instanceId){
   if(h.version!==program.version||h.instanceId!==instanceId)throw new Error('Another version is using this personal data. Stop that share workbench first.');
   port=prior.port;existing=h;
  }
 }
}catch(e){if(e.message.startsWith('Another version'))throw e;}
for(let i=0;!existing&&i<10;i++){
 if(port>65535)throw new Error('No free local port');
 if(await free(port))break;
 const h=await health(port);
 if(h&&h.version===program.version&&h.instanceId===instanceId){existing=h;break;}
 if(i===9)throw new Error('No free local port');
 port++;
}
if(port!==preferred)console.log('原端口被占用，分享版使用 '+port+'，未关闭其他应用。');
if(!existing){
 const log=openSync(logPath,'a');
 const child=spawn(process.execPath,[path.join(appRoot,'server.mjs')],{
   cwd:appRoot,detached:true,windowsHide:true,stdio:['ignore',log,log],
   env:{...process.env,KREA2_SHARE_PORT:String(port),KREA2_SHARE_DATA_DIR:dataRoot}
 });
 child.unref();closeSync(log);
 await fs.writeFile(instanceFile,JSON.stringify({pid:child.pid,port,instanceId,version:program.version,startedAt:new Date().toISOString()},null,2));
 let ok=null;
 for(let i=0;i<36;i++){ok=await health(port);if(ok&&ok.instanceId===instanceId&&ok.pid===child.pid)break;ok=null;await sleep(350)}
 if(!ok)throw new Error('分享版启动未确认，请查看日志 '+logPath);
}
const url='http://127.0.0.1:'+port;
console.log('Krea2 分享版已启动：'+url);
if(!noOpen){
 if(process.platform==='win32'){
  const native=path.join(appRoot,'desktop','KreaDesktop.exe');
  if(existsSync(native)&&!process.argv.includes('--browser')){
   const child=spawn(native,[url,path.join(dataRoot,'webview-profile'),'workbench'],{detached:true,stdio:'ignore',windowsHide:false});
   child.unref();
  }else{
  const edge=path.join(process.env['ProgramFiles(x86)']||'C:\\Program Files (x86)','Microsoft','Edge','Application','msedge.exe');
  if(existsSync(edge)){
   const child=spawn(edge,['--app='+url,'--inprivate','--disable-sync','--disable-signin','--user-data-dir='+path.join(dataRoot,'browser-profile'),'--no-first-run'],{detached:true,stdio:'ignore',windowsHide:false});
   child.unref();
  }else{
   const child=spawn(process.env.ComSpec||'cmd.exe',['/d','/c','start','',url],{detached:true,stdio:'ignore',windowsHide:true});child.unref();
  }
  }
 }else console.log('请在浏览器打开 '+url);
}
