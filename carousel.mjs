import { createHash } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { asset, atomic, fail, folder, mediaPattern, uid } from './store.mjs';

export const isCarousel = record => record.format === 'carousel';
export const slideLimit = 20;
const blockTypes = new Set(['cover','tag','key','body','burst']);
const statuses = new Set(['pending','approved','revise']);
const photos = /\.(jpe?g|png|webp)$/i;
const slideNumber = index => String(index+1).padStart(2,'0')+'.jpg';
const digest = value => createHash('sha256').update(value).digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const ratio = value => Number.isFinite(value) && value>=0 && value<=1;
const short = (text,limit) => {
  if (typeof text!=='string'||text.length>limit) throw fail('슬라이드 문구의 길이와 형식을 확인해 주세요.');
  return text;
};

export function newSlide() {
  return {id:uid(),title:'새 슬라이드',status:'pending',versions:[],selected:null,
    crop:{x:.5,y:.5,zoom:1},blur:[],align:'top',blocks:[],prompt:'',note:''};
}

export function slideDesign(slide) {
  return {id:slide.id,selected:slide.selected,crop:slide.crop,blur:slide.blur,align:slide.align,blocks:slide.blocks};
}

export function updateSlides(record, changes, available, busy) {
  if (!Array.isArray(changes)||changes.length>slideLimit) throw fail('슬라이드는 최대 '+slideLimit+'장까지 넣을 수 있어요.');
  const previous=new Map(record.scenes.map(slide=>[slide.id,slide]));
  const visible=new Map(available.map(slide=>[slide.id,slide.versions]));
  const seen=new Set();
  const edits=changes.map(change=>{
    if (!object(change)) throw fail('슬라이드 입력 형식을 확인해 주세요.');
    const original='id' in change?previous.get(change.id):newSlide();
    if (!original||seen.has(original.id)) throw fail('슬라이드 ID가 없거나 중복됐어요.');
    seen.add(original.id);
    const slide={...original};
    if ('title' in change) slide.title=short(change.title,100).trim()||'새 슬라이드';
    if ('note' in change) slide.note=short(change.note,2000);
    if ('prompt' in change) slide.prompt=short(change.prompt,4000);
    if ('selected' in change) {
      if (change.selected!==null&&!visible.get(slide.id)?.some(version=>version.kind==='image'&&version.file===change.selected)) {
        throw fail('이 슬라이드에 속하는 사진을 선택해 주세요.');
      }
      slide.selected=change.selected;
    }
    if ('crop' in change) {
      const {x,y,zoom}=object(change.crop)?change.crop:{};
      if (!ratio(x)||!ratio(y)||!Number.isFinite(zoom)||zoom<1) throw fail('크롭 중심은 0~1, 확대는 1 이상으로 입력해 주세요.');
      slide.crop={x,y,zoom};
    }
    if ('blur' in change) {
      if (!Array.isArray(change.blur)||change.blur.length>12||change.blur.some(box=>
        !Array.isArray(box)||box.length!==4||!box.every(ratio)||box[0]>=box[2]||box[1]>=box[3])) {
        throw fail('흐림 영역은 원본 비율 좌표 네 개를 왼쪽 위, 오른쪽 아래 순으로 입력해 주세요.');
      }
      slide.blur=change.blur;
    }
    if ('align' in change) {
      if (!['top','bottom'].includes(change.align)) throw fail('글 위치는 위 또는 아래를 선택해 주세요.');
      slide.align=change.align;
    }
    if ('blocks' in change) {
      if (!Array.isArray(change.blocks)||change.blocks.length>12||
          change.blocks.some(block=>!object(block)||!blockTypes.has(block.type))) throw fail('문구 블록은 지원하는 종류로 최대 12개까지 넣을 수 있어요.');
      slide.blocks=change.blocks.map(({type,text})=>({type,text:short(text,900)}));
    }
    if ('status' in change) {
      if (!statuses.has(change.status)||change.status==='approved'&&!slide.selected) throw fail('선택한 사진과 확인 상태를 확인해 주세요.');
      slide.status=change.status;
    } else if (JSON.stringify(slideDesign(slide))!==JSON.stringify(slideDesign(original))) slide.status='pending';
    return slide;
  });
  if (record.scenes.some(slide=>!seen.has(slide.id)&&busy.has(slide.id))) throw fail('생성이나 정리가 진행 중인 슬라이드는 작업이 끝난 뒤 삭제해 주세요.',409);
  return edits;
}

export const carouselKey = record => digest(JSON.stringify([record.caption??'',record.scenes.map(slideDesign)]));
const previewKey = slide => digest(JSON.stringify(slideDesign(slide))).slice(0,24);
const previewRoot = id => path.join(folder(id),'carousel-previews');
export const previewFile = (id,slideId,key) => path.join(previewRoot(id),slideId+'-'+key+'.jpg');
function removeSlidePreviews(id,slideId,keep=null) {
  const directory=previewRoot(id);
  if (!existsSync(directory)) return;
  for (const file of readdirSync(directory)) {
    if (file!==keep&&file.startsWith(slideId+'-')&&/^[a-f0-9-]+\.jpg$/.test(file)) rmSync(path.join(directory,file),{force:true});
  }
}
export function removeDeletedPreviews(id,removed) {
  for (const slide of removed) removeSlidePreviews(id,slide.id);
}
export function slidePreviews(record) {
  return record.scenes.map(slide=>{
    const key=previewKey(slide);
    return {...slide,previewKey:existsSync(previewFile(record.id,slide.id,key))?key:null};
  });
}

function checkedSlides(record,slides) {
  if (!slides.length) throw fail('먼저 슬라이드를 추가해 주세요.');
  for (const slide of slides) {
    const photo=slide.selected;
    if (typeof photo!=='string'||!mediaPattern.test(photo)||!photos.test(photo)||
        !slide.versions.some(version=>version.file===photo&&version.kind==='image')||
        !lstatSync(asset(record.id,photo),{throwIfNoEntry:false})?.isFile()) {
      throw fail(slide.title+' 슬라이드에 사진을 올리고 선택해 주세요.');
    }
  }
}

export async function renderCarousel({record,slides=record.scenes,preview=false,python,renderer,command}) {
  checkedSlides(record,slides);
  const directory=path.join(folder(record.id),'exports');
  const stage=mkdtempSync(path.join(directory,'.carousel-'));
  try {
    const input=path.join(stage,'input');
    const output=path.join(stage,'result');
    mkdirSync(path.join(input,'media'),{recursive:true,mode:0o700});
    atomic(path.join(input,'project.json'),{...record,scenes:slides});
    for (const name of new Set(slides.map(slide=>slide.selected))) linkSync(asset(record.id,name),path.join(input,'media',name));
    try {
      await command(python,[renderer,input,output],{timeout:180000});
    } catch (error) {
      throw fail('캐러셀을 만들지 못했어요. '+error.message.slice(-400),422);
    }
    const manifest=JSON.parse(readFileSync(path.join(output,'manifest.json'),'utf8'));
    const images=slides.map((slide,index)=>{
      const file=slideNumber(index);
      const entry=manifest.slides?.[index];
      const bytes=readFileSync(path.join(output,file));
      if (entry?.file!==file||entry.scene!==slide.id||entry.photo!==slide.selected||
          entry.sha256!==digest(bytes)||JSON.stringify(entry.blocks)!==JSON.stringify(slide.blocks)||
          bytes[0]!==0xff||bytes[1]!==0xd8) throw fail('슬라이드 렌더 결과를 검증하지 못했어요.',500);
      return file;
    });
    if (manifest.format!=='carousel'||manifest.size!==1080||manifest.slides.length!==slides.length||
        readdirSync(output).length!==images.length+1) throw fail('캐러셀 출력 형식을 확인해 주세요.',500);
    if (preview) {
      const [slide]=slides;
      const key=previewKey(slide);
      const parent=previewRoot(record.id);
      mkdirSync(parent,{recursive:true,mode:0o700});
      renameSync(path.join(output,images[0]),previewFile(record.id,slide.id,key));
      removeSlidePreviews(record.id,slide.id,slide.id+'-'+key+'.jpg');
      return;
    }
    const caption=record.caption??'';
    writeFileSync(path.join(output,'caption.txt'),caption,'utf8');
    await command('/usr/bin/zip',['-q','carousel.zip',...images,'caption.txt'],{cwd:output,timeout:120000});
    let code;
    do {code=uid().slice(0,8);} while(existsSync(path.join(directory,code)));
    renameSync(output,path.join(directory,code));
    return {code,format:'carousel',slides:slides.length,key:carouselKey(record)};
  } finally {
    rmSync(stage,{recursive:true,force:true});
  }
}
