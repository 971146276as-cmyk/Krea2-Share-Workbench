import fs from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import {validateManifest,locateComfyRoot,inspectModels,installReady} from './setup-models.mjs';
const tempRoot=await fs.realpath(tmpdir());
const base=await fs.mkdtemp(path.join(tempRoot,'krea2-model-setup-test-'));
const hash=b=>createHash('sha256').update(b).digest('hex');
const buf=Buffer.from('fixture model bytes');
const make=(relativePath,filename=relativePath.split('/').at(-1),publisherFilename=filename)=>({relativePath,filename,publisherFilename,bytes:buf.length,sha256:hash(buf),sourcePage:'https://example.invalid'});
const rows=[make('loras/Krea/one.safetensors'),make('loras/Krea/two.safetensors'),make('loras/Krea/three-local.safetensors','three-local.safetensors','three-publisher.safetensors'),make('vae/absent.safetensors')];
const manifest={version:1,models:rows};
try{
  const portable=path.join(base,'portable'), comfy=path.join(portable,'ComfyUI'), models=path.join(comfy,'models'),source=path.join(base,'downloads');
  await fs.mkdir(path.join(models,'loras','Krea'),{recursive:true});await fs.writeFile(path.join(comfy,'main.py'),'fixture');
  await fs.mkdir(source);await fs.writeFile(path.join(source,'one.safetensors'),buf);
  await fs.writeFile(path.join(source,'two.safetensors'),buf);
  await fs.writeFile(path.join(source,'three-publisher.safetensors'),buf);
  // Deliberate same-size incompatible destination (SHA must catch it).
  const incompatible=Buffer.from(buf.toString().replace('fixture','changed'));
  assert.equal(incompatible.length,buf.length);
  await fs.writeFile(path.join(models,'loras','Krea','two.safetensors'),incompatible);
  assert.equal((await locateComfyRoot(portable)).modelsRoot,await fs.realpath(models));
  const initial=await inspectModels(models,manifest,source,()=>{});
  assert.deepEqual(initial.rows.map(r=>r.state),['copy-ready','blocked-existing','copy-ready','missing']);
  await assert.rejects(fs.access(path.join(models,'loras','Krea','one.safetensors')));
  await assert.rejects(fs.access(path.join(models,'loras','Krea','three-local.safetensors')));
  // Add a valid destination between plan and installation: must not overwrite.
  await fs.writeFile(path.join(models,'loras','Krea','one.safetensors'),buf);
  await installReady(initial,()=>{});
  assert.deepEqual(initial.rows.map(r=>r.state),['blocked-existing','blocked-existing','installed','missing']);
  assert.deepEqual(await fs.readFile(path.join(models,'loras','Krea','two.safetensors')),incompatible);
  assert.deepEqual(await fs.readFile(path.join(models,'loras','Krea','three-local.safetensors')),buf);
  assert(! (await fs.readdir(path.join(models,'loras','Krea'))).some(n=>n.endsWith('.partial')));
  const repeat=await inspectModels(models,manifest,source,()=>{});
  assert.deepEqual(repeat.rows.map(r=>r.state),['verified','blocked-existing','verified','missing']);
  assert.throws(()=>validateManifest({version:1,models:[make('loras/../../escape.safetensors')]}));
  assert.throws(()=>validateManifest({version:1,models:[rows[0],rows[0]]}));
  console.log('PASS: dry-run, SHA mismatch, publisher filename rename, no-overwrite race, copy verification, cleanup, unsafe path rejection.');
}finally{
  const resolved=await fs.realpath(base);
  assert.equal(path.dirname(resolved),tempRoot);
  assert(path.basename(resolved).startsWith('krea2-model-setup-test-'));
  await fs.rm(resolved,{recursive:true,force:true});
}
