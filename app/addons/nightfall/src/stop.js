import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {resolveConfig, EDITION} from './config.js';
const config=resolveConfig();
async function status(){
  try{const r=await fetch('http://127.0.0.1:'+config.port+'/health',{redirect:'manual',signal:AbortSignal.timeout(1000)});return r.ok?await r.json():null;}catch{return null;}
}
try{
  const current=await status();
  if(!current){console.log('夜幕服务未运行');}
  else{
    if(current.edition!==EDITION || current.stateId!==config.stateId)throw new Error('不是此分享版夜幕实例；未停止任何进程');
    const pid=(await readFile(join(config.data,'service.pid'),'utf8')).trim();
    if(!/^\d+$/.test(pid)||Number(pid)!==current.pid)throw new Error('实例校验失败；未停止任何进程');
    await writeFile(join(config.data,'service.stop'),pid);
    let stopped=false;
    for(let i=0;i<30;i++){await delay(150);if(!(await status())){stopped=true;break;}}
    if(!stopped)throw new Error('未收到关闭回执；未强制结束任何进程');
    console.log('夜幕服务已关闭');
  }
}catch(e){console.error(e.message);process.exitCode=1;}
