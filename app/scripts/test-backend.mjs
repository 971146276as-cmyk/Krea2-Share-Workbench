import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, readFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createStudio } from '../server.mjs';
import { loadLockedWorkflow, checkCompatibility, normalizeComfyUrl } from '../lib/workflow.mjs';

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const template=await loadLockedWorkflow(path.join(root,'content','workflow.json'));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
const schema={};
for(const node of Object.values(template)){
  schema[node.class_type]??={input:{required:{}}};
  for(const [field,value] of Object.entries(node.inputs)){
    if(typeof value==='string')schema[node.class_type].input.required[field]??=[[]];
    if(typeof value==='string'&&!schema[node.class_type].input.required[field][0].includes(value))
      schema[node.class_type].input.required[field][0].push(value);
  }
}
schema.LoraLoaderModelOnly.input.required.lora_name[0]=['Krea\\light_c1-st2000.safetensors','Krea\\Krea2Rella_c1-st8000.safetensors','Krea\\KREA_MIDJ_1.safetensors','Krea\\z3zz4-k2-4_c1-st5000.safetensors','Krea\\si_(wooupp)_000001000.safetensors','Krea-2\\ai娘 V1.safetensors'];
const locked=checkCompatibility(template,schema);
assert.equal(locked.ready,true);
assert.equal(locked.prompt['100'].inputs.lora_name,'Krea\\light_c1-st2000.safetensors');
const duplicate=structuredClone(schema);
duplicate.LoraLoaderModelOnly.input.required.lora_name[0].push('Other\\light_c1-st2000.safetensors');
assert.equal(checkCompatibility(template,duplicate).ready,false);
const generic=structuredClone(schema);
delete generic.XB_ROCmVAEDecode;delete generic.XB_SageAttentionAccelerator;
generic.VAEDecodeTiled={input:{required:{temporal_size:['INT',{default:64}],temporal_overlap:['INT',{default:8}]}}};
assert.equal(checkCompatibility(template,generic,false).ready,false);
assert.equal(checkCompatibility(template,generic,true).ready,true);
assert.equal(checkCompatibility(template,generic,true).prompt['11'].class_type,'VAEDecodeTiled');
assert.deepEqual(checkCompatibility(template,generic,true).prompt['10'].inputs.model,['6',0]);
assert.throws(()=>normalizeComfyUrl('https://example.invalid:8189'));
let submitted=[],outputs=new Map();
const mock=http.createServer(async(req,res)=>{
  const u=new URL(req.url,'http://127.0.0.1');
  const reply=(v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(v))};
  if(u.pathname==='/object_info')return reply(schema);
  if(u.pathname==='/queue')return reply({queue_running:[],queue_pending:[]});
  if(u.pathname==='/prompt'&&req.method==='POST'){
    const chunks=[];for await(const c of req)chunks.push(c);
    const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    submitted.push(body.prompt);
    const id=randomUUID(),prefix=body.prompt['18'].inputs.filename_prefix;
    const filename=prefix.split('/').at(-1)+'_00001_.png';
    outputs.set(id,{filename,subfolder:'Krea2Share',type:'output'});
    return reply({prompt_id:id});
  }
  if(u.pathname.startsWith('/history/')){
    const id=u.pathname.split('/').at(-1),image=outputs.get(id);
    return reply(image?{[id]:{status:{completed:true,status_str:'success'},outputs:{'18':{images:[image]}}}}:{});
  }
  if(u.pathname==='/view'){
    if(!Array.from(outputs.values()).some(x=>x.filename===u.searchParams.get('filename')))return reply({},404);
    res.writeHead(200,{'content-type':'image/png'});return res.end(png);
  }
  return reply({},404);
});
await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
const mockUrl='http://127.0.0.1:'+mock.address().port;
const data=await mkdtemp(path.join(os.tmpdir(),'krea2-share-backend-test-'));
const updaterFactory=()=>({handle:async()=>false,catalogPath:async()=>path.join(root,'content','catalog.json'),assetRoot:async()=>path.join(root,'content','assets')});
let app;
try{
  app=await createStudio({appRoot:root,dataRoot:data,port:0,updaterFactory});
  const base='http://127.0.0.1:'+app.port;
  const req=(url,opts={})=>fetch(base+url,opts);
  async function get(url){const r=await req(url);assert.equal(r.status,200);return await r.json();}
  async function post(url,body,status=200,headers={}){
    const r=await req(url,{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify(body)});
    assert.equal(r.status,status,await r.clone().text());return await r.json();
  }
  assert.equal((await get('/health')).edition,'krea2-share');
  const catalog=await get('/api/catalog');
  assert.deepEqual([catalog.characters.length,catalog.samples.vertical.length,catalog.samples.horizontal.length,catalog.outfits.length],[3,30,30,32]);
  assert.equal(catalog.style.id,'krea2-custom-6bae603d');
  assert.equal((await get('/api/history')).items.length,0);
  await post('/api/settings',{comfyUrl:'http://evil.invalid:8189'},400);
  await post('/api/settings',{comfyUrl:mockUrl,portableMode:false},403,{origin:'http://evil.invalid'});
  await post('/api/settings',{comfyUrl:mockUrl,portableMode:false});
  const status=await get('/api/status');
  assert.equal(status.connected,true);assert.equal(status.ready,true);assert.deepEqual(status.missingModels,[]);
  const manifest=await get('/content/model-manifest.json');
  assert.ok(manifest);
  const sample=catalog.samples.vertical[0],character=catalog.characters[0],outfit=catalog.outfits[0];
  const compose=await post('/api/compose',{sampleId:sample.id,orientation:'vertical',characterId:character.id,outfitId:outfit.id,textDress:true});
  assert.equal(compose.seed,sample.seed);
  assert.ok(compose.prompt.includes(sample.prompt.split('\n')[0]));
  assert.ok(compose.prompt.includes(character.prompt));
  assert.ok(compose.prompt.includes(outfit.prompt.replace(/[。．.]+$/,'')));
  assert.equal(compose.prompt.includes(sample.prompt.split('\n')[sample.outfitLineIndex]),false);
  const natural=await post('/api/compose',{sampleId:sample.id,orientation:'vertical'});
  assert.ok(natural.prompt.includes(sample.prompt));
  const newCard=await post('/api/cards',{kind:'sample',orientation:'horizontal',card:{name:'Test card',description:'fixture only',prompt:'Manual sample prompt',seed:123,thumbnail:'data:image/png;base64,'+png.toString('base64')}});
  const cards=await get('/api/cards');
  assert.equal(cards.samples.horizontal.length,1);
  assert.equal((await req(newCard.card.thumbnail)).status,200);
  const imported=await post('/api/compose',{sampleId:newCard.card.id,orientation:'horizontal'});
  assert.ok(imported.prompt.includes('Manual sample prompt'));
  const h=await post('/comfy-workbench/photo-cards/handoff',{mode:'bgcard',filename:'nightfall-fixture.png',pngBase64:png.toString('base64')});
  assert.equal(h.mode,'bgcard');assert.equal((await get('/api/handoff')).items.length,1);assert.equal((await req(h.url)).status,200);
  await post('/api/handoff',{cinemaUrl:'https://example.invalid/media/123'},400);
  await post('/api/generate',{prompt:'Test',width:1081,height:1920},400);
  const jobReply=await post('/api/generate',{prompt:'USER PROMPT UNCHANGED',seed:47,width:1080,height:1920,batch:2});
  assert.equal(jobReply.jobs.length,2);
  assert.equal(submitted.length,2);
  for(let i=0;i<2;i++){
    const graph=submitted[i];
    assert.equal(graph['7'].inputs.text,'USER PROMPT UNCHANGED');
    assert.equal(graph['10'].inputs.seed,47+i);
    assert.equal(graph['10'].inputs.steps,12);assert.equal(graph['10'].inputs.cfg,1);
    assert.equal(graph['3'].inputs.unet_name,template['3'].inputs.unet_name);
    assert.equal(graph['9'].inputs.width,1080);assert.equal(graph['9'].inputs.height,1920);
    assert.equal(graph['100'].inputs.lora_name,'Krea\\light_c1-st2000.safetensors');
    assert.equal(graph['100'].inputs.strength_model,.4);
    const info=await get('/api/jobs/'+jobReply.jobs[i].id);
    assert.equal(info.status,'complete');
    assert.equal(info.images.length,1);
    assert.deepEqual(Buffer.from(await (await req(info.images[0].url)).arrayBuffer()),png);
  }
  await post('/api/history',{id:jobReply.jobs[0].id,favorite:true});
  const history=await get('/api/history');
  assert.equal(history.items.length,2);
  assert.equal(history.items.find(i=>i.id===jobReply.jobs[0].id).favorite,true);
  assert.equal((await req('/api/image/'+randomUUID()+'/0')).status,404);
  assert.equal((await req('/content/assets/%2e%2e%2fworkflow.json')).status,404);
  const hostStatus=await new Promise((resolve,reject)=>{
    const request=http.get({host:'127.0.0.1',port:app.port,path:'/api/catalog',headers:{host:'external.invalid'}},r=>{r.resume();resolve(r.statusCode);});
    request.once('error',reject);
  });
  assert.equal(hostStatus,403);
  await app.close();app=null;
  app=await createStudio({appRoot:root,dataRoot:data,port:0,updaterFactory});
  const persisted=await fetch('http://127.0.0.1:'+app.port+'/api/history').then(r=>r.json());
  assert.equal(persisted.items.length,2);
  assert.equal(persisted.items.every(x=>x.status==='complete'),true);
  console.log('PASS: locked graph, unique LoRA aliases, explicit portable mode, 3+30+30+32 catalog, compose, custom card image, Nightfall fixture, isolated history, mock-only generation and image proxy, host/origin/path protections.');
}finally{
  if(app)await app.close();
  await new Promise(resolve=>mock.close(resolve));
  // The exact temporary path was created above; no original/user files are touched.
  const safeBase=await realpath(os.tmpdir()), safeTarget=await realpath(data);
  const relative=path.relative(safeBase,safeTarget);
  assert.ok(relative.startsWith('krea2-share-backend-test-')&&!relative.includes(path.sep)&&!path.isAbsolute(relative));
  await rm(safeTarget,{recursive:true,force:true});
}
