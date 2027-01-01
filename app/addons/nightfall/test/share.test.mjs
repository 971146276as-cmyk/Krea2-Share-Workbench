import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createCinema } from '../src/server.js';
import { resolveConfig, initializeStateDir, localStudioUrl } from '../src/config.js';
import { rangeOf } from '../src/server.js';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==','base64');
async function withDir(fn){
  const root=await mkdtemp(join(tmpdir(),'nightfall-share-test-'));
  try{return await fn(root);}finally{await rm(root,{recursive:true,force:true});}
}
async function waitFor(origin,predicate){
  for(let i=0;i<120;i++){
    const value=await (await fetch(origin+'/api/status')).json();
    if(predicate(value))return value;
    await delay(50);
  }
  assert.fail('fixture indexing timed out');
}
test('config rejects remote studio URLs, wrong ports, existing unmarked libraries', async()=>withDir(async(root)=>{
  assert.equal(localStudioUrl('http://localhost:3837'),'http://127.0.0.1:3837');
  for(const u of ['https://127.0.0.1:3819','http://example.org:3819','http://x@localhost:3819','http://localhost:3819/path','http://localhost:3819/?q=1','http://localhost:3819/#x'])assert.throws(()=>localStudioUrl(u));
  for(const n of ['0','abc','65536'])assert.throws(()=>resolveConfig({NIGHTFALL_PORT:n,NIGHTFALL_DATA_DIR:join(root,'x')}));
  const existing=join(root,'other-gallery');await mkdir(existing);await writeFile(join(existing,'cinema.sqlite'),'do-not-touch');
  assert.throws(()=>initializeStateDir(resolveConfig({NIGHTFALL_DATA_DIR:existing})));
  assert.equal(await readFile(join(existing,'cinema.sqlite'),'utf8'),'do-not-touch');
  const config=initializeStateDir(resolveConfig({NIGHTFALL_DATA_DIR:join(root,'state'),NIGHTFALL_PORT:'7883',NIGHTFALL_STUDIO_URL:'http://127.0.0.1:3837'}));
  assert.equal(config.root,null);
  assert.equal(config.studioUrl,'http://127.0.0.1:3837');
  assert.equal((await readdir(config.data)).length,1);
}));
test('empty library on first launch; explicit opt-in root, filename search, favorite, media, send, loopback security',async()=>withDir(async(root)=>{
  const data=join(root,'state'), output=join(root,'authorized-output');
  await mkdir(output);await writeFile(join(output,'sample-nightfall.png'),png);await writeFile(join(output,'sample-video.mp4'),Buffer.from('mock-video'));
  const config=initializeStateDir(resolveConfig({NIGHTFALL_DATA_DIR:data,NIGHTFALL_STUDIO_URL:'http://127.0.0.1:3837'}));
  const sent=[];
  const app=createCinema({...config,mediaSupport:{images:false,videos:false},studioFetch:async(url,init)=>{
    sent.push({url,body:JSON.parse(init.body),redirect:init.redirect});
    return Response.json({ok:true,token:'0123456789abcdef',openUrl:'http://example.org/evil'});
  }});
  try{
    const origin=await app.start(0);
    const get=async(path)=>(await fetch(origin+path)).json();
    const post=(path,body,originHeader=origin)=>fetch(origin+path,{method:'POST',headers:{'Content-Type':'application/json','X-Cinema':'1',Origin:originHeader},body:JSON.stringify(body)});
    const health=await get('/health');
    assert.equal(health.edition,'nightfall-share');assert.equal(health.app,'krea2-share-nightfall');assert.equal(health.stateId,config.stateId);assert.equal(health.studioUrl,'http://127.0.0.1:3837');
    const empty=await waitFor(origin,s=>!s.scanning);
    assert.equal(empty.total,0);assert.deepEqual(empty.roots,[]);
    const html=await (await fetch(origin+'/')).text();assert.ok(html.includes('夜幕'));
    assert.equal((await post('/api/roots',{path:output},'http://127.0.0.1:65530')).status,403);
    assert.equal((await post('/api/roots',{path:output})).status,201);
    const ready=await waitFor(origin,s=>!s.scanning&&s.total===2);
    assert.equal(ready.total,2);assert.equal(ready.videos,1);
    const list=await get('/api/library');const image=list.items.find(x=>x.kind==='image'),video=list.items.find(x=>x.kind==='video');
    assert.ok(image && video);assert.deepEqual(await get('/api/search?q=sample-nightfall'),[image.id]);
    assert.equal((await post('/api/mark',{id:image.id,field:'favorite',value:true})).status,200);
    assert.equal((await get('/api/status')).favorites,1);
    assert.equal((await get('/api/item/'+image.id)).name,'sample-nightfall.png');
    const thumb=await fetch(origin+'/thumb/'+image.id);
    assert.equal(thumb.status,200);assert.equal(thumb.headers.get('content-type'),'image/png');
    assert.deepEqual(Buffer.from(await thumb.arrayBuffer()),png);
    assert.equal((await fetch(origin+'/thumb/'+video.id)).status,422);
    const media=await fetch(origin+'/media/'+image.id+'?download=1');
    assert.equal(media.status,200);assert.ok(media.headers.get('content-disposition').startsWith('attachment;'));
    assert.deepEqual(Buffer.from(await media.arrayBuffer()),png);
    const result=await post('/api/send-to-studio',{id:image.id,mode:'bgcard'});
    assert.equal(result.status,200);
    assert.equal((await result.json()).openUrl,'http://127.0.0.1:3837/?handoff=0123456789abcdef');
    assert.equal(sent.length,1);assert.equal(sent[0].url,'http://127.0.0.1:3837/comfy-workbench/photo-cards/handoff');
    assert.equal(sent[0].body.pngBase64,png.toString('base64'));assert.equal(sent[0].body.mode,'bgcard');assert.equal(sent[0].redirect,'error');
    const dragSrc=await (await fetch(origin+'/app.js')).text();assert.ok(dragSrc.includes("'text/uri-list'"));assert.ok(dragSrc.includes("'DownloadURL'"));
    assert.deepEqual(await readFile(join(output,'sample-nightfall.png')),png);
    assert.deepEqual(await readFile(join(output,'sample-video.mp4')),Buffer.from('mock-video'));
  }finally{await app.close();}
}));
test('explicit root only, independent state persists favorites; no scan of sibling paths',async()=>withDir(async(root)=>{
  const output=join(root,'selected'),outside=join(root,'not-selected');
  await mkdir(output);await mkdir(outside);await writeFile(join(output,'a.png'),png);await writeFile(join(outside,'secret.png'),png);
  const config=initializeStateDir(resolveConfig({NIGHTFALL_DATA_DIR:join(root,'state'),NIGHTFALL_OUTPUT_ROOT:output}));
  for(let i=0;i<2;i++){
    const app=createCinema({...config,mediaSupport:{images:false,videos:false}});
    try{
      const origin=await app.start(0);
      await waitFor(origin,s=>!s.scanning&&s.total===1);
      const {items}=await (await fetch(origin+'/api/library')).json();assert.equal(items.length,1);assert.equal(items[0].name,'a.png');
      if(i===0){
        const r=await fetch(origin+'/api/mark',{method:'POST',headers:{'Content-Type':'application/json','X-Cinema':'1',Origin:origin},body:JSON.stringify({id:items[0].id,field:'favorite',value:true})});assert.equal(r.status,200);
      }else assert.equal(items[0].favorite,1);
    }finally{await app.close();}
  }
  assert.deepEqual(await readFile(join(outside,'secret.png')),png);
}));
test('raw media byte-range behavior unchanged',()=>{
  assert.deepEqual(rangeOf('bytes=0-3',10),{start:0,end:3});
  assert.equal(rangeOf('bytes=99-100',10),false);
});

const python=process.env.CINEMA_PYTHON || 'python';
const pillowOk=spawnSync(python,['-B','-X','utf8','-c','from PIL import features; assert features.check("webp")'],{stdio:'ignore',windowsHide:true,timeout:8000}).status===0;
test('optional local Pillow worker extracts real fixture metadata and generates WebP cover',{skip:!pillowOk},async()=>withDir(async(root)=>{
  const output=join(root,'synthetic');await mkdir(output);
  const fixture=join(output,'fixture-metadata.png');
  const proc=spawnSync(python,['-B','-X','utf8','-c',"from PIL import Image,PngImagePlugin; import sys; info=PngImagePlugin.PngInfo(); info.add_text('parameters','fixture sunshine\\nNegative prompt: none\\nSteps: 4, Sampler: Euler, CFG scale: 2, Seed: 123, Size: 40x60, Model: Krea2'); Image.new('RGB',(40,60),'green').save(sys.argv[1],pnginfo=info)",fixture],{stdio:'ignore',windowsHide:true,timeout:8000});
  assert.equal(proc.status,0);const initial=await readFile(fixture);
  const config=initializeStateDir(resolveConfig({NIGHTFALL_DATA_DIR:join(root,'state'),NIGHTFALL_OUTPUT_ROOT:output}));
  const app=createCinema({...config,mediaSupport:{images:true,videos:false}});
  try{
    const origin=await app.start(0);
    await waitFor(origin,s=>!s.scanning&&s.total===1&&s.pending===0&&s.covers===0);
    const {items}=await(await fetch(origin+'/api/library')).json();assert.equal(items.length,1);
    const item=items[0];assert.equal(item.width,40,JSON.stringify(item));assert.equal(item.height,60);
    const detail=await(await fetch(origin+'/api/item/'+item.id)).json();assert.ok(detail.info.positive.includes('fixture sunshine'));
    const thumb=await fetch(origin+'/thumb/'+item.id);assert.equal(thumb.status,200);assert.equal(thumb.headers.get('content-type'),'image/webp');
    assert.equal(Buffer.from(await thumb.arrayBuffer()).subarray(0,4).toString(),'RIFF');
    assert.deepEqual(await readFile(fixture),initial);
  }finally{await app.close();}
}));
