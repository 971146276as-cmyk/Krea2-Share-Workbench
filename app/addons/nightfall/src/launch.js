import {spawn} from 'node:child_process';
import {openSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {project} from './jobs.js';
import {resolveConfig, initializeStateDir, EDITION} from './config.js';
const config=resolveConfig();
const url='http://127.0.0.1:'+config.port;
async function check() {
  try {
    const res=await fetch(url+'/health',{redirect:'manual',signal:AbortSignal.timeout(1000)});
    const s=res.ok?await res.json():null;
    if(s?.edition===EDITION && s?.stateId===config.stateId && s?.studioUrl===config.studioUrl) return true;
    throw new Error('occupied');
  }catch(e){if(e.cause?.code==='ECONNREFUSED')return false;throw new Error('夜幕端口已占用、配置不符或无响应；未停止其他任何进程。');}
}
try{
  if(await check())console.log(url+'/');
  else{
    initializeStateDir(config);
    const log=openSync(join(config.data,'service.log'),'a');
    const child=spawn(process.execPath,[join(project,'server.mjs')],{cwd:project,detached:true,windowsHide:true,stdio:['ignore',log,log]});
    closeSync(log);let exited=false;
    child.once('exit',()=>{exited=true;});child.once('error',()=>{exited=true;});child.unref();
    let ready=false;
    for(let i=0;i<160;i++){
      await delay(200);
      if(await check()){ready=true;break;}
      if(exited)break;
    }
    if(!ready)throw new Error('夜幕启动失败，请检查独立数据目录中的 service.log');
    console.log(url+'/');
  }
}catch(e){console.error(e.message);process.exitCode=1;}
