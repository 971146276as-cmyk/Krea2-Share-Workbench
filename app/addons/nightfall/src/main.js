import {createCinema} from './server.js';
import {python} from './jobs.js';
import {resolveConfig, initializeStateDir} from './config.js';
import {spawnSync} from 'node:child_process';
import {writeFileSync, watchFile, readFileSync, unwatchFile} from 'node:fs';
import {join} from 'node:path';
let app;
try {
  const config=initializeStateDir(resolveConfig());
  const check=(code)=>spawnSync(python,['-B','-X','utf8','-c',code],{windowsHide:true,timeout:8000,stdio:'ignore'}).status===0;
  const images=check('from PIL import features; assert features.check("webp")');
  const videos=images && check('import av');
  const mediaSupport={images,videos};
  if (!images) console.log('可选媒体组件未安装：仍可浏览原图、搜索文件名和收藏。详见 README.md。');
  else if(!videos) console.log('PyAV 未安装：图片功能正常，视频封面和元数据暂不可用。');
  app=createCinema({...config,mediaSupport});
  const origin=await app.start(config.port);
  writeFileSync(join(config.data,'service.pid'),String(process.pid));
  console.log('夜幕 · 私人影院（分享版） '+origin+'/');
  let stopping=false;
  const stopFile=join(config.data,'service.stop');
  writeFileSync(stopFile,'');
  watchFile(stopFile,{interval:500,persistent:false},()=>{
    try{if(readFileSync(stopFile,'utf8').trim()===String(process.pid))void shutdown();}catch{}
  });
  async function shutdown(){
    if(stopping)return;
    stopping=true;
    unwatchFile(stopFile);
    await app.close();
  }
  process.once('SIGINT',shutdown);process.once('SIGTERM',shutdown);
}catch(error){
  console.error(error.code==='EADDRINUSE'?'夜幕端口已占用，未停止其他任何进程。':error.message);
  process.exitCode=1;
}
