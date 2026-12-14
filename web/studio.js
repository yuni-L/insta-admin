const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const workspaces = {instagram:'인스타',youtube:'유튜브',other:'기타작업실'};
const workspaceOf = value => Object.hasOwn(workspaces,value) ? value : 'instagram';
const reviews = {pending:'확인 대기',approved:'승인됨',revise:'수정 요청'};
const productionSteps={queued:'제작 대기',subtitles:'자막 준비 중',encoding:'한·영 영상 만드는 중'};
const jobs = {preparing:'제출 대기',uploading:'이미지 전송 중',submitting:'접수 확인 중',queued:'원격 대기',running:'원격 생성 중',receiving:'이 Mac에 저장 중',cleanup:'원격 사본 정리 중',complete:'저장·정리 완료',failed:'실패'};
let view = null;
let records = [];
let sceneId = '';
let working = false;
const url = new URL(location.href);
let initialSection={brief:'storyboard',edit:'delivery',export:'delivery',post:'post-caption'}[url.searchParams.get('tab')];
let showProjects=url.searchParams.get('view')==='projects';
let pid = url.searchParams.get('project') || '';
let workspace = workspaceOf(url.searchParams.get('workspace'));
let renderPending = false;
let selectedVersion='';
let dirty=false;
const captionDrafts=new Map();
const captionLimit=2200;

async function api(route,body,raw) {
  const options = body === undefined ? {} : {
    method:'POST',
    headers:{'X-Studio-Request':'1',...(raw ? {} : {'Content-Type':'application/json'})},
    body:raw ? body : JSON.stringify(body)
  };
  const res = await fetch('/api/' + route,options);
  const result = await res.json();
  if (!res.ok) throw new Error(result.error || '작업을 완료하지 못했습니다.');
  return result;
}
const route = suffix => 'projects/' + encodeURIComponent(pid) + (suffix || '');
const media = (name,download=false) => '/media/' + encodeURIComponent(pid) + '/' + encodeURIComponent(name) + (download?'?download':'');
const exp = (code,file) => '/exports/' + encodeURIComponent(pid) + '/' + code + '/' + file;
const chosen = scene => scene?.versions.find(version=>version.file===scene.selected) || scene?.versions[0];
const current = () => view.project.scenes.find(scene=>scene.id===sceneId) || view.project.scenes[0];
const notice = (text,kind='') => {
  const target=$('#status-message');
  target.className = 'banner '+kind;
  target.textContent = text;
};
function thumb(scene) {
  const pick=chosen(scene);
  const image=pick?.kind==='image' ? pick : scene.versions.find(version=>version.kind==='image');
  return image ? '<img src="'+media(image.file)+'" alt="">' :
    '<span class="empty-still">'+(scene.versions.length?'영상':'미디어 없음')+'</span>';
}
function preview(version,attrs='') {
  if (!version) return '<div class="empty-still">미디어가 없습니다</div>';
  if (version.kind==='image') return '<img src="'+media(version.file)+'" alt="'+esc(version.label)+'">';
  const fragment = version.start !== undefined ? '#t='+version.start+','+version.end : '';
  return '<video controls playsinline preload="metadata" src="'+media(version.file)+fragment+'" '+attrs+'></video>';
}
const cleanupTime = value => new Date(value).toLocaleString('ko-KR',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit'});
function cleanupDetails(job) {
  const files = [...(job.outputs || []).map(output=>output.filename),...(job.inputRemote?[job.inputRemote]:[])];
  if (job.cleanedAt) {
    return '<small class="remote-file cleaned">'+
      (files.length ? '원격 삭제 확인 · '+files.length+'개 · '+cleanupTime(job.cleanedAt) : '정리할 원격 파일 없음')+
      '</small>';
  }
  if (job.status!=='cleanup') return '';
  const remaining = files.filter(file=>!(job.cleanupVerified || []).includes(file));
  return '<small class="remote-file cleanup-pending">삭제 확인 대기 · '+remaining.length+'개'+
    (job.cleanupError?'<br>실패 사유 · '+esc(job.cleanupError): '')+
    (job.cleanupLastAttempt?'<br>마지막 시도 · '+cleanupTime(job.cleanupLastAttempt): '')+
    (job.cleanupNextAt?'<br>다음 자동 시도 · '+cleanupTime(job.cleanupNextAt): '')+'</small>'+
    '<button class="btn" type="button" data-cleanup-job="'+esc(job.id)+'">지금 다시 시도</button>';
}
function remotePanel() {
  const gpu=view.gpu;
  const known=view.jobs.slice().reverse();
  const pending=known.filter(job=>!['complete','failed'].includes(job.status));
  const cleanup=pending.filter(job=>job.status==='cleanup');
  const other=[...pending.filter(job=>job.status!=='cleanup'),...known.filter(job=>!pending.includes(job))];
  const relevant=[...cleanup,...other.slice(0,5)];
  return '<section id="remote-panel"><div class="panel-heading"><h2>원격 작업</h2><span class="pill '+(gpu.connected?'':'wait')+'">'+(gpu.connected?'연결됨':gpu.configured?'연결 끊김':'설정 안 됨')+'</span></div>'+
    (gpu.configured === false ? '<p>원격 생성 연결이 설정되어 있지 않아요.</p>' : gpu.connected ? '<p class="description">'+esc(gpu.free===null?'GPU 상태 미확인':'GPU 여유 '+(gpu.free/1024**3).toFixed(1)+'GB')+'</p>' :
      '<button class="btn wide" data-act="reconnect">다시 연결</button>')+
    (relevant.length ? '<ul class="job-steps">'+relevant.map(job=>{
      const scene=view.project.scenes.find(scene=>scene.id===job.scene);
      return '<li><div>'+esc(scene?.title || '장면')+' · '+(job.kind==='image'?'이미지':'영상')+' <span class="job-id" title="'+esc(job.id)+'">'+job.id.slice(0,8)+'</span>'+
        (job.message?'<small class="remote-file">'+esc(job.message)+'</small>':'')+cleanupDetails(job)+'</div><span class="'+(['complete','running'].includes(job.status)?'':'pending')+'">'+(job.cleanupError?'삭제 미확인':jobs[job.status])+'</span></li>';
    }).join('')+'</ul>' : '<p>등록된 원격 작업이 없습니다.</p>')+'</section>';
}

function updateLocation() {
  url.searchParams.set('workspace',workspace);
  if (pid) url.searchParams.set('project',pid);
  else url.searchParams.delete('project');
  if (showProjects) url.searchParams.set('view','projects');
  else url.searchParams.delete('view');
  history.replaceState(null,'',url);
}
function setProject(project) {
  workspace=workspaceOf(project.workspace);
  pid=project.id;
  updateLocation();
}
const workspaceRecords = () => records.filter(record=>workspaceOf(record.workspace)===workspace);
const workspaceOptions = () => Object.entries(workspaces).map(([key,label])=>
  '<option value="'+key+'" '+(workspace===key?'selected':'')+'>'+label+'</option>').join('');
function filePicker(id,label,extensions) {
  return '<label class="file-picker btn"><input type="file" id="'+id+'" accept="'+extensions+'"><span>'+label+'</span></label>';
}
function projectOptions(items) {
  return items.map(record=>'<option value="'+esc(record.id)+'" '+(pid===record.id?'selected':'')+'>'+esc(record.title)+'</option>').join('');
}
function drawNavigation() {
  document.querySelectorAll('[data-workspace]').forEach(button=>{
    if (button.dataset.workspace===workspace) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  $('#project-switch').innerHTML=(view&&!showProjects
    ? '<select id="project-select" aria-label="프로젝트">'+projectOptions(workspaceRecords())+'</select>' : '')+
    '<button type="button" class="btn" data-act="new-project">새 프로젝트</button>';
}
function cardStatus(record) {
  if (record.published) return '업로드 완료';
  if (record.format==='carousel') return '캐러셀 · 사진 '+record.photoCount+'/'+record.sceneCount+'장';
  if (record.pending-record.cleanup>0) return '생성 중';
  if (record.cleanup) return '원격 정리 중';
  if (!record.sceneCount) return '기획';
  if (record.approved<record.sceneCount) return '장면 '+record.approved+'/'+record.sceneCount+' 승인';
  return record.videoReady?'영상 보기':'영상 만들기';
}
function drawProjectList() {
  const items=workspaceRecords().slice().reverse();
  $('#stage').innerHTML='<header class="project-head"><h1>'+workspaces[workspace]+' 프로젝트</h1>'+
    '<button class="text-button" data-act="trash-list">휴지통</button></header>'+
    (items.length ? '<div class="project-cards">'+items.map(record=>
      '<button class="project-card'+(record.published?' published':'')+'" data-project="'+esc(record.id)+'"><strong>'+esc(record.title)+'</strong><span>'+cardStatus(record)+'</span></button>').join('')+'</div>' :
      '<section class="sheet empty"><h2>아직 프로젝트가 없어요</h2><p>대화에서 기획을 시작하거나 새 프로젝트를 만들어 주세요.</p>'+
      '<button class="btn primary" data-act="new-project">새 프로젝트</button></section>');
}
function productionAction(production=view.production) {
  const state=production?.state;
  if (state==='ready'||state==='failed') return '<button class="btn primary" data-act="bilingual-start">'+
    (state==='failed'?'한·영 제작 다시 시도':'한·영판 지금 만들기')+'</button>';
  if (state==='complete') return '<button class="btn primary" data-act="delivery">한·영판 받기</button>';
  return '';
}
function projectStatus(production=view.production) {
  const scenes=view.project.scenes;
  const approved=scenes.filter(scene=>scene.status==='approved').length;
  const needsReview=scenes.findIndex(scene=>scene.status!=='approved'&&chosen(scene));
  const missing=scenes.findIndex(scene=>!chosen(scene));
  const active=view.jobs.filter(job=>!['complete','failed','cleanup'].includes(job.status)).length;
  const cleanup=view.jobs.filter(job=>job.status==='cleanup');
  const failedCleanup=cleanup.find(job=>job.cleanupError);
  let next='';
  if (productionSteps[production?.state]) next=productionSteps[production.state]+'이에요.';
  else if (production?.state==='failed') next='한·영 영상 제작에 문제가 생겼어요.';
  else if (production?.state==='complete') next='한·영 영상이 완성됐어요.';
  else if (production?.state==='waiting'&&needsReview<0&&missing<0) next='한·영 제작용 장면과 문구를 확인해 주세요.';
  else if (renderPending || view.rendering) next='영상과 CapCut 자료를 만들고 있어요.';
  else if (needsReview>=0) next=(needsReview+1)+'번 장면을 확인해 주세요.';
  else if (missing>=0) next=(missing+1)+'번 장면에 이미지나 영상을 넣어 주세요.';
  else if (view.exportCurrent) next=view.exports.at(-1)?.comfyMotion
    ?'모션 영상을 확인하거나 CapCut 자료를 받아 보세요.':'CapCut 자료를 받아 보세요.';
  else if (view.exports.length) next='현재 장면으로 영상을 다시 만들어 주세요.';
  else if (scenes.length) next='승인한 장면으로 영상을 만들 수 있어요.';
  else next='대화창에서 콘티를 시작하거나 장면을 추가해 주세요.';
  return '<div class="status-copy"><strong>'+next+'</strong><div class="status-chips">'+
    '<span>'+scenes.length+'장면 중 '+approved+'개 승인</span>'+
    (production?.state==='failed'?'<span class="wait">'+esc(production.reason)+'</span>':'')+
    (active?'<span class="busy">원격 생성 '+active+'건 진행 중</span>':'')+
    (cleanup.length?'<span class="wait">원격 정리 '+cleanup.length+'건 대기</span>':'')+
    (failedCleanup?'<button type="button" class="text-button" data-act="remote">정리 실패 확인</button>':'')+
    '</div></div>'+
    (needsReview>=0?'<button class="btn primary" data-scene="'+esc(scenes[needsReview].id)+'" data-jump="1">'+(needsReview+1)+'번 장면 보기</button>':
    production?productionAction(production):
    view.exportCurrent?'<a class="btn primary" href="'+exp(view.exports.at(-1).code,'capcut.zip')+'?download">CapCut 묶음 받기</a>':
    scenes.length&&missing<0&&!renderPending&&!view.rendering?'<button class="btn primary" data-act="render">'+(view.exports.length?'영상 다시 만들기':'영상 만들기')+'</button>':'');
}
function storyboard() {
  const scenes=view.project.scenes;
  return '<section class="sheet" id="storyboard" aria-labelledby="storyboard-title">'+
    '<div class="sheet-heading"><h2 id="storyboard-title">콘티</h2></div>'+
    (scenes.length?'<ol class="storyboard-list">'+scenes.map(scene=>
      '<li><div><strong>'+esc(scene.title)+'</strong><span class="hint">'+esc(scene.seconds)+'초</span></div>'+
      '<p>'+esc(scene.text||'콘티 문구를 아직 입력하지 않았어요.')+'</p></li>').join('')+'</ol>':
      '<p class="hint">아직 장면을 작성하지 않았어요.</p>')+'</section>';
}
function player() {
  const choices=[
    ...(view.reviewComfyMotion?[{label:'ComfyUI 모션 편집본',src:media(view.project.review)}]:[]),
    ...view.exports.filter(entry=>entry.comfyMotion).slice().reverse().map(entry=>({
      label:'ComfyUI 모션 · '+cleanupTime(entry.at)+' · '+entry.code,src:exp(entry.code,'timeline.mp4')
    }))
  ];
  return '<div class="sheet-heading"><h2>영상 미리보기</h2>'+
    (choices.length>1?'<select id="preview-source" aria-label="미리 볼 영상">'+choices.map(item=>
      '<option value="'+esc(item.src)+'">'+esc(item.label)+'</option>').join('')+'</select>':
      choices.length?'<span class="muted">'+esc(choices[0].label)+'</span>':'')+'</div>'+
    (choices.length?'<video class="main-video" controls playsinline preload="metadata" src="'+choices[0].src+'" aria-label="프로젝트 영상"></video>':
    '<div class="video-placeholder"><p>아직 ComfyUI 모션 영상이 없어요.</p></div>');
}
function drawSceneList() {
  const scenes=view.project.scenes;
  const active=current();
  const available=scenes.length && scenes.every(scene=>chosen(scene));
  const unapproved=scenes.some(scene=>scene.status!=='approved');
  $('#scene-list').innerHTML='<div class="sheet-heading"><h2>장면 <span class="count">'+scenes.length+'</span></h2>'+
    '<div class="actions"><button class="btn" data-act="add-scene">장면 추가</button>'+
    (available&&unapproved?'<button class="btn" data-act="approve-all">전체 승인</button>':'')+'</div></div>'+
    (scenes.length?'<div class="scene-scroll">'+scenes.map((scene,index)=>{
      const label=!chosen(scene)?'파일 필요':reviews[scene.status];
      return '<button class="scene-chip" data-scene="'+esc(scene.id)+'" aria-label="'+esc((index+1)+'번 '+scene.title+' · '+label)+'" aria-pressed="'+(active?.id===scene.id)+'">'+
        '<span class="thumb" title="'+esc(scene.title)+'">'+thumb(scene)+'</span><span class="chip-number">'+(index+1)+'번</span><span class="chip-status '+esc(scene.status)+'">'+label+'</span></button>';
    }).join('')+'</div>':'<p class="muted">장면이 없어요. 대화에서 콘티를 저장하거나 직접 추가할 수 있어요.</p>');
}
function drawSelection() {
  const scene=current();
  const target=$('#selection');
  target.hidden=!scene;
  if (!scene) return;
  const active=chosen(scene);
  const displayed=scene.versions.find(version=>version.file===selectedVersion)||active;
  const position=view.project.scenes.indexOf(scene)+1;
  target.innerHTML='<div class="sheet-heading"><h2 tabindex="-1">'+position+'. '+esc(scene.title)+'</h2><span class="badge '+esc(scene.status)+'">'+
    (active?reviews[scene.status]:'파일 필요')+'</span></div>'+
    '<p class="scene-text">'+esc(scene.text || '콘티 문구를 아직 입력하지 않았어요.')+'</p>'+
    (scene.note?'<p class="scene-note"><strong>확인 메모</strong> '+esc(scene.note)+'</p>':'')+
    '<div class="actions upload-actions">'+filePicker('scene-image-input','이미지 올리기','.jpg,.jpeg,.png,.webp')+
    filePicker('scene-video-input','영상 올리기','.mp4,.mov,.webm')+'</div>'+
    (scene.status==='approved'?'<p class="hint">새 파일을 올리면 이 장면이 다시 확인 대기로 바뀌어요.</p>':'')+
    (scene.versions.length>1?'<label class="version-field">미리 볼 버전<select id="scene-version">'+scene.versions.map((item,index)=>
      '<option value="'+esc(item.file)+'" '+(item.file===displayed.file?'selected':'')+'>버전 '+(index+1)+' · '+esc(item.label)+(item.file===active.file?' · 현재 선택':'')+'</option>').join('')+'</select></label>':'')+
    '<div class="actions scene-decisions">'+
    (displayed&&displayed.file!==active.file?'<button class="btn primary" data-act="use-version">이 버전으로 선택</button>':'')+
    (active&&scene.status!=='approved'&&displayed.file===active.file?'<button class="btn primary" data-act="approve-scene">장면 승인</button>':'')+
    (scene.versions.length>1||scene.reference?'<button class="btn" data-act="compare">나란히 보기</button>':'')+
    '<button class="btn" data-act="request">수정 요청</button><button class="text-button" data-act="edit-scene">장면 편집</button></div>'+
    '<div class="scene-media">'+preview(displayed)+'</div>';
}
function bilingualDelivery() {
  const result=view.production;
  const code=result.code||result.previous;
  const labels=[['short-ko.mp4','한국어 무음 영상'],['short-en.mp4','영어 무음 영상'],['short-master.mp4','글자·음성 없는 원본'],['short-ko.srt','CapCut 한국어 SRT'],['short-en.srt','CapCut 영어 SRT']];
  const heading='<div class="sheet-heading"><h2>한·영 영상</h2></div>';
  const state=productionSteps[result.state]||(result.state==='failed'?'제작 실패':result.state==='complete'?'제작 완료':result.state==='ready'?'시작할 수 있어요.':'장면 승인과 한·영 문구 확인이 필요해요.');
  return heading+'<p class="hint">'+state+(result.reason?' · '+esc(result.reason):'')+'</p>'+
    (code?'<p class="hint">'+(result.code?'CapCut에서 음성을 넣어 주세요. SRT에는 마지막 화면 질문을 뺐어요.':'이전 장면으로 만든 파일')+'</p><div class="actions">'+
    labels.map(([file,label])=>'<a class="btn" href="'+exp(code,file)+'?download">'+label+'</a>').join('')+'</div>':'')+
    (result.state==='ready'||result.state==='failed'?'<div class="actions">'+productionAction()+'</div>':'');
}
function drawDelivery() {
  if (view.project.format==='carousel') {drawCarouselDelivery();return;}
  if (view.production) { $('#delivery').innerHTML=bilingualDelivery(); return; }
  const latest=view.exports.at(-1);
  const review=view.project.review;
  const ready=view.project.scenes.length&&view.project.scenes.every(scene=>chosen(scene));
  const rendering=renderPending||view.rendering;
  $('#delivery').innerHTML='<div class="sheet-heading"><h2>영상 내보내기</h2></div>'+
    '<div class="actions">'+(latest?'<a class="btn '+(view.exportCurrent?'primary':'')+'" href="'+exp(latest.code,'capcut.zip')+'?download">'+
    (view.exportCurrent?'CapCut 묶음 받기':'이전 CapCut 묶음 받기')+'</a>'+
    '<a class="btn" href="'+exp(latest.code,'timeline.mp4')+'?download">영상 받기</a>':'')+
    (review?'<a class="btn" href="'+media(review,true)+'">가져온 편집본 받기</a>':'')+
    '<button class="btn '+(view.exportCurrent?'':'primary')+'" data-act="render" '+(!ready||rendering?'disabled':'')+'>'+
    (rendering?'영상 만드는 중…':latest?'현재 장면으로 다시 만들기':'영상 만들기')+'</button></div>'+
    (latest?'<p class="hint">'+(view.exportCurrent?'마지막으로 만든 영상':'현재 장면과 다른 이전 영상')+' · '+esc(cleanupTime(latest.at))+' · '+(latest.burn?'자막 포함':'자막은 ZIP의 SRT 파일')+'</p>':
    '<p class="hint">'+(ready?'현재 선택한 장면을 순서대로 이어 붙입니다.':'모든 장면에 이미지나 영상을 넣으면 영상을 만들 수 있어요.')+'</p>')+
    (view.exports.length>1?'<details><summary>이전 내보내기</summary><ul class="export-list">'+view.exports.slice(0,-1).reverse().map(entry=>
      '<li><span>'+esc(cleanupTime(entry.at))+' · '+(entry.burn?'자막 포함':'편집용')+'</span><a class="btn" href="'+exp(entry.code,'capcut.zip')+'?download">CapCut 묶음 받기</a></li>').join('')+'</ul></details>':'');
}
function postFields(record,key) {
  return key!=='caption' ? {title:record[key]?.title??'',caption:record[key]?.description??''} :
    {title:'',caption:record.caption??''};
}
const samePost=(left,right)=>left.title===right.title&&left.caption===right.caption;
const postLength=text=>[...text].length;
const hasAngleBracket=text=>/[<>]/u.test(text);
function postForm(key,language='') {
  const video=key!=='caption';
  const heading=video?'heading-'+key:'post-caption-title';
  return '<form data-form="caption" data-post-key="'+key+'" aria-labelledby="'+heading+'">'+
    (video?'<h3 id="heading-'+key+'">'+language+'</h3>'+
      (key==='youtubePostEn'?'<p class="hint">YouTube Studio의 ‘제목 및 설명 번역’에 넣을 영어 문구예요.</p>':'')+
      '<label>'+language+' 제목<input name="title" aria-describedby="title-count-'+key+'"></label>'+
      '<div class="actions"><button type="button" class="btn" data-act="copy-caption" data-post-field="title">'+language+' 제목 복사</button>'+
      '<span class="hint caption-count" id="title-count-'+key+'"></span></div><label for="post-text-'+key+'">'+language+' 설명</label>':'')+
    '<textarea id="post-text-'+key+'" name="caption" rows="8" '+(video?'':'aria-labelledby="'+heading+'" ')+
    'aria-describedby="caption-count-'+key+(video?' hashtag-count-'+key:'')+'"></textarea>'+
    (video?'<p class="hint" id="hashtag-count-'+key+'"></p>':'')+
    '<div class="actions"><button type="submit" class="btn primary">'+(video?language+' 저장':'게시 글 저장')+'</button>'+
    '<button type="button" class="btn" data-act="copy-caption">'+(video?language+' 설명 복사':'복사')+'</button>'+
    '<span id="caption-count-'+key+'" class="hint caption-count"></span></div>'+
    '<p class="hint caption-feedback" role="status"></p></form>';
}
function drawCaption() {
  const section=$('#post-caption');
  if (!section) return;
  const video=workspace==='youtube';
  section.innerHTML=video?
    '<h2 id="post-caption-title">유튜브 게시 글</h2>'+postForm('youtubePost','한국어')+postForm('youtubePostEn','영어'):
    '<h2 id="post-caption-title">게시 글 (캡션)</h2>'+postForm('caption');
  for (const form of section.querySelectorAll('form')) {
    const key=form.dataset.postKey;
    const fields=captionDrafts.get(key)?.fields??postFields(view.project,key);
    form.elements.caption.value=fields.caption;
    if (video) form.elements.title.value=fields.title;
    updateCaptionCount(form);
  }
}
function updateCaptionCount(form) {
  const key=form.dataset.postKey;
  const video=key!=='caption';
  const draft=captionDrafts.get(key);
  const {title,caption}=draft?.fields??postFields(view.project,key);
  const descriptionsLimit=video?5000:captionLimit;
  const count=postLength(caption);
  const angle=video&&hasAngleBracket(caption);
  const invalid=count>descriptionsLimit||angle;
  const counter=$('#caption-count-'+key);
  counter.textContent=count.toLocaleString('ko-KR')+' / '+descriptionsLimit.toLocaleString('ko-KR')+'자'+
    (angle?' · 꺾쇠 사용 불가':count>descriptionsLimit?' · 글자 수 초과':'');
  counter.classList.toggle('over',invalid);
  form.elements.caption.setAttribute('aria-invalid',String(invalid));
  form.querySelector('[data-act="copy-caption"]:not([data-post-field])').disabled=invalid||!count;
  let titleInvalid=false;
  if (video) {
    const titleLength=postLength(title);
    const titleAngle=hasAngleBracket(title);
    titleInvalid=titleLength>100||titleAngle;
    const titleCount=$('#title-count-'+key);
    titleCount.textContent=titleLength+' / 100자'+(titleAngle?' · 꺾쇠 사용 불가':titleLength>100?' · 글자 수 초과':'');
    titleCount.classList.toggle('over',titleInvalid);
    form.elements.title.setAttribute('aria-invalid',String(titleInvalid));
    form.querySelector('[data-post-field="title"]').disabled=titleInvalid||!titleLength;
    const tags=(caption.match(/(?:^|\s)#[\p{L}\p{N}_]+/gu)||[]).length;
    $('#hashtag-count-'+key).textContent='설명에 해시태그 '+tags+'개 · 이 작업실에서는 관련 태그 10개를 기준으로 써요.';
  }
  form.querySelector('[type="submit"]').disabled=invalid||titleInvalid||!draft;
}
async function copyCaption(form,field='caption') {
  const key=form.dataset.postKey;
  const text=(captionDrafts.get(key)?.fields??postFields(view.project,key))[field];
  const feedback=form.querySelector('.caption-feedback');
  try {
    await navigator.clipboard.writeText(text);
    if (feedback.isConnected) feedback.textContent=(field==='title'?'제목을':'게시 글을')+' 복사했어요.';
  } catch {
    if (!feedback.isConnected) return;
    showModal(field==='title'?'제목 복사':'게시 글 복사','<p class="hint">아래 텍스트를 복사해 주세요.</p>'+
      '<textarea rows="8" readonly aria-label="복사할 텍스트"></textarea>');
    const input=$('#modal textarea');
    input.value=text;
    input.focus();
    input.select();
  }
}
function saveCaption(form) {
  const key=form.dataset.postKey;
  const draft=captionDrafts.get(key);
  if (!draft||form.querySelector('[type="submit"]').disabled) return;
  void mutate(async()=>{
    const latest=await api(route());
    const current=postFields(latest.project,key);
    if (!samePost(current,draft.base)&&!samePost(current,draft.fields)) {
      const message='다른 창에서 게시 글을 먼저 바꿨어요. 입력한 글은 이 화면에 남아 있어요.';
      form.querySelector('.caption-feedback').textContent=message;
      throw Error(message);
    }
    const {title,caption}=draft.fields;
    const updated=key==='caption'?caption:{title,description:caption};
    const result=samePost(current,draft.fields)?latest:await api(route(),{[key]:updated,rev:latest.project.rev});
    const pending=captionDrafts.get(key);
    if (pending===draft) captionDrafts.delete(key);
    else if (pending) captionDrafts.set(key,{...pending,base:postFields(result.project,key)});
    else if (!samePost(current,draft.fields)) captionDrafts.set(key,{fields:draft.base,base:postFields(result.project,key)});
    return result;
  },'게시 글을 저장했어요.');
}
function storyFirst() {
  const record=view.project;
  return !record.review&&!view.exports.length&&!record.scenes.some(scene=>
    chosen(scene)||scene.text?.trim()||scene.prompt?.trim());
}
function storyStart() {
  const record=view.project;
  return '<section class="sheet story-start" id="story-start"><h2>어떤 이야기를 할까요?</h2>'+
    '<p class="muted">한 줄 메모만 있어도 시작할 수 있어요.</p>'+
    '<form data-form="brief"><label>이야기<textarea name="brief" rows="5" maxlength="12000" placeholder="떠오르는 장면이나 하고 싶은 말을 적어 주세요.">'+
    esc(record.brief)+'</textarea></label>'+
    '<button type="submit" class="btn primary">이야기 저장</button></form>'+
    '<div class="story-handoff"><button type="button" class="btn" data-act="copy-story">대화용 문장 복사</button>'+
    '<p class="hint">이야기를 저장하고 복사한 문장을 Claude나 Codex 대화창에 붙여 넣으면, 같은 프로젝트에서 콘티를 이어갈 수 있어요.</p></div></section>';
}
function drawStatus(production=view.production) {
  if (showProjects||!view) return;
  if (view.project.format==='carousel') return;
  const status=$('#project-status');
  const summary=projectStatus(production);
  if (!status.contains(document.activeElement)&&status.innerHTML!==summary) status.innerHTML=summary;
  const remoteLabel=view.gpu.connected?'연결됨':view.gpu.configured?'연결 끊김':'설정 안 됨';
  $('#remote-label').textContent=remoteLabel;
  if (!$('#remote-status').contains(document.activeElement)) $('#remote-status').innerHTML=remotePanel();
}
function episodeHead(record) {
  return '<header id="episode" class="project-head" data-id="'+esc(pid)+'"><div class="project-head-actions">'+
    '<button class="text-button back" data-act="projects">← 프로젝트 목록</button>'+
    '<button class="text-button danger" data-act="trash-project">프로젝트 삭제</button></div>'+
    '<h1>'+esc(record.title)+'</h1>'+
    '<label class="published-check"><input type="checkbox" id="project-published"'+(record.published?' checked':'')+'> 업로드 완료</label></header>';
}
function draw() {
  drawNavigation();
  if (showProjects||!view) {
    drawProjectList();
    return;
  }
  if (view.project.format==='carousel') {
    drawCarousel(view.project);
    if (initialSection) document.getElementById(initialSection)?.scrollIntoView({block:'start'});
    initialSection=null;
    return;
  }
  const open=[...document.querySelectorAll('#stage > details[open]')].map(detail=>detail.id);
  const sameProject=$('#episode')?.dataset.id===pid;
  const oldScroll=$('.scene-scroll')?.scrollLeft;
  const oldSource=$('#preview-source')?.value;
  const draft=dirty&&sameProject ? new FormData($('[data-form="brief"]')) : null;
  const record=view.project;
  const starting=storyFirst();
  const sceneSections='<div class="scene-column"><section class="sheet" id="scene-list"></section><section class="sheet" id="selection"></section></div>';
  $('#stage').innerHTML=episodeHead(record)+
    storyboard()+
    '<section id="project-status" class="project-status" aria-label="진행 상태" '+(starting?'hidden':'')+'></section>'+
    (starting ? storyStart()+'<details class="sheet" id="manual-scenes"><summary>직접 장면 쓰기 · 원본 올리기</summary><div class="detail-body">'+sceneSections+'</div></details>'
      : '<div class="review-layout"><section class="sheet video-sheet">'+player()+'</section>'+sceneSections+'</div>')+
    '<section class="sheet" id="delivery" '+(starting?'hidden':'')+'></section>'+
    (workspace!=='other'?'<section class="sheet" id="post-caption" aria-labelledby="post-caption-title"></section>':'')+
    '<details class="sheet" id="remote"><summary>원격 작업 <span id="remote-label"></span></summary><div class="detail-body" id="remote-status"></div></details>';
  drawSceneList();
  drawSelection();
  drawDelivery();
  drawCaption();
  drawStatus();
  if (sameProject) {
    if (draft&&starting) for (const [name,value] of draft) $('[data-form="brief"]').elements[name].value=value;
    for (const id of open) if (document.getElementById(id)?.matches('details')) document.getElementById(id).open=true;
    if (oldScroll&&$('.scene-scroll')) $('.scene-scroll').scrollLeft=oldScroll;
    const playerSource=$('#preview-source');
    if (oldSource&&playerSource&&[...playerSource.options].some(option=>option.value===oldSource)) {
      playerSource.value=oldSource;
      $('.main-video').src=oldSource;
    }
  }
  if (initialSection) {
    const section=document.getElementById(initialSection);
    if (section?.matches('details')) section.open=true;
    if (section) requestAnimationFrame(()=>section.scrollIntoView({block:'start'}));
    initialSection=null;
  }
}

const newStoryDraft=()=>Boolean($('[data-form="new-project"] textarea')?.value.trim());
function leaveStory(hasDraft=dirty||captionDrafts.size>0||Boolean(carouselDraft)) {
  const message=carouselDraft?'아직 저장하지 않은 슬라이드가 있어요.':
    captionDrafts.size?'아직 저장하지 않은 게시 글이 있어요.':'아직 저장하지 않은 이야기가 있어요.';
  return !hasDraft||window.confirm(message+' 저장하지 않고 이동할까요?');
}
async function showTrash() {
  const currentWorkspace=workspace;
  try {
    const archived=(await api('trash')).filter(record=>record.workspace===currentWorkspace);
    if (!showProjects||workspace!==currentWorkspace) return;
    showModal('휴지통',archived.length?'<ul class="export-list">'+archived.map(record=>
      '<li><span>'+esc(record.title)+'</span><button class="btn" data-restore="'+esc(record.id)+'" data-rev="'+esc(record.rev)+'">복원</button></li>').join('')+'</ul>':
      '<p>이 작업실의 휴지통은 비어 있어요.</p>');
  } catch(error) { notice(error.message,'error'); }
}
async function copyStory() {
  if (dirty) {
    notice('지금 쓴 이야기를 먼저 저장해 주세요.');
    $('[data-form="brief"] textarea')?.focus();
    return;
  }
  const message='작업실 프로젝트 '+view.project.id+'의 저장된 이야기를 읽고, 나와 대화하면서 콘티를 만들어 줘. 정한 콘티는 같은 프로젝트에 저장해 줘.';
  try {
    await navigator.clipboard.writeText(message);
    notice('대화용 문장을 복사했어요. Claude나 Codex 대화창에 붙여 넣어 주세요.');
  } catch {
    showModal('대화용 문장','<p class="hint">아래 문장을 복사해 Claude나 Codex 대화창에 붙여 넣어 주세요.</p>'+
      '<textarea rows="4" readonly autofocus aria-label="대화용 문장">'+esc(message)+'</textarea>');
    $('#modal textarea').select();
  }
}
async function openProject(id) {
  const next=await api('projects/'+encodeURIComponent(id));
  showProjects=false;
  sceneId='';
  selectedVersion='';
  dirty=false;
  carouselDraft=null;
  captionDrafts.clear();
  return next;
}
async function switchWorkspace(next) {
  records=await api('projects');
  workspace=next;
  view=null;
  pid='';
  showProjects=true;
  sceneId='';
  selectedVersion='';
  dirty=false;
  carouselDraft=null;
  captionDrafts.clear();
  updateLocation();
}
async function mutate(fn,message='저장했어요.',{closeModal=false}={}) {
  if (working) {
    notice('진행 중인 작업이 끝난 뒤 다시 시도해 주세요.');
    return;
  }
  working=true;
  const modal=$('#modal');
  const submit=modal.querySelector('[type="submit"]');
  const carouselEditor=$('[data-form="carousel-slide"]');
  if (submit) submit.disabled=true;
  if (carouselEditor) carouselEditor.inert=true;
  try {
    const result=await fn();
    if (result?.project) {
      setProject(result.project);
      view=result;
    }
    records=await api('projects');
    if (closeModal&&modal.open) modal.close();
    draw();
    notice(message);
  } catch(error) {
    if (modal.open) modal.querySelector('.modal-error').textContent=error.message;
    else notice(error.message,'error');
  } finally {
    if (submit) submit.disabled=false;
    if (carouselEditor) carouselEditor.inert=false;
    working=false;
  }
}
function showModal(title,content) {
  $('#modal-body').innerHTML='<header class="sheet-heading"><h2 id="modal-title">'+esc(title)+'</h2><button class="btn" data-act="close">닫기</button></header>'+
    '<p class="modal-error" role="alert"></p>'+content;
  $('#modal').showModal();
}
function compare() {
  const scene=current();
  const a=chosen(scene);
  const b=scene.versions.find(version=>version.file===selectedVersion&&version.file!==a?.file)||
    scene.versions.slice().reverse().find(version=>version.file!==a?.file)||
    (scene.reference?{...scene.reference,kind:'video',label:'기존 움직이는 영상'}:null);
  const pick=scene.versions.some(version=>version.file===b?.file);
  showModal(scene.title+' · 버전 비교',
    '<div class="compare-grid"><figure>'+preview(a)+'<figcaption>현재 선택 · '+esc(a?.label)+'</figcaption></figure>'+
    '<figure>'+preview(b)+'<figcaption>'+esc(b?.label)+(pick?' <button type="button" class="btn primary" data-pick="'+esc(b.file)+'">이 버전으로 선택</button>':'')+'</figcaption></figure></div>');
}
function editScene() {
  const scene=current();
  const position=view.project.scenes.indexOf(scene);
  const active=view.jobs.some(job=>job.scene===scene.id&&!['complete','failed'].includes(job.status));
  const images=scene.versions.filter(version=>version.kind==='image');
  showModal('장면 편집',
    '<form data-form="scene"><label>장면 이름<input name="title" maxlength="100" value="'+esc(scene.title)+'"></label>'+
    '<label>콘티 문구<textarea name="text" rows="3" maxlength="900">'+esc(scene.text)+'</textarea></label>'+
    '<label>길이(초)<input name="seconds" type="number" min=".5" max="30" step=".1" required value="'+scene.seconds+'"></label>'+
    '<label>확인 메모<textarea name="note" rows="2" maxlength="2000">'+esc(scene.note)+'</textarea></label>'+
    '<button class="btn primary" type="submit">장면 저장</button></form>'+
    '<div class="actions"><button type="button" class="btn" data-order="-1" '+(!position?'disabled':'')+'>앞으로 옮기기</button>'+
    '<button type="button" class="btn" data-order="1" '+(position===view.project.scenes.length-1?'disabled':'')+'>뒤로 옮기기</button></div>'+
    '<details><summary>프롬프트 · 원격 생성</summary><form data-form="generate">'+
    '<label>프롬프트<textarea name="prompt" rows="3" required maxlength="4000">'+esc(scene.prompt)+'</textarea></label>'+
    (images.length?'<label>영상 기준 이미지<select name="input">'+images.map((item,index)=>'<option value="'+esc(item.file)+'">'+
    (index+1)+'. '+esc(item.label)+'</option>').join('')+'</select></label>':'')+
    '<div class="actions"><button class="btn" value="image" '+(active?'disabled':'')+'>이미지 생성</button>'+
    '<button class="btn" value="video" '+(active||!images.length?'disabled':'')+'>영상 생성</button></div></form></details>');
}
function sceneChange(body,message='장면을 저장했어요.',closeModal=false) {
  const scene=current();
  return mutate(()=>api(route('/scene/'+scene.id),{...body,rev:view.project.rev}),message,{closeModal});
}
function startRender() {
  if (working||renderPending||view.rendering) return;
  renderPending=true;
  drawStatus();
  drawDelivery();
  notice('영상과 CapCut 자료를 만들고 있어요.');
  void mutate(async()=>{
    try { return await api(route('/export'),{burn:false}); }
    finally { renderPending=false; }
  },'영상을 만들었어요. 미리 보거나 CapCut 자료를 받아 보세요.').finally(()=>{
    drawStatus();
    if ($('#delivery')) drawDelivery();
  });
}
document.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if (!button) return;
  const data=button.dataset;
  if (data.act==='close') { if (leaveStory(newStoryDraft())) $('#modal').close(); return; }
  if (working) return;
  if (data.workspace) {
    if ((data.workspace!==workspace||!showProjects)&&leaveStory()) void mutate(()=>switchWorkspace(data.workspace),'');
    return;
  }
  if (data.project) {
    if (leaveStory()) void mutate(()=>openProject(data.project),'');
    return;
  }
  if (data.act==='projects') {
    if (!leaveStory()) return;
    dirty=false;
    carouselDraft=null;
    captionDrafts.clear();
    void mutate(async()=>{
      showProjects=true;
      updateLocation();
    },'');
    return;
  }
  if (data.act==='new-project') {
    showModal('새 프로젝트','<form data-form="new-project"><label>프로젝트 이름<input name="title" required maxlength="100" autofocus></label>'+
      '<label>작업실<select name="workspace">'+workspaceOptions()+'</select></label>'+
      '<label>형식<select name="format"><option value="video">영상</option><option value="carousel">인스타 캐러셀</option></select></label>'+
      '<label>이야기 (선택)<textarea name="brief" rows="3" maxlength="12000" placeholder="떠오르는 장면이나 한 줄 메모"></textarea></label><button type="submit" class="btn primary">프로젝트 만들기</button></form>');
    return;
  }
  if (data.act==='trash-list') { void showTrash(); return; }
  if (data.restore) {
    void mutate(async()=>{
      await api('projects/'+encodeURIComponent(data.restore)+'/restore',{rev:Number(data.rev)});
    },'프로젝트를 복원했어요.',{closeModal:true});
    return;
  }
  if (!view||showProjects) return;
  if (view.project.format==='carousel'&&data.act?.startsWith('carousel-')) {carouselAction(button);return;}
  if (data.scene) {
    sceneId=data.scene;
    selectedVersion='';
    for (const chip of document.querySelectorAll('.scene-chip')) chip.setAttribute('aria-pressed',String(chip.dataset.scene===sceneId));
    drawSelection();
    if (data.jump || matchMedia('(max-width: 850px)').matches) {
      $('#selection').scrollIntoView({block:'nearest'});
      $('#selection h2').focus({preventScroll:true});
    }
    return;
  }
  if (data.order) {
    void mutate(()=>api(route('/reorder'),{rev:view.project.rev,scene:current().id,delta:Number(data.order)}),'장면 순서를 바꿨어요.',{closeModal:true});
    return;
  }
  if (data.pick||data.act==='use-version') {
    void sceneChange({selected:data.pick||selectedVersion},'이 버전을 장면에 적용했어요.',Boolean(data.pick));
    return;
  }
  switch (data.act) {
    case 'approve-scene':
      void sceneChange({status:'approved'},'장면을 승인했어요.');
      break;
    case 'approve-all':
      showModal('전체 장면 승인','<p>각 장면에서 현재 선택한 이미지나 영상을 모두 승인합니다.</p>'+
        '<form data-form="approve-all"><button type="submit" class="btn primary">전체 승인</button></form>');
      break;
    case 'request':
      showModal('수정 요청','<form data-form="request"><label>어떤 부분을 바꿀까요?<textarea name="note" rows="3" maxlength="2000" autofocus>'+esc(current().note)+'</textarea></label>'+
        '<button type="submit" class="btn primary">수정 요청 저장</button></form>');
      break;
    case 'edit-scene': editScene(); break;
    case 'compare': compare(); break;
    case 'remote':
      $('#remote').open=true;
      $('#remote').scrollIntoView({block:'start'});
      break;
    case 'copy-story': void copyStory(); break;
    case 'copy-caption': void copyCaption(button.closest('form'),data.postField); break;
    case 'trash-project':
      showModal('프로젝트 삭제','<p><strong>'+esc(view.project.title)+'</strong> 프로젝트를 휴지통으로 옮길까요? 프로젝트 목록에서 복원할 수 있어요.</p>'+
        '<form data-form="trash-project"><button type="submit" class="btn danger">휴지통으로 옮기기</button></form>');
      break;
    case 'add-scene':
      void mutate(async()=>{
        const result=await api(route('/scene'),{rev:view.project.rev});
        sceneId=result.project.scenes.at(-1).id;
        selectedVersion='';
        return result;
      },'장면을 추가했어요.').then(()=>$('#selection')?.scrollIntoView({block:'nearest'}));
      break;
    case 'reconnect':
      void mutate(async()=>{await api('reconnect',{}); return api(route());},'원격 연결을 다시 확인했어요.');
      break;
    case 'render': startRender(); break;
    case 'delivery': $('#delivery').scrollIntoView({block:'start'}); break;
    case 'bilingual-start':
      void mutate(()=>api(route('/bilingual-start'),{rev:view.project.rev}),'한·영 영상 제작을 시작했어요.');
      break;
  }
  if (data.cleanupJob) void mutate(()=>api(route('/cleanup-retry'),{job:data.cleanupJob}),'원격 정리 상태를 다시 확인했어요.');
});
document.addEventListener('submit',event=>{
  const form=event.target;
  const key=form.dataset.form;
  if (!key) return;
  event.preventDefault();
  const body=Object.fromEntries(new FormData(form));
  if (key==='new-project') {
    if (!leaveStory()) return;
    void mutate(async()=>{
      const result=await api('projects',body);
      showProjects=false;
      sceneId='';
      selectedVersion='';
      dirty=false;
      carouselDraft=null;
      captionDrafts.clear();
      return result;
    },'프로젝트를 만들었어요.',{closeModal:true});
    return;
  }
  const rev=view.project.rev;
  if (key==='trash-project') {
    void mutate(async()=>{
      await api(route('/trash'),{rev});
      view=null;
      pid='';
      sceneId='';
      selectedVersion='';
      dirty=false;
      carouselDraft=null;
      captionDrafts.clear();
      showProjects=true;
      updateLocation();
    },'프로젝트를 휴지통에 옮겼어요.',{closeModal:true});
  }
  if (key==='caption') saveCaption(form);
  if (key==='carousel-slide') {
    rememberCarousel(form);
    void mutate(saveCarouselDraft,'슬라이드를 저장했어요.');
  }
  if (key==='carousel-delete') changeCarouselOrder('delete');
  if (key==='brief') {
    void mutate(async()=>{
      const result=await api(route(),{...body,rev});
      dirty=false;
      return result;
    },'이야기를 저장했어요.');
  }
  if (key==='scene') void sceneChange({...body,seconds:Number(body.seconds)},'장면을 저장했어요.',true);
  if (key==='request') void sceneChange({note:body.note,status:'revise'},'수정 요청을 저장했어요. 대화에서 이어갈 수 있어요.',true);
  if (key==='approve-all') {
    const message=view.production?'모든 장면을 승인했어요. 제작 상태는 프로젝트에서 볼 수 있어요.':'모든 장면을 승인했어요.';
    void mutate(()=>api(route('/approve-scenes'),{rev}),message,{closeModal:true});
  }
  if (key==='generate') {
    const scene=current().id;
    const kind=event.submitter?.value;
    if (!kind) return;
    void mutate(async()=>{
      await api(route('/scene/'+scene),{prompt:body.prompt,rev});
      return api(route('/jobs'),{...body,kind,scene});
    },'원격 생성에 접수했어요.',{closeModal:true});
  }
});
document.addEventListener('input',event=>{
  const slide=event.target.closest('[data-form="carousel-slide"]');
  if (slide&&event.target.type!=='file') rememberCarousel(slide);
  if (event.target.closest('[data-form="brief"]')) dirty=true;
  const post=event.target.closest('[data-form="caption"]');
  if (post) {
    const key=post.dataset.postKey;
    const base=captionDrafts.get(key)?.base??postFields(view.project,key);
    const input=post.elements.caption.value;
    const fields={caption:input===base.caption.replace(/\r\n?/g,'\n')?base.caption:input,title:post.elements.title?.value??''};
    if (samePost(fields,base)) captionDrafts.delete(key);
    else captionDrafts.set(key,{fields,base});
    post.querySelector('.caption-feedback').textContent='';
    updateCaptionCount(post);
  }
});
document.addEventListener('change',event=>{
  const field=event.target;
  const newProject=field.closest('[data-form="new-project"]');
  if (newProject&&field.name==='format'&&field.value==='carousel') newProject.elements.workspace.value='instagram';
  if (newProject&&field.name==='workspace'&&field.value!=='instagram') newProject.elements.format.value='video';
  if (field.id==='carousel-image-input') {
    const file=field.files?.[0];
    field.value='';
    uploadCarouselPhoto(file);
    return;
  }
  if (field.id==='project-published') {
    if (!view) return;
    const {rev}=view.project;
    const published=field.checked;
    field.disabled=true;
    void mutate(()=>api(route(),{published,rev}),published?'업로드 완료로 표시했어요.':'업로드 완료 표시를 해제했어요.')
      .finally(()=>{
        const checkbox=$('#project-published');
        if (checkbox&&view) {
          checkbox.disabled=false;
          checkbox.checked=view.project.published;
          checkbox.focus({preventScroll:true});
        }
      });
    return;
  }
  if (field.id==='project-select') {
    if (working||!leaveStory()) { field.value=pid; return; }
    void mutate(()=>openProject(field.value),'');
    return;
  }
  if (field.id==='preview-source') {
    $('.main-video').src=field.value;
    return;
  }
  if (field.id==='scene-version') {
    selectedVersion=field.value;
    drawSelection();
    $('#scene-version')?.focus({preventScroll:true});
    return;
  }
  const file=field.files?.[0];
  if (!file||!view) return;
  field.value='';
  if (working) {
    notice('진행 중인 작업이 끝난 뒤 파일을 다시 선택해 주세요.');
    return;
  }
  const kind={'scene-image-input':'image','scene-video-input':'video'}[field.id];
  if (!kind) return;
  const scene=current();
  const search=new URLSearchParams({kind,name:file.name,scene:scene?.id||''});
  const position=view.project.scenes.indexOf(scene)+1;
  notice('파일을 올리는 중이에요.');
  void mutate(async()=>{
    const result=await api(route('/upload?'+search),file,true);
    selectedVersion=result.uploaded;
    return result;
  },position+'번 장면에 새 버전을 올렸어요.');
});
$('#modal').addEventListener('cancel',event=>{
  if (!leaveStory(newStoryDraft())) event.preventDefault();
});
$('#modal').addEventListener('close',event=>{
  if (!event.currentTarget.open) $('#modal-body').replaceChildren();
});
window.addEventListener('beforeunload',event=>{
  if (dirty||captionDrafts.size||carouselDraft||newStoryDraft()) {
    event.preventDefault();
    event.returnValue='';
  }
});
async function init() {
  try {
    records=await api('projects');
    const target=records.find(record=>record.id===pid)||(!showProjects&&workspaceRecords().at(-1));
    if (target) {
      view=await api('projects/'+encodeURIComponent(target.id));
      setProject(view.project);
    } else {
      pid='';
      showProjects=true;
      updateLocation();
    }
    draw();
  } catch(error) { notice(error.message,'error'); }
}
void init();
let polling=false;
setInterval(async()=>{
  if (!view||showProjects||working||polling) return;
  polling=true;
  try {
    const before=view;
    const next=await api(route());
    if (view!==before||next.project.id!==pid||working||showProjects) return;
    const changed=JSON.stringify(next.project)!==JSON.stringify(view.project);
    const productionChanged=JSON.stringify(next.production)!==JSON.stringify(view.production);
    const modalOpen=$('#modal').open;
    const playing=[...document.querySelectorAll('#stage video, #stage audio')].some(item=>!item.paused);
    const interacting=$('#stage').contains(document.activeElement)&&document.activeElement.matches('input, textarea, select');
    if ((changed||productionChanged)&&(dirty||captionDrafts.size||carouselDraft||modalOpen||playing||interacting)) {
      view={...before,rendering:next.rendering,gpu:next.gpu,jobs:next.jobs};
      drawStatus(next.production);
      return;
    }
    view=next;
    if (changed||productionChanged) {
      records=records.map(record=>record.id===pid ? {...record,title:next.project.title,workspace:workspaceOf(next.project.workspace)} : record);
      setProject(next.project);
      draw();
    } else {
      drawStatus();
      if (next.rendering!==before.rendering||next.exportCurrent!==before.exportCurrent||JSON.stringify(next.exports)!==JSON.stringify(before.exports)) drawDelivery();
    }
  } catch {} finally { polling=false; }
},4000);
