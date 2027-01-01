import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lstat } from 'node:fs/promises';

const script=fileURLToPath(new URL('./recycle-file.ps1',import.meta.url));
// Recycle Bin only; no unlink or permanent-delete fallback.
export async function recycleFile(file){
  if(process.platform!=='win32')throw new Error('Only Windows Recycle Bin is supported');
  const info=await lstat(file);
  if(!info.isFile()||info.isSymbolicLink())throw new Error('Not a normal local file');
  const env={...process.env,KREA2_SHARE_RECYCLE_FILE:file,KREA2_SHARE_RECYCLE_COMPILE_ONLY:'0'};
  const child=spawn('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-STA','-File',script],{env,windowsHide:true,shell:false,stdio:'ignore'});
  await new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('exit',code=>code===0?resolve():reject(new Error('Windows did not confirm recycle')));
  });
  try{await lstat(file);}catch(e){if(e.code==='ENOENT')return;throw e;}
  throw new Error('File remains at original location');
}
