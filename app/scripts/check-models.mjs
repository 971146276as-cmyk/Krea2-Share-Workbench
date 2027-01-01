import fs from 'node:fs/promises';
import {createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const appRoot=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args=process.argv.slice(2), root=args.find(x=>!x.startsWith('--')), verify=args.includes('--hash');
if(!root){console.error('Usage: node app/scripts/check-models.mjs "<ComfyUI root>" [--hash]');process.exit(2)}
const manifest=JSON.parse(await fs.readFile(path.join(appRoot,'content','model-manifest.json'),'utf8'));
const base=path.resolve(root,'models');let missing=0,wrong=0,ok=0;
async function sha(p){const h=createHash('sha256');for await(const b of createReadStream(p))h.update(b);return h.digest('hex')}
for(const m of manifest.models){
 const p=path.resolve(base,...m.relativePath.split('/'));
 if(!p.startsWith(base+path.sep))throw new Error('Unsafe dependency path');
 try{
  const st=await fs.stat(p);
  if(!st.isFile()||st.size!==m.bytes){wrong++;console.log('SIZE MISMATCH',m.relativePath);continue}
  if(verify&&await sha(p)!==m.sha256){wrong++;console.log('HASH MISMATCH',m.relativePath);continue}
  ok++;console.log(verify?'SHA256 OK':'PRESENT',m.relativePath);
 }catch(e){missing++;console.log('MISSING',m.relativePath)}
}
console.log(JSON.stringify({ok,missing,wrong,verifiedHash:verify}));
process.exitCode=missing||wrong?1:0;
