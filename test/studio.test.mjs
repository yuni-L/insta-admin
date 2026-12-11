import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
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
  assert.equal(state.project.workspace,'instagram');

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

  const legacy = path.join(directory,'legacy');
  await mkdir(legacy);
  await writeFile(path.join(legacy,'project.json'),JSON.stringify({
    id:'legacy',title:'기존 프로젝트',created:new Date().toISOString(),scenes:[]
  }));
  assert.equal((await (await get('/api/projects/legacy')).json()).project.workspace,'instagram');

  const supplied = await post('/api/projects',{title:'유튜브 프로젝트',workspace:'youtube',brief:'글로 시작한 이야기'});
  assert.equal(supplied.status,201);
  const youtube = (await supplied.json()).project;
  assert.equal(youtube.workspace,'youtube');
  assert.equal(youtube.brief,'글로 시작한 이야기');
  assert.equal((await post('/api/projects',{title:'잘못된 작업실',workspace:'invalid'})).status,400);
  const moved = await post('/api/projects/'+youtube.id,{rev:youtube.rev,workspace:'other'});
  assert.equal(moved.status,200);
  const movedProject = (await moved.json()).project;
  assert.equal(movedProject.workspace,'other');
  assert.equal(movedProject.brief,youtube.brief);
  assert.deepEqual(movedProject.scenes,youtube.scenes);
  assert.equal((await post('/api/projects/'+youtube.id,{rev:youtube.rev,workspace:'instagram'})).status,409);
  const listed = await (await get('/api/projects')).json();
  assert.deepEqual(Object.fromEntries(listed.map(project=>[project.id,project.workspace])),{
    [state.project.id]:'instagram',legacy:'instagram',[youtube.id]:'other'
  });

  assert.equal((await post('/api/reconnect',{})).status,409);
  const job = await post(endpoint+'/jobs',{scene:state.project.scenes[0].id,kind:'image',prompt:'테스트'});
  assert.equal(job.status,409);
  assert.deepEqual((await (await get(endpoint)).json()).jobs,[]);

  const approve = '/api/projects/'+movedProject.id+'/approve-scenes';
  const blank = await post(approve,{rev:movedProject.rev});
  assert.equal(blank.status,400);
  assert.equal((await (await get('/api/projects/'+movedProject.id)).json()).project.rev,movedProject.rev);

  const fixture = path.join(directory,movedProject.id,'project.json');
  const filled = JSON.parse(await readFile(fixture,'utf8'));
  const image = {file:'candidate.png',kind:'image',label:'테스트 후보'};
  filled.scenes[0].versions = [image];
  filled.scenes[0].selected = image.file;
  filled.scenes.push({...filled.scenes[0],id:'scene-two',status:'revise',note:'기존 메모'});
  await writeFile(fixture,JSON.stringify(filled));

  assert.equal((await post(approve,{rev:movedProject.rev-1})).status,409);
  const applied = await (await post(approve,{rev:movedProject.rev})).json();
  assert.equal(applied.project.rev,movedProject.rev+1);
  assert.deepEqual(applied.project.scenes.map(scene=>scene.status),['approved','approved']);
  assert.deepEqual(applied.project.scenes.map(scene=>scene.selected),[image.file,image.file]);
  assert.equal(applied.project.scenes[1].note,'기존 메모');
  const repeated = await (await post(approve,{rev:applied.project.rev})).json();
  assert.equal(repeated.project.rev,applied.project.rev);

  const beforeCaption=(await (await get(endpoint)).json()).project;
  const caption='\n📖 오늘의 기록\n\n#퇴사일기 #기록\n';
  assert.equal(beforeCaption.caption,'');
  assert.equal((await post(endpoint,{caption})).status,409);
  assert.equal((await post(endpoint,{caption,rev:beforeCaption.rev-1})).status,409);
  assert.equal((await post(endpoint,{caption:'📖'.repeat(2201),rev:beforeCaption.rev})).status,400);
  assert.equal((await post('/api/projects/'+youtube.id,{caption,rev:applied.project.rev})).status,400);
  const boundary=await post(endpoint,{caption:'📖'.repeat(2200),rev:beforeCaption.rev});
  assert.equal(boundary.status,200);

  const captionFile=path.join(directory,'caption.txt');
  await writeFile(captionFile,caption);
  const cliOptions={cwd:new URL('../',import.meta.url),env:{...process.env,STUDIO_PORT:String(port)}};
  const byFile=await run(process.execPath,['cli.mjs','caption',state.project.id,captionFile],cliOptions);
  assert.equal(JSON.parse(byFile.stdout).project.caption,caption);
  const stdin=spawn(process.execPath,['cli.mjs','caption',state.project.id,'-'],cliOptions);
  stdin.stdin.end(caption+'📖\n');
  const [exitCode]=await once(stdin,'exit');
  assert.equal(exitCode,0);
  const afterCaption=(await (await get(endpoint)).json()).project;
  assert.equal(afterCaption.caption,caption+'📖\n');
  assert.equal(afterCaption.brief,beforeCaption.brief);
  assert.deepEqual(afterCaption.scenes,beforeCaption.scenes);

  const thumbnailExport='a1234567';
  const captionProjectFolder=path.join(directory,state.project.id);
  const captionRecordPath=path.join(captionProjectFolder,'project.json');
  const captionRecord=JSON.parse(await readFile(captionRecordPath,'utf8'));
  captionRecord.exports=[{code:thumbnailExport}];
  await writeFile(captionRecordPath,JSON.stringify(captionRecord));
  const exportFolder=path.join(captionProjectFolder,'exports',thumbnailExport);
  const thumbnailUrl='/exports/'+state.project.id+'/'+thumbnailExport+'/instagram-thumbnail.png';
  assert.equal((await get(thumbnailUrl)).status,404);
  assert.equal((await (await get(endpoint)).json()).exports[0].thumbnail,undefined);
  await mkdir(exportFolder,{recursive:true});
  const thumbnail=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jX1sAAAAASUVORK5CYII=','base64');
  await writeFile(path.join(exportFolder,'instagram-thumbnail.png'),thumbnail);
  assert.equal((await (await get(endpoint)).json()).exports[0].thumbnail,true);
  const download=await get(thumbnailUrl+'?download');
  assert.equal(download.status,200);
  assert.equal(download.headers.get('content-type'),'image/png');
  assert.match(download.headers.get('content-disposition'),/^attachment;.*instagram-thumbnail\.png$/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()),thumbnail);

  await writeFile(captionRecordPath,JSON.stringify({...captionRecord,title:'걱정 없다는 말 / 테스트'}));
  await mkdir(path.join(exportFolder,'clips'));
  await writeFile(path.join(exportFolder,'timeline.mp4'),'timeline');
  await writeFile(path.join(exportFolder,'clips','01.mp4'),'motion clip');
  await writeFile(path.join(exportFolder,'captions.srt'),'한국어');
  await run('/usr/bin/zip',['-q','capcut.zip','timeline.mp4','captions.srt','clips/01.mp4'],{cwd:exportFolder});
  const originalArchive=await readFile(path.join(exportFolder,'capcut.zip'));
  const archiveUrl='/exports/'+state.project.id+'/'+thumbnailExport+'/capcut.zip?download';
  const archiveStem='capcut-걱정없다는말테스트-'+thumbnailExport;
  const savedArchive=path.join(directory,'archive-test.zip');
  async function readCapCutDownload() {
    const reply=await get(archiveUrl);
    assert.equal(reply.status,200,reply.ok?undefined:await reply.text());
    assert.equal(reply.headers.get('content-type'),'application/zip');
    assert.equal(decodeURIComponent(reply.headers.get('content-disposition')),"attachment; filename*=UTF-8''"+archiveStem+'.zip');
    await writeFile(savedArchive,Buffer.from(await reply.arrayBuffer()));
    return (await run('python3',['-m','zipfile','-l',savedArchive])).stdout.trimEnd().split('\n').slice(1)
      .map(entry=>entry.trim().split(/\s+/)[0]);
  }
  const entries=await readCapCutDownload();
  assert.deepEqual(entries.filter(entry=>!entry.endsWith('/')).sort(),[
    archiveStem+'/captions.srt',archiveStem+'/clips/01.mp4',archiveStem+'/timeline.mp4'
  ]);
  await writeFile(path.join(exportFolder,'short-en.srt'),'English subtitle');
  assert.ok((await readCapCutDownload()).includes(archiveStem+'/short-en.srt'));
  const coverA=path.join(exportFolder,'cover-a.png');
  const coverB=path.join(exportFolder,'cover-b.png');
  await writeFile(coverA,'cover A');
  const singleCover=await readCapCutDownload();
  assert.ok(singleCover.includes(archiveStem+'/cover-a.png'));
  assert.ok(!singleCover.includes(archiveStem+'/cover-b.png'));
  await writeFile(coverB,'cover B');
  assert.deepEqual((await readCapCutDownload()).filter(entry=>/\/cover-[ab]\.png$/.test(entry)).sort(),[
    archiveStem+'/cover-a.png',archiveStem+'/cover-b.png'
  ]);
  await writeFile(coverA,'cover 2');
  const modifiedTime=new Date('2020-01-01T00:00:00Z');
  await utimes(coverA,modifiedTime,modifiedTime);
  await readCapCutDownload();
  const updatedCover=await run('/usr/bin/unzip',['-p',savedArchive,archiveStem+'/cover-a.png']);
  assert.equal(updatedCover.stdout,'cover 2');
  assert.deepEqual(await readFile(path.join(exportFolder,'capcut.zip')),originalArchive);

  const sceneId=captionRecord.scenes[0].id;
  const motionId='4b7eb3ff-f2ee-4073-83a7-39c6524762e4';
  const sourceMotion='ystudio_'+motionId+'_00001_.mp4';
  const motionCode='a1234568';
  const editedCode='a1234569';
  const externalVideo='external.mp4';
  const editedVideo='edited.mp4';
  const entriesByCode={
    [thumbnailExport]:externalVideo,[motionCode]:sourceMotion,[editedCode]:editedVideo
  };
  await writeFile(path.join(captionProjectFolder,'jobs',motionId+'.json'),JSON.stringify({
    id:motionId,scene:sceneId,kind:'video',status:'complete',outputs:[{local:sourceMotion}]
  }));
  for (const [code,file] of Object.entries(entriesByCode)) {
    const folder=path.join(captionProjectFolder,'exports',code);
    await mkdir(folder,{recursive:true});
    await writeFile(path.join(folder,'manifest.json'),JSON.stringify({scenes:[{file,kind:'video'}]}));
  }
  captionRecord.scenes[0].versions.push({file:editedVideo,kind:'video',motionJob:motionId});
  const withMotion={...captionRecord,exports:Object.keys(entriesByCode).map(code=>({code})),review:externalVideo};
  await writeFile(captionRecordPath,JSON.stringify(withMotion));
  const motionState=await (await get(endpoint)).json();
  assert.deepEqual(motionState.exports.map(entry=>entry.comfyMotion),[false,true,true]);
  assert.equal(motionState.reviewComfyMotion,false);
  await writeFile(captionRecordPath,JSON.stringify({...withMotion,reviewMotionJob:motionId}));
  assert.equal((await (await get(endpoint)).json()).reviewComfyMotion,true);

  const videoProject=(await (await post('/api/projects',{title:'보관 테스트',workspace:'youtube'})).json()).project;
  const videoEndpoint='/api/projects/'+videoProject.id;
  const youtubePost={title:'영상 제목 📖',description:'동영상 설명\n\n#이야기 #일상\n'};
  assert.equal((await post(videoEndpoint,{youtubePost})).status,409);
  assert.equal((await post(endpoint,{youtubePost,rev:afterCaption.rev})).status,400);
  assert.equal((await post(videoEndpoint,{youtubePost:{...youtubePost,title:'<제목>'},rev:videoProject.rev})).status,400);
  assert.equal((await post(videoEndpoint,{youtubePost:{...youtubePost,description:'x'.repeat(5001)},rev:videoProject.rev})).status,400);
  const youtubeFile=path.join(directory,'youtube-post.json');
  await writeFile(youtubeFile,JSON.stringify(youtubePost));
  const koreanPost=JSON.parse((await run(process.execPath,['cli.mjs','youtube-post',videoProject.id,youtubeFile],cliOptions)).stdout).project;
  assert.deepEqual(koreanPost.youtubePost,youtubePost);
  assert.deepEqual(koreanPost.youtubePostEn,{title:'',description:''});
  const youtubePostEn={title:'English title 📖',description:'English description\n\n#Story #Shorts\n'};
  assert.equal((await post(videoEndpoint,{youtubePostEn})).status,409);
  assert.equal((await post(videoEndpoint,{youtubePostEn,rev:videoProject.rev})).status,409);
  assert.equal((await post(endpoint,{youtubePostEn,rev:afterCaption.rev})).status,400);
  assert.equal((await post(videoEndpoint,{youtubePostEn:{...youtubePostEn,title:'x'.repeat(101)},rev:koreanPost.rev})).status,400);
  assert.equal((await post(videoEndpoint,{youtubePostEn:{...youtubePostEn,description:'<text>'},rev:koreanPost.rev})).status,400);
  assert.equal((await post(videoEndpoint,{youtubePostEn:{...youtubePostEn,description:'x'.repeat(5001)},rev:koreanPost.rev})).status,400);
  await writeFile(youtubeFile,JSON.stringify(youtubePostEn));
  const videoPost=JSON.parse((await run(process.execPath,['cli.mjs','youtube-post-en',videoProject.id,youtubeFile],cliOptions)).stdout).project;
  assert.deepEqual(videoPost.youtubePost,youtubePost);
  assert.deepEqual(videoPost.youtubePostEn,youtubePostEn);
  assert.equal(videoPost.caption,'');

  const projectFolder=path.join(directory,videoProject.id);
  const jobFile=path.join(projectFolder,'jobs','4b7eb3ff-f2ee-4073-83a7-39c6524762e4.json');
  const testJob={id:'4b7eb3ff-f2ee-4073-83a7-39c6524762e4',status:'cleanup',created:new Date().toISOString(),inputRemote:'example.png'};
  await writeFile(jobFile,JSON.stringify(testJob));
  assert.equal((await post(videoEndpoint+'/trash',{rev:videoPost.rev})).status,409);
  await writeFile(jobFile,JSON.stringify({...testJob,status:'complete'}));
  assert.equal((await post(videoEndpoint+'/trash',{rev:videoPost.rev})).status,409);
  await writeFile(jobFile,JSON.stringify({...testJob,status:'complete',cleanedAt:new Date().toISOString(),cleanupVerified:['example.png']}));
  await writeFile(path.join(projectFolder,'media','image.png'),'fixture');
  assert.equal((await post(videoEndpoint+'/trash',{rev:videoPost.rev-1})).status,409);
  const trashed=await post(videoEndpoint+'/trash',{rev:videoPost.rev});
  assert.equal(trashed.status,200);
  assert.equal((await get(videoEndpoint)).status,404);
  assert.ok(!(await (await get('/api/projects')).json()).some(record=>record.id===videoProject.id));
  assert.equal(await readFile(path.join(directory,'.trash',videoProject.id,'media','image.png'),'utf8'),'fixture');
  assert.deepEqual(await (await get('/api/trash')).json(),[{id:videoProject.id,title:videoPost.title,workspace:'youtube',rev:videoPost.rev}]);
  assert.equal((await post(videoEndpoint+'/restore',{rev:videoPost.rev-1})).status,409);
  const restored=await (await post(videoEndpoint+'/restore',{rev:videoPost.rev})).json();
  assert.deepEqual(restored.project.youtubePost,youtubePost);
  assert.deepEqual(restored.project.youtubePostEn,youtubePostEn);
  assert.equal(restored.project.rev,videoPost.rev+1);
  assert.deepEqual(await (await get('/api/trash')).json(),[]);
  assert.equal(await readFile(path.join(projectFolder,'media','image.png'),'utf8'),'fixture');
  const listingEntry=async()=>(await (await get('/api/projects')).json()).find(record=>record.id===videoProject.id);
  assert.equal(restored.project.published,false);
  assert.equal((await listingEntry()).published,false);
  const {rev}=restored.project;
  assert.equal((await post(videoEndpoint,{published:true})).status,409);
  assert.equal((await post(videoEndpoint,{published:'true',rev})).status,400);
  assert.equal((await post(videoEndpoint,{published:true,rev})).status,200);
  assert.equal((await listingEntry()).published,true);
  assert.equal((await post(videoEndpoint,{published:false,rev})).status,409);
  const publishedState=(await (await get(videoEndpoint)).json()).project;
  assert.equal(publishedState.published,true);
  assert.equal((await post(videoEndpoint,{published:false,rev:publishedState.rev})).status,200);
  assert.equal((await listingEntry()).published,false);
});
