import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import path from 'node:path';
import { asset, atomic, fail, folder, list, now, project, read, uid } from './store.mjs';

export const bilingualFiles = ['short-master.mp4','short-ko.mp4','short-en.mp4','short-ko.srt','short-en.srt'];
const active = new Set(['subtitles','encoding']);
const normalize = text => text.trim().replace(/\s+/gu,' ');
const directory = id => path.join(folder(id),'runs');
const statePath = (id,key) => path.join(directory(id),'bilingual-'+key+'.json');

export function validateBilingual(record, elements) {
  if (record.workspace!=='youtube' || !record.scenes.length ||
      !Array.isArray(elements) || elements.length!==record.scenes.length) {
    throw fail('유튜브 프로젝트의 모든 장면에 한·영 문구를 정해 주세요.');
  }
  return elements.map((item,index)=>{
    const scene=record.scenes[index];
    const validCues=cues=>Array.isArray(cues)&&cues.length>=1&&cues.length<=4&&
      cues.every(text=>typeof text==='string'&&text.trim()&&text.length<=900);
    if (item?.id!==scene.id || !validCues(item.ko) || !validCues(item.en) ||
        normalize(item.ko.join(' '))!==normalize(scene.text)) throw fail((index+1)+'번 장면의 한·영 문구를 확인해 주세요.');
    const motion=item.motion??0;
    if (!Number.isFinite(motion)||motion<0||motion>0.08) throw fail((index+1)+'번 장면의 확대 비율을 확인해 주세요.');
    return {id:scene.id,ko:item.ko.map(normalize),en:item.en.map(normalize),screenOnly:item.screenOnly===true,motion};
  });
}

export function createBilingual({readiness,locks,python,renderer}) {
  let current;
  function approvedInput(record) {
    if (record.workspace!=='youtube' || !record.bilingual || !record.scenes.length ||
        record.scenes.some(scene=>scene.status!=='approved')) return null;
    const pins=readiness(record);
    if (pins.some(pin=>!pin || pin.kind!=='image' || !existsSync(asset(record.id,pin.file)))) return null;
    let plan;
    try { plan=validateBilingual(record,record.bilingual); } catch { return null; }
    const scenes=pins.map((pin,index)=>({...plan[index],file:pin.file,seconds:pin.seconds}));
    const key=createHash('sha256').update(JSON.stringify(scenes)).digest('hex');
    return {key,scenes};
  }
  function runs(id) {
    const dir=directory(id);
    if (!existsSync(dir)) return [];
    return readdirSync(dir).filter(file=>/^bilingual-[a-f0-9]{64}\.json$/.test(file))
      .map(file=>read(path.join(dir,file))).sort((a,b)=>b.created.localeCompare(a.created));
  }
  function store(run) {
    atomic(statePath(run.project,run.key),run);
  }
  function queue(record,{retry=false}={}) {
    const input=approvedInput(record);
    if (!input) return false;
    const target=statePath(record.id,input.key);
    if (existsSync(target)) {
      const previous=read(target);
      if (retry&&previous.state==='failed') {
        store({...previous,state:'queued',reason:null,recoveries:0});
        return true;
      }
      return false;
    }
    mkdirSync(directory(record.id),{recursive:true,mode:0o700});
    store({...input,project:record.id,code:uid().slice(0,8),revision:record.rev,
      state:'queued',recoveries:0,created:now(),reason:null});
    return true;
  }
  function publicView(record) {
    if (!record.bilingual) return null;
    const input=approvedInput(record);
    const history=runs(record.id);
    const match=history.find(run=>run.key===input?.key);
    const previous=history.find(run=>run.state==='complete'&&run.key!==input?.key);
    if (!match) return {state:input?'ready':'waiting',previous:previous?.code};
    return {state:match.state,reason:match.reason,code:match.state==='complete'?match.code:null,previous:previous?.code};
  }
  function encode(run,stage) {
    return new Promise((resolve,reject)=>{
      const proc=spawn(python,[renderer,folder(run.project),path.join(stage,'manifest.json'),stage],
        {stdio:['ignore','pipe','pipe']});
      let stderr='',stdout='';
      const timeout=setTimeout(()=>proc.kill('SIGKILL'),300000);
      proc.stdout.setEncoding('utf8').on('data',chunk=>{
        stdout+=chunk;
        let newline;
        while ((newline=stdout.indexOf('\n'))>=0) {
          const state=stdout.slice(0,newline).trim();
          stdout=stdout.slice(newline+1);
          if (active.has(state)) {
            run.state=state;
            try { store(run); } catch(error) {proc.kill();reject(error);}
          }
        }
      });
      proc.stderr.setEncoding('utf8').on('data',chunk=>{stderr=(stderr+chunk).slice(-3400);});
      proc.once('error',error=>{clearTimeout(timeout);reject(error);});
      proc.once('close',(code,signal)=>{
        clearTimeout(timeout);
        if (code===0) resolve();
        else reject(Error((stderr.trim().split('\n').at(-1)||signal||'영상 제작 종료').replace(/^ValueError: /,'').slice(0,250)));
      });
    });
  }
  async function runNext() {
    if (current) return;
    const candidates=list().filter(record=>record.bilingual);
    for (const record of candidates) {
      if (locks.has(record.id)) continue;
      let input,history;
      try {
        input=approvedInput(record);
        history=runs(record.id);
      } catch(error) {
        console.error('한·영 제작 상태 읽기 오류',record.id,error.message);
        continue;
      }
      for (const interrupted of history.filter(run=>active.has(run.state))) {
        if (interrupted.key!==input?.key) store({...interrupted,state:'failed',reason:'작업실이 종료된 뒤 승인한 내용이 바뀌었어요.'});
        else if (interrupted.recoveries<1) {
          interrupted.recoveries++;
          interrupted.state='queued';
          store(interrupted);
        } else {
          interrupted.state='failed';
          interrupted.reason='작업실이 다시 종료됐어요. 다시 시도할 수 있습니다.';
          store(interrupted);
        }
      }
      const run=history.find(entry=>entry.key===input?.key&&entry.state==='queued');
      if (!run) continue;
      current=record.id;
      locks.add(record.id);
      const base=path.join(folder(record.id),'exports');
      const stage=path.join(base,'.bilingual-'+run.code);
      const final=path.join(base,run.code);
      try {
        mkdirSync(stage,{recursive:true,mode:0o700});
        atomic(path.join(stage,'manifest.json'),{scenes:run.scenes});
        // If the service stopped only after publishing the files, recover the completed run.
        if (!bilingualFiles.every(file=>existsSync(path.join(final,file)))) {
          run.state='subtitles';
          store(run);
          await encode(run,stage);
          if (!bilingualFiles.every(file=>existsSync(path.join(stage,file)))) throw Error('완성 파일이 모두 생성되지 않았어요.');
          renameSync(stage,final);
        } else rmSync(stage,{recursive:true,force:true});
        store({...run,state:'complete',reason:null});
      } catch(error) {
        store({...run,state:'failed',reason:error.message.slice(0,250)});
      } finally {
        locks.delete(record.id);
        current=null;
      }
      return;
    }
  }
  return {queue,publicView,runNext};
}
