import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, sign } from 'node:crypto';
import { canonical } from '../app/lib/updater.mjs';
const root=path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [contentArg,version,notes,outArg]=process.argv.slice(2);
if(!contentArg||!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(version||'')||!notes||!outArg){
 console.error('Usage: node make-content-release.mjs <content-folder> <version X.Y.Z> "<notes>" <output-folder>');
 process.exit(2);
}
const hash=b=>createHash('sha256').update(b).digest('hex');
const content=path.resolve(contentArg),out=path.resolve(outArg),key=await fs.readFile(path.resolve(process.env.KREA2_RELEASE_SIGNING_KEY||path.join(root,'author-private','release-signing-private.pem')),'utf8');
const catalog=JSON.parse(await fs.readFile(path.join(content,'catalog.json'),'utf8'));
const all=[catalog.style,...(catalog.styles||[]),...catalog.characters,...catalog.samples.vertical,...catalog.samples.horizontal,...catalog.outfits];
const names=new Set();
for(const item of all){
 if(!item.thumbnail)continue;
 if(typeof item.thumbnail!=='string'||!item.thumbnail.startsWith('/content/assets/'))throw new Error('Only bundled thumbnail URLs may be signed');
 const name=decodeURIComponent(item.thumbnail.slice('/content/assets/'.length));
 if(!name||name.includes('..')||name.includes('\\')||name.includes(':')||name.split('/').some(x=>!x)||!/[.](png|jpe?g|webp)$/i.test(name))throw new Error('Unsafe asset path');
 names.add(name);
}
const assetBase=await fs.realpath(path.join(content,'assets'));
const assets=[];
for(const name of [...names].sort()){
 const file=await fs.realpath(path.join(assetBase,...name.split('/')));
 if(!file.startsWith(assetBase+path.sep))throw new Error('Asset leaves content folder');
 const metadata=await fs.lstat(file);
 if(!metadata.isFile()||metadata.size>20*1024*1024)throw new Error('Invalid asset');
 const bytes=await fs.readFile(file);assets.push({path:name,sha256:hash(bytes),data:bytes.toString('base64')});
}
const pack=Buffer.from(JSON.stringify({schemaVersion:1,version,catalog,assets}));
if(pack.length>160*1024*1024)throw new Error('Content update too large');
const filename='content-'+version+'.json';
const manifest={schemaVersion:1,type:'content',version,notes,publishedAt:new Date().toISOString(),asset:{url:filename,size:pack.length,sha256:hash(pack)}};
const skillVersion=process.env.KREA2_SKILL_VERSION,skillNotes=process.env.KREA2_SKILL_NOTES||'';
if(skillVersion){
 if(!/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(skillVersion)||skillNotes.length>2000)throw new Error('Invalid skill version notice');
 manifest.skill={version:skillVersion,notes:skillNotes};
}
const signature=sign(null,Buffer.from(canonical(manifest)),key).toString('base64');
await fs.mkdir(out,{recursive:true});
await fs.writeFile(path.join(out,filename),pack,{flag:'wx'});
await fs.writeFile(path.join(out,'release-manifest.json'),JSON.stringify({...manifest,signature},null,2)+'\n',{flag:'wx'});
console.log('Signed content release',version,'with',assets.length,'referenced images. Nothing uploaded.');
