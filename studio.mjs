import http from 'node:http';
import { createHash,randomInt } from 'node:crypto';
import { createReadStream,createWriteStream,existsSync,readFileSync,readdirSync,statSync,renameSync,rmSync,mkdirSync,mkdtempSync,writeFileSync,copyFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addProject, archiveProject, asset, atomic, fail, folder, idPattern, jobList, list, mediaPattern, newScene, now, project, saveProject, sceneOf, trashProjects, restoreProject, uid, validateWorkspace, workspaceOf } from './store.mjs';
import { advance,busyJob,command,connection,status } from './remote.mjs';
import { bilingualFiles,createBilingual,validateBilingual } from './bilingual.mjs';
import { carouselKey,isCarousel,newSlide,previewFile,removeDeletedPreviews,renderCarousel,slidePreviews,updateSlides } from './carousel.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.STUDIO_PORT || 8765);
const host = '127.0.0.1';
const origin = 'http://' + host + ':' + port;
const python = process.env.STUDIO_PYTHON || 'python3';
const verify = path.join(root,'verify.py');
const carouselRenderer = path.join(root,'render-carousel.py');
const sshConfig = path.resolve(process.env.STUDIO_SSH_CONFIG || path.join(root,'ssh-local.json'));
const link = connection(sshConfig);
const renderLocks = new Set();
const requestsInFlight = new Set();
const uploadingProjects = new Map();
const capcutDownloads = new Map();
const formats = {
  '.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.jpg':'image/jpeg','.jpeg':'image/jpeg','.png':'image/png','.webp':'image/webp',
  '.mp4':'video/mp4','.mov':'video/quicktime','.webm':'video/webm',
  '.wav':'audio/wav','.mp3':'audio/mpeg','.m4a':'audio/mp4','.aac':'audio/aac','.flac':'audio/flac',
  '.srt':'application/x-subrip; charset=utf-8','.txt':'text/plain; charset=utf-8','.zip':'application/zip'
};
const types = {
  image:['.jpg','.jpeg','.png','.webp'], video:['.mp4','.mov','.webm'],
  audio:['.wav','.mp3','.m4a','.aac','.flac']
};
let gpu = {configured:existsSync(sshConfig),connected:false,free:null};
async function remoteStatus() {
  return existsSync(sshConfig) ? {configured:true,...await status()} : {configured:false,connected:false,free:null};
}
let workerRunning = false;
let lastConnectionTry = 0;
const short = (value,max) => {
  if (typeof value !== 'string' || value.length > max) throw fail('입력 길이 또는 형식을 확인해 주세요.');
  return value;
};
const captionLimit = 2200;
function youtubePost(value) {
  const title=value?.title,description=value?.description;
  if (typeof title!=='string'||typeof description!=='string'||[...title].length>100||[...description].length>5000) {
    throw fail('유튜브 제목은 100자, 설명은 5,000자까지 입력할 수 있어요.');
  }
  if (/[<>\r\n]/u.test(title)||/[<>]/u.test(description)) throw fail('제목과 설명에는 꺾쇠를 쓸 수 없어요. 제목은 한 줄로 입력해 주세요.');
  return {title,description};
}
const duration = value => {
  if (!Number.isFinite(value) || value < 0.5 || value > 30) throw fail('장면 길이는 0.5~30초로 입력해 주세요.');
  return Math.round(value*10)/10;
};
function send(res,data,code=200) {
  res.writeHead(code,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});
  res.end(JSON.stringify(data));
}
async function readJSON(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > 512000) throw fail('입력이 너무 큽니다.',413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks)); }
  catch { throw fail('JSON 입력을 읽을 수 없습니다.'); }
}
function sendFile(req,res,file,download=false,name=path.basename(file)) {
  if (!existsSync(file) || !statSync(file).isFile()) throw fail('파일을 찾을 수 없습니다.',404);
  const size = statSync(file).size;
  const headers = {'Content-Type':formats[path.extname(file).toLowerCase()] || 'application/octet-stream','Accept-Ranges':'bytes','Cache-Control':'no-cache'};
  if (download) headers['Content-Disposition'] = "attachment; filename*=UTF-8''" + encodeURIComponent(name);
  if (req.headers.range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
    const start = match?.[1] ? Number(match[1]) : Math.max(0,size - Number(match?.[2]));
    const end = match?.[1] && match[2] ? Math.min(size-1,Number(match[2])) : size-1;
    if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) {
      res.writeHead(416,{'Content-Range':'bytes */' + size});
      res.end();
      return;
    }
    res.writeHead(206,{ ...headers,'Content-Length':end-start+1,'Content-Range':'bytes ' + start + '-' + end + '/' + size });
    createReadStream(file,{start,end}).pipe(res);
  } else {
    res.writeHead(200,{ ...headers,'Content-Length':size });
    createReadStream(file).pipe(res);
  }
}
function exportName(title,code,prefix='capcut') {
  const label=title.normalize('NFC').replace(/[‐‑‒–—―]/gu,'-').replace(/[^\p{L}\p{N}\p{M}_-]/gu,'')
    .replace(/^[\p{M}_-]+|[_-]+$/gu,'');
  return prefix+'-'+([...label].slice(0,36).join('')||'프로젝트')+'-'+code;
}
async function capcutDownload(directory,name) {
  if (!statSync(path.join(directory,'capcut.zip'),{throwIfNoEntry:false})?.isFile()) throw fail('파일을 찾을 수 없습니다.',404);
  const clips=path.join(directory,'clips');
  const candidates=['timeline.mp4','captions.srt','short-ko.srt','short-en.srt','README.txt',
    ...types.audio.map(extension=>'voice'+extension)];
  if (statSync(clips,{throwIfNoEntry:false})?.isDirectory()) {
    candidates.push(...readdirSync(clips).filter(file=>/^\d{2}\.[a-z0-9]+$/u.test(file)).sort().map(file=>path.join('clips',file)));
  }
  const members=candidates.flatMap(file=>{
    const stat=statSync(path.join(directory,file),{throwIfNoEntry:false});
    return stat?.isFile()?[[file,stat.ino,stat.size,stat.mtimeMs]]:[];
  });
  if (!members.some(([file])=>file==='timeline.mp4')) throw fail('편집용 영상을 찾을 수 없습니다.',404);
  // Cache by the source files, including captions added after the original export.
  const stamp=createHash('sha256').update(JSON.stringify([name,members])).digest('hex').slice(0,24);
  const cached=path.join(directory,'.capcut-'+stamp+'.zip');
  if (existsSync(cached)) return cached;
  if (!capcutDownloads.has(cached)) {
    capcutDownloads.set(cached,(async()=>{
      const stage=mkdtempSync(path.join(directory,'.capcut-'));
      try {
        const bundle=path.join(stage,'download.zip');
        await command(python,[path.join(root,'package-capcut.py'),directory,bundle,name,...members.map(([file])=>file)],{timeout:120000});
        renameSync(bundle,cached);
      } finally {
        rmSync(stage,{recursive:true,force:true});
      }
      return cached;
    })().finally(()=>capcutDownloads.delete(cached)));
  }
  return capcutDownloads.get(cached);
}
function timelineInputs(record) {
  return record.scenes.map(scene=>{
    const chosen=scene.versions.find(version=>version.file===scene.selected) || scene.versions[0];
    return chosen ? {file:chosen.file,text:scene.text,seconds:scene.seconds,kind:chosen.kind} : null;
  });
}
function exportManifest(record,entry) {
  if (!entry || !/^[a-f0-9]{8}$/.test(entry.code)) return null;
  try {
    return JSON.parse(readFileSync(path.join(folder(record.id),'exports',entry.code,'manifest.json'),'utf8'));
  } catch { return null; }
}
function exportMatches(record,manifest) {
  if (!Array.isArray(manifest?.scenes)) return false;
  const inputs=timelineInputs(record);
  return (manifest.voice||null)===(record.voice||null) && inputs.length===manifest.scenes.length &&
    inputs.every((scene,index)=>scene && Object.entries(scene).every(([name,value])=>value===manifest.scenes[index]?.[name]));
}
function motionMedia(record,jobs) {
  const videoJobs=jobs.filter(job=>job.kind==='video'&&['cleanup','complete'].includes(job.status)&&job.outputs?.length);
  const jobById=new Map(videoJobs.map(job=>[job.id,job]));
  const files=new Set(videoJobs.flatMap(job=>job.outputs.map(output=>output.local)));
  for (const scene of record.scenes) for (const version of scene.versions) {
    if (version.kind==='video'&&jobById.get(version.motionJob)?.scene===scene.id) files.add(version.file);
  }
  if (record.review&&jobById.has(record.reviewMotionJob)) files.add(record.review);
  return files;
}
function hasMotion(manifest,files) {
  return Array.isArray(manifest?.scenes)&&manifest.scenes.some(scene=>scene?.kind==='video'&&files.has(scene.file));
}
function scenesWithMedia(record,jobs) {
  return record.scenes.map(scene=>{
    const generated = jobs.filter(job=>job.scene===scene.id && ['cleanup','complete'].includes(job.status))
      .flatMap(job=>(job.outputs || []).map(output=>({file:output.local,kind:job.kind,label:job.kind==='image'?'ComfyUI 생성 이미지':'ComfyUI 생성 영상'})));
    return {...scene,versions:[...scene.versions,...generated]};
  });
}
const production=createBilingual({
  readiness:record=>timelineInputs({...record,scenes:scenesWithMedia(record,jobList(record.id))}),
  locks:renderLocks,python,renderer:path.join(root,'render-bilingual.py')
});
function startProduction() {
  void production.runNext().catch(error=>console.error(error.message));
}
function queueProduction(record,options) {
  const queued=production.queue(record,options);
  if (queued) setImmediate(startProduction);
  return queued;
}
const thumbnailFile='instagram-thumbnail.png';
function jobStatus(record) {
  const jobs=jobList(record.id);
  if (isCarousel(record)) {
    const project={...record,published:record.published===true,caption:record.caption??'',
      scenes:slidePreviews({...record,scenes:scenesWithMedia(record,jobs)})};
    const exports=record.exports??[];
    return {project,jobs:jobs.map(({prompt,seed,...job})=>job),gpu,exports,
      exportCurrent:exports.at(-1)?.key===carouselKey(record),rendering:renderLocks.has(record.id)};
  }
  const files=motionMedia(record,jobs);
  const project={...record,published:record.published===true,caption:record.caption??'',youtubePost:record.youtubePost??{title:'',description:''},
    youtubePostEn:record.youtubePostEn??{title:'',description:''},
    scenes:scenesWithMedia(record,jobs),workspace:workspaceOf(record.workspace)};
  const exports=(record.exports || []).map(entry=>{
    const file=/^[a-f0-9]{8}$/.test(entry.code)&&path.join(folder(record.id),'exports',entry.code,thumbnailFile);
    return {...entry,comfyMotion:hasMotion(exportManifest(record,entry),files),
      ...(file&&statSync(file,{throwIfNoEntry:false})?.isFile()?{thumbnail:true}:{})};
  });
  return {project,jobs:jobs.map(({prompt,seed,...job})=>job),gpu,exports,
    reviewComfyMotion:files.has(record.review),
    exportCurrent:exportMatches(project,exportManifest(record,exports.at(-1))),
    rendering:renderLocks.has(record.id),production:production.publicView(record)};
}
function checkRev(record,body) {
  if (body.rev !== undefined && record.rev !== body.rev) throw fail('다른 창이나 터미널에서 먼저 저장했습니다. 새로고침 후 다시 적용해 주세요.',409);
}
function requiredRev(record,body) {
  if (!Number.isInteger(body?.rev)) throw fail('현재 프로젝트 버전을 확인해 주세요.',409);
  checkRev(record,body);
}
async function createCarouselOutput(record,sceneId) {
  if (renderLocks.has(record.id)) throw fail('이미 캐러셀을 만들고 있어요.',409);
  const saved=jobStatus(record).project;
  const slides=sceneId?[sceneOf(saved,sceneId)]:saved.scenes;
  renderLocks.add(record.id);
  try {
    const output=await renderCarousel({record:saved,slides,preview:Boolean(sceneId),python,renderer:carouselRenderer,command});
    const latest=project(record.id);
    if (output) {
      latest.exports=[...(latest.exports??[]),{...output,at:now()}];
      saveProject(latest);
    }
    return {...jobStatus(latest),rendering:false};
  } finally {renderLocks.delete(record.id);}
}
function patchScene(id,sceneId,body) {
  const record = project(id);
  checkRev(record,body);
  const scene = sceneOf(record,sceneId);
  const allApproved=record.scenes.every(item=>item.status==='approved');
  if (record.bilingual && (('text' in body&&body.text!==scene.text)||('seconds' in body&&body.seconds!==scene.seconds))) scene.status='pending';
  if ('title' in body) scene.title = short(body.title,100);
  if ('text' in body) scene.text = short(body.text,900);
  if ('prompt' in body) scene.prompt = short(body.prompt,4000);
  if ('note' in body) scene.note = short(body.note,2000);
  if ('seconds' in body) scene.seconds = duration(body.seconds);
  if ('selected' in body) {
    const known = sceneOf(jobStatus(record).project,sceneId).versions;
    if (!known.some(version=>version.file===body.selected)) throw fail('이 장면에 속하는 후보를 선택해 주세요.');
    if (scene.selected !== body.selected && !body.status) scene.status = 'pending';
    scene.selected = body.selected;
  }
  if ('status' in body) {
    if (!['approved','pending','revise'].includes(body.status)) throw fail('검수 상태를 확인해 주세요.');
    if (body.status === 'approved' && !sceneOf(jobStatus(record).project,sceneId).versions.length) throw fail('승인할 후보가 없습니다.');
    scene.status = body.status;
  }
  saveProject(record);
  if (!allApproved&&record.scenes.every(item=>item.status==='approved')) queueProduction(record);
  return jobStatus(record);
}
async function upload(req,id,url) {
  const record = project(id);
  const kind = url.searchParams.get('kind');
  const extension = path.extname(url.searchParams.get('name') || '').toLowerCase();
  if (!Object.hasOwn(types,kind) || !types[kind].includes(extension)) throw fail('지원하는 파일 형식을 골라 주세요.');
  const role = url.searchParams.get('role');
  if (isCarousel(record)&&(kind!=='image'||role)) throw fail('캐러셀 슬라이드에는 사진만 올릴 수 있어요.');
  if (role === 'voice' && kind !== 'audio' || role === 'review' && kind !== 'video') throw fail('음성 또는 영상 형식이 맞지 않습니다.');
  const sceneId = url.searchParams.get('scene');
  if (role !== 'voice' && role !== 'review') sceneOf(record,sceneId);
  const motionJob=url.searchParams.get('motionJob');
  if (motionJob) {
    const source=jobList(id).find(job=>job.id===motionJob);
    if (kind!=='video'||source?.kind!=='video'||!['cleanup','complete'].includes(source.status)
      ||!source.outputs?.length||(role!=='review'&&source.scene!==sceneId)) throw fail('ComfyUI 영상의 원본 작업을 확인해 주세요.');
  }
  const name = uid()+extension;
  const destination = asset(id,name);
  const temp = destination + '.upload';
  const max = (kind==='image'?40:kind==='audio'?150:900)*1024**2;
  let total = 0;
  try {
    await pipeline(req,new Transform({
      transform(chunk,encoding,callback) {
        total += chunk.length;
        if (total > max) return callback(fail('파일 용량이 너무 큽니다.',413));
        callback(null,chunk);
      }
    }),createWriteStream(temp,{flags:'wx',mode:0o600}));
    await command(python,[verify,temp,kind,String(total)],{timeout:120000});
    const latest = project(id);
    if (role === 'voice') latest.voice = name;
    else if (role === 'review') {
      latest.review = name;
      latest.reviewMotionJob = motionJob;
    }
    else {
      const scene = sceneOf(latest,sceneId);
      scene.versions.push({file:name,kind,label:'가져온 ' + (kind==='video'?'영상':'이미지'),...(motionJob?{motionJob}:{})});
      scene.selected ||= name;
      scene.status = 'pending';
    }
    renameSync(temp,destination);
    return {...jobStatus(saveProject(latest)),uploaded:name};
  } catch (error) {
    rmSync(temp,{force:true});
    throw error;
  }
}
function srtTime(seconds) {
  const ms = Math.round(seconds * 1000);
  return [Math.floor(ms/3600000),Math.floor(ms/60000)%60,Math.floor(ms/1000)%60].map(n=>String(n).padStart(2,'0')).join(':') + ',' + String(ms%1000).padStart(3,'0');
}
async function createExport(id,burn) {
  if (renderLocks.has(id)) throw fail('이미 이 프로젝트를 렌더링하고 있습니다.',409);
  const record = jobStatus(project(id)).project;
  const scenes=timelineInputs(record);
  const missing=scenes.findIndex(scene=>!scene || !existsSync(asset(id,scene.file)));
  if (missing>=0) throw fail(record.scenes[missing].title+' 장면에 이미지나 영상을 먼저 넣어 주세요.');
  if (!scenes.length) throw fail('콘티에 장면을 추가해 주세요.');
  renderLocks.add(id);
  const code = uid().slice(0,8);
  const directory = path.join(folder(id),'exports',code);
  const clips = path.join(directory,'clips');
  const manifest = path.join(directory,'manifest.json');
  mkdirSync(clips,{recursive:true,mode:0o700});
  try {
    atomic(manifest,{scenes,burn,voice:record.voice});
    let elapsed = 0;
    const srt = scenes.map((scene,index)=>{
      const start = elapsed;
      elapsed += scene.seconds;
      return (index+1)+'\n'+srtTime(start)+' --> '+srtTime(elapsed)+'\n'+scene.text.replace(/\n{2,}/g,'\n')+'\n';
    }).join('\n');
    writeFileSync(path.join(directory,'captions.srt'),srt,'utf8');
    for (const [index,scene] of scenes.entries()) {
      copyFileSync(asset(id,scene.file),path.join(clips,String(index+1).padStart(2,'0')+path.extname(scene.file)));
    }
    if (record.voice) copyFileSync(asset(id,record.voice),path.join(directory,'voice'+path.extname(record.voice)));
    await command(python,[path.join(root,'render.py'),folder(id),manifest,path.join(directory,'timeline.mp4')],{timeout:900000});
    writeFileSync(path.join(directory,'README.txt'),'CapCut에 timeline.mp4를 넣고 Captions 메뉴에서 captions.srt를 가져오세요.\nclips에는 장면 순서대로 원본 후보를 넣었습니다.\n자막 포함 렌더에서는 영상에 이미 자막이 합성되어 있습니다.\n','utf8');
    await command('/usr/bin/zip',['-q','-r',path.join(directory,'capcut.zip'),'.','-x','capcut.zip','manifest.json'],{timeout:120000,cwd:directory});
    const latest = project(id);
    latest.exports = [...(latest.exports || []),{code,at:now(),burn,seconds:elapsed}];
    return {...jobStatus(saveProject(latest)),rendering:false};
  } finally {
    renderLocks.delete(id);
  }
}
async function dispatch(req,res) {
  if (req.headers.host !== host+':'+port && req.headers.host !== 'localhost:'+port) throw fail('이 맥에서만 접근할 수 있습니다.',403);
  if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && ![origin,'http://localhost:'+port].includes(req.headers.origin))) throw fail('이 작업실 탭에서 다시 시도해 주세요.',403);
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
  const url = new URL(req.url,origin);
  const parts = url.pathname.split('/').slice(1).map(decodeURIComponent);
  const [route,id,view,item,filename] = parts;
  if (req.method === 'GET' && ['','index.html','studio.css','studio.js','carousel.js'].includes(route) && parts.length === 1) return sendFile(req,res,path.join(root,'web',route || 'index.html'));
  if (req.method === 'GET' && route==='media' && parts.length===3) return sendFile(req,res,asset(id,view),url.searchParams.has('download'));
  if (req.method==='GET'&&route==='carousel-preview'&&parts.length===4&&idPattern.test(view)&&/^[a-f0-9]{24}$/.test(item)) {
    const record=project(id);
    const slide=isCarousel(record)&&sceneOf(jobStatus(record).project,view);
    if (!slide||slide.previewKey!==item) throw fail('미리보기를 다시 만들어 주세요.',404);
    return sendFile(req,res,previewFile(id,view,item));
  }
  if (req.method==='GET'&&route==='exports'&&parts.length===4&&/^[a-f0-9]{8}$/.test(view)&&
      (['carousel.zip','caption.txt'].includes(item)||/^\d{2}\.jpg$/.test(item))) {
    const record=project(id);
    if (!isCarousel(record)||!record.exports?.some(entry=>entry.code===view&&entry.format==='carousel')) throw fail('캐러셀을 찾을 수 없어요.',404);
    const download=url.searchParams.has('download');
    const name=item==='carousel.zip'?exportName(record.title,view,'carousel')+'.zip':item;
    return sendFile(req,res,path.join(folder(id),'exports',view,item),download,name);
  }
  if (req.method === 'GET' && route==='exports' && parts.length===4 && /^[a-f0-9]{8}$/.test(view) && ['timeline.mp4','capcut.zip','captions.srt',thumbnailFile,...bilingualFiles].includes(item)) {
    const directory=path.join(folder(id),'exports',view);
    const download=url.searchParams.has('download');
    if (item==='capcut.zip'&&download) {
      const name=exportName(project(id).title,view);
      return sendFile(req,res,await capcutDownload(directory,name),true,name+'.zip');
    }
    return sendFile(req,res,path.join(directory,item),download);
  }
  if (route!=='api') throw fail('페이지를 찾을 수 없습니다.',404);
  if (req.method==='POST' && req.headers['x-studio-request']!=='1') throw fail('작업실 요청 헤더가 필요합니다.',403);
  if (id==='health' && req.method==='GET') return send(res,{ok:true,gpu});
  if (id==='trash' && !view && req.method==='GET') return send(res,trashProjects().map(record=>
    ({id:record.id,title:record.title,workspace:workspaceOf(record.workspace),rev:record.rev})));
  if (id==='reconnect' && req.method==='POST') {
    if (!existsSync(sshConfig)) throw fail('원격 연결 설정 파일이 필요합니다.',409);
    await link.reconnect();
    gpu=await remoteStatus();
    return send(res,{gpu});
  }
  if (id!=='projects') throw fail('요청을 찾을 수 없습니다.',404);
  if (!view && req.method==='GET') return send(res,list().map(record=>{
    const {id,title,rev,workspace,scenes,review}=record;
    const jobs=jobList(id);
    const pending=jobs.filter(busyJob);
    const files=motionMedia(record,jobs);
    return {id,title,rev,workspace:workspaceOf(workspace),published:record.published===true,sceneCount:scenes.length,
      ...(isCarousel(record)?{format:'carousel',photoCount:scenes.filter(scene=>scene.selected).length}:{}),
      approved:scenes.filter(scene=>scene.status==='approved').length,
      pending:pending.length,cleanup:pending.filter(job=>job.status==='cleanup').length,
      videoReady:files.has(review)||Boolean(record.exports?.some(entry=>hasMotion(exportManifest(record,entry),files)))};
  }));
  if (!view && req.method==='POST') {
    const {title,workspace='instagram',brief='',format='video'} = await readJSON(req);
    if (!['video','carousel'].includes(format)||format==='carousel'&&workspace!=='instagram') throw fail('캐러셀은 인스타 작업실에서 만들 수 있어요.');
    return send(res,jobStatus(addProject(uid(),short(title,100).trim() || '새 프로젝트',
      [format==='carousel'?newSlide():newScene()],validateWorkspace(workspace),short(brief,12000),format==='carousel'?format:undefined)),201);
  }
  if (!idPattern.test(view)) throw fail('프로젝트 ID를 확인해 주세요.');
  if (!item && req.method==='GET') return send(res,jobStatus(project(view)));
  if (!item && req.method==='POST') {
    const body = await readJSON(req);
    const record = project(view);
    if (('caption' in body||'youtubePost' in body||'youtubePostEn' in body||'published' in body)&&!Number.isInteger(body.rev)) throw fail('현재 프로젝트 버전을 확인해 주세요.',409);
    checkRev(record,body);
    if ('published' in body) {
      if (typeof body.published!=='boolean') throw fail('업로드 완료 여부를 확인해 주세요.');
      record.published=body.published;
    }
    if ('title' in body) record.title = short(body.title,100).trim() || record.title;
    if ('brief' in body) record.brief = short(body.brief,12000);
    if ('workspace' in body) record.workspace = validateWorkspace(body.workspace);
    if (isCarousel(record)&&record.workspace!=='instagram') throw fail('캐러셀은 인스타 작업실에만 둘 수 있어요.');
    if ('caption' in body) {
      if (workspaceOf(record.workspace)!=='instagram') throw fail('인스타 프로젝트에서 게시 글을 저장할 수 있어요.');
      if (typeof body.caption!=='string' || [...body.caption].length>captionLimit) throw fail('게시 글은 2,200자까지 입력할 수 있어요.');
      record.caption=body.caption;
    }
    for (const field of ['youtubePost','youtubePostEn']) {
      if (!(field in body)) continue;
      if (workspaceOf(record.workspace)!=='youtube') throw fail('유튜브 프로젝트에서 제목과 설명을 저장할 수 있어요.');
      record[field]=youtubePost(body[field]);
    }
    return send(res,jobStatus(saveProject(record)));
  }
  if (req.method!=='POST') throw fail('요청을 찾을 수 없습니다.',404);
  if (item==='upload') {
    uploadingProjects.set(view,(uploadingProjects.get(view)||0)+1);
    try { return send(res,await upload(req,view,url)); }
    finally {
      const count=uploadingProjects.get(view)-1;
      if (count) uploadingProjects.set(view,count);
      else uploadingProjects.delete(view);
    }
  }
  const body = await readJSON(req);
  if (item==='restore') {
    if (!Number.isInteger(body.rev)) throw fail('휴지통 목록을 다시 확인해 주세요.',409);
    return send(res,jobStatus(restoreProject(view,body.rev)));
  }
  const record = project(view);
  if (['carousel','carousel-preview','render-carousel'].includes(item)) {
    if (!isCarousel(record)) throw fail('인스타 캐러셀 프로젝트를 선택해 주세요.',409);
    requiredRev(record,body);
    if (item==='carousel') {
      if (uploadingProjects.has(view)) throw fail('사진 업로드가 끝난 뒤 저장해 주세요.',409);
      const jobs=jobList(view);
      const scenes=updateSlides(record,body.scenes,scenesWithMedia(record,jobs),new Set(jobs.filter(busyJob).map(job=>job.scene)));
      const retained=new Set(scenes.map(slide=>slide.id));
      const removed=record.scenes.filter(slide=>!retained.has(slide.id));
      if (removed.length&&renderLocks.has(view)) throw fail('캐러셀 이미지 제작이 끝난 뒤 삭제해 주세요.',409);
      record.scenes=scenes;
      saveProject(record);
      try {removeDeletedPreviews(view,removed);}
      catch (error) {console.error('캐러셀 미리보기 정리:',error.message);}
      return send(res,jobStatus(record));
    }
    if (item==='carousel-preview'&&!filename) throw fail('미리 볼 슬라이드를 선택해 주세요.');
    return send(res,await createCarouselOutput(record,item==='carousel-preview'?filename:null),201);
  }
  if (isCarousel(record)&&['scene','storyboard','export','reorder','approve-scenes','bilingual-plan','bilingual-start'].includes(item)) {
    throw fail('캐러셀 슬라이드 편집이나 캐러셀 내보내기를 사용해 주세요.',409);
  }
  if (item==='trash') {
    if (!Number.isInteger(body.rev)) throw fail('현재 프로젝트 버전을 확인해 주세요.',409);
    checkRev(record,body);
    const outstanding=jobList(view).some(job=>{
      const files=[job.inputRemote,...(job.outputs||[]).map(output=>output.filename)].filter(Boolean);
      return busyJob(job)||(files.length&&(!job.cleanedAt||job.cleanupError||files.some(file=>!job.cleanupVerified?.includes(file))));
    });
    const productionState=production.publicView(record)?.state;
    if (uploadingProjects.has(view)||renderLocks.has(view)||outstanding||['queued','subtitles','encoding'].includes(productionState)) {
      throw fail('파일 저장, 영상 제작 또는 원격 정리가 끝난 뒤 삭제해 주세요.',409);
    }
    archiveProject(view);
    return send(res,{archived:view});
  }
  if (item==='storyboard') {
    checkRev(record,body);
    if (!Array.isArray(body.scenes) || !body.scenes.length || body.scenes.length > 60) throw fail('콘티에는 1~60개 장면이 필요합니다.');
    const ids = new Set();
    for (const change of body.scenes) {
      if (change.id) {
        if (ids.has(change.id)) throw fail('같은 장면 ID가 여러 번 들어 있습니다.');
        ids.add(change.id);
      }
    }
    const edits = body.scenes.map(change=>{
      const scene = change.id ? sceneOf(record,change.id) : newScene();
      const updated = {...scene};
      if ('title' in change) updated.title = short(change.title,100);
      if ('text' in change) updated.text = short(change.text,900);
      if ('prompt' in change) updated.prompt = short(change.prompt,4000);
      if ('seconds' in change) updated.seconds = duration(change.seconds);
      if (record.bilingual&&(scene.text!==updated.text||scene.seconds!==updated.seconds)) updated.status='pending';
      return updated;
    });
    if (edits.length + record.scenes.filter(scene=>!ids.has(scene.id)).length > 60) throw fail('장면은 최대 60개입니다.');
    // Preserve existing scenes and their media, except an untouched starter scene.
    const queuedScenes = new Set(jobList(view).map(job=>job.scene));
    record.scenes = [...edits,...record.scenes.filter(scene=>!ids.has(scene.id) && (scene.versions.length || scene.text || scene.prompt || scene.title!=='새 장면' || queuedScenes.has(scene.id)))];
    if ('brief' in body) record.brief = short(body.brief,12000);
    return send(res,jobStatus(saveProject(record)));
  }
  if (item==='bilingual-plan') {
    if (!Number.isInteger(body.rev)) throw fail('현재 프로젝트 버전을 확인해 주세요.',409);
    checkRev(record,body);
    record.bilingual=validateBilingual(record,body.scenes);
    saveProject(record);
    return send(res,jobStatus(record));
  }
  if (item==='bilingual-start') {
    if (!Number.isInteger(body.rev)) throw fail('현재 프로젝트 버전을 확인해 주세요.',409);
    checkRev(record,body);
    if (!queueProduction(record,{retry:true}) && ['waiting','ready',undefined].includes(production.publicView(record)?.state)) {
      throw fail('승인된 장면과 저장된 한·영 문구를 먼저 확인해 주세요.',409);
    }
    return send(res,jobStatus(record));
  }
  if (item==='approve-scenes') {
    if (!Number.isInteger(body.rev)) throw fail('프로젝트를 새로고침한 뒤 다시 승인해 주세요.',409);
    checkRev(record,body);
    const scenes=jobStatus(record).project.scenes;
    if (!scenes.length || scenes.some(scene=>!scene.versions.length)) throw fail('모든 장면에 확인할 이미지나 영상을 넣어 주세요.');
    if (record.scenes.some(scene=>scene.status!=='approved')) {
      for (const scene of record.scenes) scene.status='approved';
      saveProject(record);
      queueProduction(record);
    }
    return send(res,jobStatus(record));
  }
  if (item==='scene' && filename) return send(res,patchScene(view,filename,body));
  if (item==='scene') {
    checkRev(record,body);
    if (record.scenes.length >= 60) throw fail('프로젝트나 에피소드를 나눠 주세요.');
    const scene = newScene();
    if ('title' in body) scene.title = short(body.title,100);
    if ('text' in body) scene.text = short(body.text,900);
    if ('seconds' in body) scene.seconds = duration(body.seconds);
    record.scenes.push(scene);
    return send(res,jobStatus(saveProject(record)),201);
  }
  if (item==='reorder') {
    checkRev(record,body);
    const index = record.scenes.findIndex(scene=>scene.id===body.scene);
    const next = index + (body.delta===-1?-1:1);
    if (index < 0 || next < 0 || next >= record.scenes.length) throw fail('이 방향으로 옮길 장면이 없습니다.');
    const [scene] = record.scenes.splice(index,1);
    record.scenes.splice(next,0,scene);
    return send(res,jobStatus(saveProject(record)));
  }
  if (item==='export') return send(res,await createExport(view,body.burn===true),201);
  if (item==='cleanup-retry') {
    const job=jobList(view).find(entry=>entry.id===body.job);
    if (!job) throw fail('작업을 찾을 수 없습니다.',404);
    if (job.status!=='cleanup') throw fail('정리 대기 중인 작업만 재시도할 수 있습니다.',409);
    if (requestsInFlight.has(job.id)) throw fail('이미 정리를 시도하고 있습니다.',409);
    await runJob(job,true);
    return send(res,jobStatus(project(view)));
  }
  if (item==='jobs') {
    if (!existsSync(sshConfig)) throw fail('원격 생성 전에 SSH 연결을 설정해 주세요.',409);
    const scene = sceneOf(jobStatus(record).project,body.scene);
    if (!['image','video'].includes(body.kind)) throw fail('생성 형식을 확인해 주세요.');
    if (isCarousel(record)&&body.kind!=='image') throw fail('캐러셀에서는 사진만 생성할 수 있어요.');
    const prompt = short(body.prompt,4000).trim();
    if (!prompt) throw fail('생성 프롬프트를 적어 주세요.');
    if (jobList(view).some(job=>job.scene===scene.id && busyJob(job))) throw fail('이 장면에서 처리 중인 작업이 있습니다.',409);
    const input = body.kind==='video' ? scene.versions.find(version=>version.file===body.input && version.kind==='image')?.file : null;
    if (body.kind==='video' && !input) throw fail('영상의 기준 이미지를 선택해 주세요.');
    const jobId=uid(), prefix='ystudio_'+jobId;
    const job={id:jobId,project:view,scene:scene.id,kind:body.kind,prompt,input,prefix,seconds:scene.seconds,seed:randomInt(2**31),status:'preparing',created:now(),message:''};
    atomic(path.join(folder(view),'jobs',jobId+'.json'),job);
    void worker();
    return send(res,jobStatus(project(view)),202);
  }
  throw fail('요청을 찾을 수 없습니다.',404);
}
async function runJob(job, reconnect=false) {
  if (requestsInFlight.has(job.id)) return;
  requestsInFlight.add(job.id);
  try {
    if (reconnect) {
      try { await link.reconnect(); } catch {}
    }
    await advance(job,{
      save:next=>atomic(path.join(folder(job.project),'jobs',job.id+'.json'),next),
      workspace:folder(job.project),workflows:path.join(root,'workflows'),link,python,verify
    });
  } finally {
    requestsInFlight.delete(job.id);
  }
}
async function worker() {
  if (workerRunning) return;
  workerRunning=true;
  try {
    gpu=await remoteStatus();
    if (!gpu.configured) return;
    const jobs=list().flatMap(record=>jobList(record.id)).filter(busyJob);
    if (!gpu.connected && jobs.length && Date.now()-lastConnectionTry>30000) {
      lastConnectionTry=Date.now();
      try { await link.reconnect(); } catch {}
      gpu=await remoteStatus();
    }
    let submitting = jobs.some(job=>requestsInFlight.has(job.id) && ['preparing','uploading','submitting'].includes(job.status));
    for (const job of jobs) {
      if (requestsInFlight.has(job.id)) continue;
      if (job.status==='cleanup' && Date.parse(job.cleanupNextAt)>Date.now()) continue;
      if (['preparing','uploading'].includes(job.status)) {
        if (submitting) continue;
        submitting=true;
      }
      void runJob(job).catch(error=>console.error(error.message));
    }
  } finally {
    workerRunning=false;
  }
}
const server=http.createServer((req,res)=>dispatch(req,res).catch(error=>{
  if (res.headersSent) {res.destroy();return;}
  if (!error.status) console.error(error.message);
  send(res,{error:error.status?error.message:'실행 오류: '+error.message.slice(0,400)},error.status || 500);
}));
server.requestTimeout = 950000;
server.listen(port,host,()=>{console.log(origin);startProduction();void worker().catch(error=>console.error(error.message));});
setInterval(startProduction,2000);
setInterval(()=>void worker().catch(error=>console.error(error.message)),4500);
