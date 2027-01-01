import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile,writeFile,mkdir,stat,rm,realpath,rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID,createHash} from 'node:crypto';
import {createStudio} from '../server.mjs';
import {loadLockedWorkflow,defaultRecipe} from '../lib/workflow.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const data=await mkdtemp(path.join(os.tmpdir(),'krea2-share-v020-test-'));
const outputDir=path.join(data,'fake-comfy-output');
await mkdir(path.join(outputDir,'Krea2Share'),{recursive:true});
const initial=JSON.parse(await readFile(path.join(root,'content','catalog.json'),'utf8'));
const catalogFile=path.join(data,'mock-official-catalog.json');
await writeFile(catalogFile,JSON.stringify(initial));
const template=await loadLockedWorkflow(path.join(root,'content','workflow.json'));
const defaults=defaultRecipe(template);
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
const schema={VAEDecodeTiled:{input:{required:{temporal_size:["INT",{default:64}],temporal_overlap:["INT",{default:8}]}}}};
for(const n of Object.values(template)){
  schema[n.class_type]??={input:{required:{}}};
  for(const [k,v]of Object.entries(n.inputs))if(typeof v==='string'){
    schema[n.class_type].input.required[k]??=[[]];
    if(!schema[n.class_type].input.required[k][0].includes(v))schema[n.class_type].input.required[k][0].push(v);
  }
}
schema.UNETLoader.input.required.unet_name[0].push('Krea-2\\krea2_custom.safetensors');
schema.LoraLoaderModelOnly.input.required.lora_name[0]=[...defaults.loras.map(x=>x.name),'Krea\\personal_test.safetensors'];
schema.KSampler.input.required.sampler_name[0].push('euler_ancestral');
schema.KSampler.input.required.scheduler[0].push('simple');
for(const c of ['LoadImage','ImageToMask','InpaintCropImproved','InpaintStitchImproved','VAEEncode','SetLatentNoiseMask','DifferentialDiffusion'])schema[c]={input:{required:{}}};
schema.DifferentialDiffusion.input.optional={strength:['FLOAT',{default:1}]};
let submitted=[],outputs=new Map(),uploads=[];
const mock=http.createServer(async(req,res)=>{
  try{
    const u=new URL(req.url,'http://127.0.0.1');
    const reply=(v,code=200)=>{res.writeHead(code,{'content-type':'application/json'});res.end(JSON.stringify(v))};
    if(u.pathname==='/object_info')return reply(schema);
    if(u.pathname==='/queue')return reply({queue_running:[],queue_pending:[]});
    if(u.pathname==='/system_stats')return reply({system:{ram_total:1000,ram_free:250},devices:[{name:'Mock GPU',vram_total:2000,vram_free:1000}]});
    if(u.pathname==='/upload/image'&&req.method==='POST'){
      const chunks=[];for await(const c of req)chunks.push(c);
      const m=Buffer.concat(chunks).toString('latin1').match(/filename="(krea2share-[0-9a-f-]+-(?:src|mask)\.png)"/i);
      if(!m)return reply({error:'Invalid fake upload'},400);
      uploads.push(m[1]);return reply({name:m[1],subfolder:'Krea2ShareInpaint',type:'input'});
    }
    if(u.pathname==='/prompt'&&req.method==='POST'){
      const chunks=[];for await(const c of req)chunks.push(c);
      const body=JSON.parse(Buffer.concat(chunks).toString('utf8')),graph=body.prompt;
      submitted.push(graph);
      const id=randomUUID(),filename=graph['18'].inputs.filename_prefix.split('/').at(-1)+'_00001_.png';
      outputs.set(id,{filename,subfolder:'Krea2Share',type:'output'});
      await writeFile(path.join(outputDir,'Krea2Share',filename),png);
      if(graph['7']?.inputs.text.includes('two files')){const filename2=filename.replace('_00001_','_00002_');outputs.get(id).second={filename:filename2,subfolder:'Krea2Share',type:'output'};await writeFile(path.join(outputDir,'Krea2Share',filename2),png);}
      return reply({prompt_id:id});
    }
    if(u.pathname.startsWith('/history/')){
      const id=u.pathname.split('/').at(-1),img=outputs.get(id);
      return reply(img?{[id]:{status:{completed:true,status_str:'success',messages:[['execution_start',{timestamp:Date.now()-100}],['execution_success',{timestamp:Date.now()}]]},outputs:{'18':{images:img.second?[{filename:img.filename,subfolder:img.subfolder,type:img.type},img.second]:[img]}}}}:{});
    }
    if(u.pathname==='/view'){
      const image=Array.from(outputs.values()).find(x=>x.filename===u.searchParams.get('filename'));
      if(!image)return reply({},404);
      const bytes=await readFile(path.join(outputDir,'Krea2Share',image.filename));
      res.writeHead(200,{'content-type':'image/png'});return res.end(bytes);
    }
    return reply({},404);
  }catch(e){res.writeHead(500,{'content-type':'application/json'});res.end(JSON.stringify({error:'fake server error'}))}
});
await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
const mockUrl='http://127.0.0.1:'+mock.address().port;
const updaterFactory=()=>({handle:async()=>false,catalogPath:async()=>catalogFile,assetRoot:async()=>path.join(root,'content','assets')});
let app;
const mockBin=path.join(data,"mock-recycle-bin");await mkdir(mockBin);let rejectSecond=false;const recycled=[];
const recycler=async file=>{assert.equal(path.dirname(file),path.join(outputDir,"Krea2Share"));if(rejectSecond&&file.includes("_00002_"))throw Error("mock partial failure");recycled.push(file);await rename(file,path.join(mockBin,path.basename(file)));};
try{
  await writeFile(path.join(data,'state.json'),JSON.stringify({version:1,settings:{comfyUrl:mockUrl,portableMode:false},jobs:[],
    cards:{characters:[{id:'personal-v010',name:'v0.1 User Card',prompt:'a personal character',thumbnail:'',userAdded:true}],outfits:[],samples:{vertical:[],horizontal:[]}}}));
  app=await createStudio({appRoot:root,dataRoot:data,port:0,updaterFactory,recycler});
  let base='http://127.0.0.1:'+app.port;
  async function api(url,body,method='POST',status=200){
    const res=await fetch(base+url,body===undefined?{}:{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)});
    assert.equal(res.status,status,await res.clone().text());return res.json();
  }
  const health=await api('/health');
  assert.equal(health.instanceId,createHash('sha256').update(root+'\0'+path.resolve(data)).digest('hex').slice(0,16));
  assert.equal(health.pid,process.pid);
  let current=await api('/api/catalog');
  assert.ok(current.characters.some(c=>c.id==='personal-v010'));
  const builtin=current.characters.find(c=>c.builtIn);
  await api('/api/cards',{kind:'character',orientation:'vertical',card:{id:builtin.id,name:'edited character',prompt:'my local identity',thumbnail:'data:image/png;base64,'+png.toString('base64')}});
  let effective=await api('/api/catalog');
  assert.equal(effective.characters.find(c=>c.id===builtin.id).name,'edited character');
  assert.equal(effective.characters.find(c=>c.id===builtin.id).edited,true);
  const sample=effective.samples.vertical[0];
  await api('/api/cards',{kind:'sample',orientation:'vertical',id:sample.id},'DELETE');
  assert.equal((await api('/api/catalog')).samples.vertical.some(x=>x.id===sample.id),false);
  const upstream=structuredClone(initial);
  upstream.characters.find(c=>c.id===builtin.id).name='new official title';
  upstream.samples.vertical.push({...sample,id:'new-official-card',name:'New official'});
  await writeFile(catalogFile,JSON.stringify(upstream));
  effective=await api('/api/catalog');
  assert.equal(effective.characters.find(c=>c.id===builtin.id).name,'edited character');
  assert.equal(effective.samples.vertical.some(c=>c.id==='new-official-card'),true);
  assert.equal(effective.samples.vertical.some(c=>c.id===sample.id),false);
  assert.ok((await api('/api/cards')).hiddenCards.some(c=>c.id===sample.id));
  await api('/api/cards/reset',{kind:'sample',orientation:'vertical',id:sample.id});
  await api('/api/cards/reset',{kind:'character',orientation:'vertical',id:builtin.id});
  effective=await api('/api/catalog');
  assert.equal(effective.characters.find(c=>c.id===builtin.id).name,'new official title');
  await api('/api/cards',{kind:'character',orientation:'vertical',id:'personal-v010'},'DELETE');
  assert.equal((await api('/api/catalog')).characters.some(c=>c.id==='personal-v010'),false);
  await api('/api/cards/reset',{kind:'character',orientation:'vertical',id:'personal-v010'});
  assert.ok((await api('/api/catalog')).characters.some(c=>c.id==='personal-v010'));
  await api('/api/settings',{comfyUrl:mockUrl,outputRoot:outputDir});
  assert.deepEqual((await api('/api/appearance')).appearance,{});
  const personalAppearance={name:'Local theme',accent:'#65aef0',accent2:'#4e75c0',panel:'#121d2b',bg:'#0c1420',opacity:.5,background:'data:image/png;base64,'+png.toString('base64')};
  await api('/api/appearance',{appearance:personalAppearance});
  await api('/api/appearance',{appearance:{background:'https://example.invalid/image.png'}},'POST',400);
  await api('/api/appearance',{appearance:{accent:'url(http://example.invalid)'}},'POST',400);
  const status=await api('/api/status');
  assert.equal(status.ready,true);assert.equal(status.gpuProfile,'amd');assert.equal(status.metrics.ramUsed,750);assert.equal(status.metrics.vramUsed,1000);assert.equal(status.ownActive,0);
  const ri=await api('/api/recipe');
  const recipe={...ri.recipe,unet:'Krea-2\\krea2_custom.safetensors',steps:18,cfg:1.2,sampler:'euler_ancestral',scheduler:'simple',denoise:.9,
    width:1024,height:1536,loras:ri.recipe.loras.map((x,i)=>({...x,enabled:i!==0}))};
  recipe.loras.push({name:'Krea\\personal_test.safetensors',strength:.25,enabled:true});
  await api('/api/recipe',{recipe});
  const bad={...recipe,unet:'../secret.safetensors'};
  await api('/api/recipe',{recipe:bad},'POST',400);
  const preset=await api('/api/recipes',{name:'Personal test recipe',recipe});
  assert.ok((await api('/api/recipes')).items.some(x=>x.id===preset.item.id));
  const generation=await api('/api/generate',{prompt:'synthetic test only',seed:7,batch:1});
  const job=await api('/api/jobs/'+generation.jobs[0].id);
  assert.equal(job.status,'complete');
  assert.equal(job.recipe.unet,recipe.unet);
  assert.equal(job.recipe.steps,18);
  assert.equal(job.elapsedMs>=0,true);
  const graph=submitted[0];
  assert.equal(graph['3'].inputs.unet_name,recipe.unet);assert.equal(graph['11'].class_type,'XB_ROCmVAEDecode');assert.equal(graph['12'].class_type,'XB_SageAttentionAccelerator');
  assert.equal(graph['10'].inputs.steps,18);assert.equal(graph['10'].inputs.cfg,1.2);assert.equal(graph['10'].inputs.denoise,.9);
  assert.equal(graph['10'].inputs.sampler_name,'euler_ancestral');assert.equal(graph['10'].inputs.scheduler,'simple');
  assert.equal(graph['9'].inputs.width,1024);assert.equal(graph['9'].inputs.height,1536);
  const loras=Object.values(graph).filter(n=>n.class_type==='LoraLoaderModelOnly');
  assert.equal(loras.length,6);assert.ok(loras.some(x=>x.inputs.lora_name==='Krea\\personal_test.safetensors'&&x.inputs.strength_model===.25));
  assert.equal(loras.some(x=>x.inputs.lora_name===defaults.loras[0].name),false);
  assert.equal((await api('/api/inpaint/presets')).available,true);
  const local=await api('/api/inpaint',{id:job.id,index:0,preset:'hands_rebuild',maskDataUrl:'data:image/png;base64,'+png.toString('base64')});
  const repaired=await api('/api/jobs/'+local.jobs[0].id);
  assert.equal(repaired.status,'complete');assert.equal(uploads.length,2);
  const ig=submitted[1];
  assert.equal(ig['2004'].class_type,'InpaintCropImproved');assert.equal(ig['2012'].class_type,'InpaintStitchImproved');
  assert.equal(ig['2010'].inputs.denoise,.82);assert.equal(ig['2010'].inputs.cfg,1);assert.equal(ig['2010'].inputs.scheduler,'simple');
  assert.equal(ig['3'].inputs.unet_name,recipe.unet);
  assert.ok(ig['2001'].inputs.image.startsWith('Krea2ShareInpaint/'));
  await api('/api/history/subtitle',{id:job.id,index:0,confirm:true,imageDataUrl:'data:image/png;base64,'+png.toString('base64')});
  await api('/api/history',{id:job.id,confirm:false,deleteFiles:true},'DELETE',400);
  const outside=path.join(outputDir,'Krea2Share','unrelated.png');await writeFile(outside,png);
  const ownedFile=path.join(outputDir,'Krea2Share',job.images[0].filename);
  await api('/api/history',{id:job.id,confirm:true,deleteFiles:true},'DELETE');
  await assert.rejects(()=>stat(ownedFile));
  assert.ok((await stat(outside)).isFile());
  assert.equal(recycled.length,1);
  assert.ok((await stat(path.join(mockBin,path.basename(ownedFile)))).isFile());
  await api('/api/settings',{gpuProfile:'nvidia'});
  assert.equal((await api('/api/status')).gpuProfile,'nvidia');
  const gen2=await api('/api/generate',{prompt:'synthetic two files',seed:8,batch:1});
  const two=await api('/api/jobs/'+gen2.jobs[0].id);
  assert.equal(two.images.length,2);
  const ng=submitted.at(-1);
  assert.equal(ng['11'].class_type,'VAEDecodeTiled');assert.equal(ng['12'],undefined);
  assert.deepEqual(ng['10'].inputs.model,['6',0]);assert.equal(ng['10'].inputs.steps,18);
  rejectSecond=true;
  await api('/api/history',{id:two.id,confirm:true,deleteFiles:true},'DELETE',502);
  assert.ok((await api('/api/history')).items.some(x=>x.id===two.id));
  assert.ok((await stat(path.join(outputDir,'Krea2Share',two.images[1].filename))).isFile());
  assert.equal(recycled.length,2);
  rejectSecond=false;
  const gen3=await api('/api/generate',{prompt:'other synthetic two files',seed:9,batch:1});
  const all=await api('/api/jobs/'+gen3.jobs[0].id);
  assert.equal(all.images.length,2);
  const del=await api('/api/history',{id:all.id,confirm:true,deleteFiles:true},'DELETE');
  assert.equal(del.recycled,2);assert.equal((await api('/api/history')).items.some(x=>x.id===all.id),false);
  assert.equal(recycled.length,4);
  assert.ok((await stat(outside)).isFile());
  await api('/api/comfy/start',{confirm:false},'POST',400);
  await app.close();app=null;
  app=await createStudio({appRoot:root,dataRoot:data,port:0,updaterFactory,recycler});base='http://127.0.0.1:'+app.port;
  assert.equal((await api('/api/recipe')).recipe.steps,18);assert.equal((await api('/api/settings')).gpuProfile,'nvidia');
  assert.deepEqual((await api('/api/appearance')).appearance,personalAppearance);
  assert.ok((await api('/api/recipes')).items.some(x=>x.id===preset.item.id));
  assert.equal((await api('/api/history')).items.some(x=>x.id===repaired.id),true);
  assert.equal((await api('/api/catalog')).characters.some(x=>x.id==='personal-v010'),true);
  const saved=JSON.parse(await readFile(path.join(data,'state.json'),'utf8'));assert.equal(saved.version,2);
  console.log('PASS: v0.1 migration, editable/deletable/restorable cards, additive update preserves edits/tombstones, editable recipe/presets, mock generation, mock exact Krea2 inpaint, real-metric schema, owned subtitle, mock Recycle Bin all images/partial failure, explicit AMD/NVIDIA graph selection, restart persistence.');
}finally{
  if(app)await app.close();
  await new Promise(resolve=>mock.close(resolve));
  const base=await realpath(os.tmpdir()),target=await realpath(data),relative=path.relative(base,target);
  assert.ok(relative.startsWith('krea2-share-v020-test-')&&!relative.includes(path.sep)&&!path.isAbsolute(relative));
  await rm(target,{recursive:true,force:true});
}
