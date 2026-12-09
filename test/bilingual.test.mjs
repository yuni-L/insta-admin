import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

test('bilingual production preserves approval boundaries, deduplicates, and retains an earlier render', async context=>{
  const root=await mkdtemp(path.join(tmpdir(),'bilingual-test-'));
  const previous=process.env.STUDIO_PROJECTS;
  process.env.STUDIO_PROJECTS=root;
  context.after(async()=>{
    if (previous===undefined) delete process.env.STUDIO_PROJECTS;
    else process.env.STUDIO_PROJECTS=previous;
    await rm(root,{recursive:true,force:true});
  });
  const { addProject, newScene, saveProject }=await import('../store.mjs');
  const { bilingualFiles,createBilingual,validateBilingual }=await import('../bilingual.mjs');
  const renderer=path.join(root,'fake-render.mjs');
  await writeFile(renderer,`import {writeFile} from 'node:fs/promises';
import path from 'node:path';
console.log('tts');
await new Promise(resolve=>setTimeout(resolve,150));
console.log('encoding');
for (const file of ${JSON.stringify(bilingualFiles)}) await writeFile(path.join(process.argv[4],file),'example');`);
  const locks=new Set();
  const next=createBilingual({
    readiness:record=>record.scenes.map(scene=>({file:scene.selected,kind:'image',seconds:scene.seconds})),
    locks,python:process.execPath,renderer
  });
  const scene={...newScene(),text:'하나의 이야기.',selected:'image.png',status:'approved'};
  const record=addProject('youtube','한·영 실험',[scene],'youtube');
  const project=path.join(root,record.id);
  await writeFile(path.join(project,'media','image.png'),'sample');
  assert.equal(next.queue(record),false);
  await next.runNext();
  assert.deepEqual(await readdir(path.join(project,'exports')),[]);
  assert.throws(()=>validateBilingual(record,[{id:scene.id,ko:['다른 이야기.'],en:['One story.']}]));
  record.bilingual=validateBilingual(record,[{id:scene.id,ko:[scene.text],en:['One story.'],screenOnly:false}]);
  saveProject(record);
  assert.equal(next.publicView(record).state,'ready');
  await next.runNext();
  assert.deepEqual(await readdir(path.join(project,'exports')),[]);
  assert.equal(next.queue(record),true);
  assert.equal(next.queue(record),false);
  assert.equal(next.publicView(record).state,'queued');
  const active=next.runNext();
  assert.ok(locks.has(record.id));
  await next.runNext();
  scene.status='pending';
  saveProject(record);
  await active;
  assert.equal(locks.has(record.id),false);
  const view=next.publicView(record);
  assert.equal(view.state,'waiting');
  assert.ok(view.previous);
  assert.equal(await readFile(path.join(project,'exports',view.previous,'short-en.mp4'),'utf8'),'example');
  scene.status='approved';
  saveProject(record);
  assert.equal(next.publicView(record).state,'complete');
  assert.equal(next.queue(record),false);
});
