import fs from 'node:fs/promises';
import {openSync,closeSync} from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {createHash} from 'node:crypto';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const edition='nightfall-share';
const fileName='gallery.json';
function validPort(p){return Number.isInteger(p)&&p>=1024&&p<=65535}
async function health(port,stateId,studioUrl){
 try{
  const res=await fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(1000),redirect:'error'});
  if(!res.ok)return null;
  const data=await res.json();
  return data?.ok&&data.edition===edition&&data.stateId===stateId&&data.studioUrl===studioUrl?data:null;
 }catch{return null}
}
function free(port){return new Promise(resolve=>{const s=net.createServer();s.once('error',()=>resolve(false));s.listen({host:'127.0.0.1',port,exclusive:true},()=>s.close(()=>resolve(true)))})}
export function createGallery({appRoot,dataRoot,workbenchPort}){
 const folder=path.resolve(appRoot,'addons','nightfall'),entry=path.join(folder,'server.mjs'),flag=path.join(dataRoot,fileName),galleryData=path.join(dataRoot,'nightfall-data');
 let launching=null;
 const stateId=createHash('sha256').update(process.platform==='win32'?path.resolve(galleryData).toLowerCase():path.resolve(galleryData)).digest('hex').slice(0,24);
 const studioUrl=()=> 'http://127.0.0.1:'+(typeof workbenchPort==='function'?workbenchPort():workbenchPort);
 async function config(){
  try{const raw=JSON.parse(await fs.readFile(flag,'utf8'));if(raw.enabled!==true||!validPort(raw.port))return null;return {port:raw.port,outputRoot:typeof raw.outputRoot==='string'?raw.outputRoot:''};}
  catch{return null}
 }
 async function status(){
  let installed=false;try{const s=await fs.lstat(entry);installed=s.isFile()&&!s.isSymbolicLink()}catch{}
  const c=await config();
  if(!installed)return {installed:false,enabled:false,running:false,url:null,port:null,message:'未包含可选夜幕组件'};
  if(!c)return {installed:true,enabled:false,running:false,url:null,port:null,message:'可选夜幕未启用，可运行安装可选夜幕.cmd'};
  const h=await health(c.port,stateId,studioUrl());
  return {installed:true,enabled:true,running:!!h,url:h?'http://127.0.0.1:'+c.port:null,port:c.port,message:h?'夜幕已启动':'夜幕已启用，尚未启动'};
 }
 async function start(){
   if(launching)return launching;
   launching=(async()=>{
    const s=await status(),c=await config();
    if(!s.installed||!s.enabled||!c)throw new Error('请先启用可选夜幕组件');
    if(s.running)return s;
    if(!await free(c.port))throw new Error('夜幕端口已被其他应用占用，未关闭任何进程；请重新运行可选安装选择端口');
    const w=typeof workbenchPort==='function'?workbenchPort():workbenchPort;
    if(!validPort(w))throw new Error('当前工作台端口无效');
    await fs.mkdir(galleryData,{recursive:true});
    if(c.outputRoot&&(!path.isAbsolute(c.outputRoot)||(await fs.stat(c.outputRoot)).isDirectory()!==true))throw new Error('夜幕输出目录无效');
    const log=openSync(path.join(dataRoot,'nightfall-launch.log'),'a');
    const child=spawn(process.execPath,[entry],{
      cwd:folder,detached:true,windowsHide:true,stdio:['ignore',log,log],
      env:{...process.env,NIGHTFALL_PORT:String(c.port),NIGHTFALL_DATA_DIR:galleryData,NIGHTFALL_STATE_DIR:galleryData,
        NIGHTFALL_OUTPUT_ROOT:c.outputRoot,NIGHTFALL_STUDIO_URL:'http://127.0.0.1:'+w,NIGHTFALL_WORKBENCH_PORT:String(w)}
    });child.unref();closeSync(log);
    for(let i=0;i<48;i++){const h=await health(c.port,stateId,studioUrl());if(h)return status();await sleep(250)}
    throw new Error('夜幕启动未确认，请检查可选组件安装指南与日志');
   })().finally(()=>{launching=null});
   return launching;
 }
 return {status,start};
}

