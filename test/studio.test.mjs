import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const run = promisify(execFile);

test('starts without personal data and saves a project safely', {timeout:12000}, async context => {
  const directory = await mkdtemp(path.join(tmpdir(),'insta-admin-'));
  const probe = createServer();
  probe.listen(0,'127.0.0.1');
  await once(probe,'listening');
  const port = probe.address().port;
  await new Promise(resolve=>probe.close(resolve));

  const server = spawn(process.execPath,['studio.mjs'],{
    cwd:new URL('../',import.meta.url),
    env:{
      ...process.env,
      STUDIO_PORT:String(port),
      STUDIO_PROJECTS:directory,
      STUDIO_SSH_CONFIG:path.join(directory,'ssh-local.json')
    },
    stdio:['ignore','pipe','pipe']
  });
  const exited = once(server,'exit');
  context.after(async()=>{
    server.kill();
    await exited;
    await rm(directory,{recursive:true,force:true});
  });
  const [ready] = await Promise.race([once(server.stdout,'data'),exited]);
  assert.match(String(ready),/http:\/\/127\.0\.0\.1:/);
  const base = 'http://127.0.0.1:'+port;
  const get = route=>fetch(base+route);
  const post = (route,body,extra={})=>fetch(base+route,{
    method:'POST',
    headers:{'Content-Type':'application/json','X-Studio-Request':'1',...extra},
    body:JSON.stringify(body)
  });
  assert.equal((await get('/')).status,200);
  assert.deepEqual(await (await get('/api/projects')).json(),[]);

  const created = await post('/api/projects',{title:'테스트 프로젝트'});
  assert.equal(created.status,201);
  const state = await created.json();
  const endpoint = '/api/projects/'+state.project.id;
  assert.equal(state.project.scenes.length,1);
  assert.equal(state.gpu.configured,false);

  const saved = await post(endpoint,{rev:state.project.rev,brief:'기획 메모'});
  assert.equal(saved.status,200);
  assert.equal((await post(endpoint,{rev:state.project.rev,brief:'오래된 수정'})).status,409);
  assert.equal((await post(endpoint,{brief:'외부 페이지'},{Origin:'https://example.org'})).status,403);
  const persisted = JSON.parse(await readFile(path.join(directory,state.project.id,'project.json'),'utf8'));
  assert.equal(persisted.brief,'기획 메모');

  const cli = await run(process.execPath,['cli.mjs','show',state.project.id],{
    cwd:new URL('../',import.meta.url), env:{...process.env,STUDIO_PORT:String(port)}
  });
  assert.equal(JSON.parse(cli.stdout).project.brief,'기획 메모');

  assert.equal((await post('/api/reconnect',{})).status,409);
  const job = await post(endpoint+'/jobs',{scene:state.project.scenes[0].id,kind:'image',prompt:'테스트'});
  assert.equal(job.status,409);
  assert.deepEqual((await (await get(endpoint)).json()).jobs,[]);
});
