const $ = selector => document.querySelector(selector);
const esc = value => String(value ?? '').replace(/[&<>"']/g, character => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[character]));
const tabs = {brief:'기획',board:'콘티·장면',edit:'영상·음성',export:'검수·내보내기'};
const workspaces = {instagram:'인스타',youtube:'유튜브',other:'기타작업실'};
const workspaceOf = value => Object.hasOwn(workspaces,value) ? value : 'instagram';
const reviews = {pending:'검수 대기',approved:'승인',revise:'수정 요청'};
const jobs = {preparing:'제출 대기',uploading:'이미지 전송 중',submitting:'접수 확인 중',queued:'원격 대기',running:'원격 생성 중',receiving:'이 Mac에 저장 중',cleanup:'원격 사본 정리 중',complete:'저장·정리 완료',failed:'실패'};
let view = null;
let records = [];
let sceneId = '';
let working = false;
const url = new URL(location.href);
let tab = Object.hasOwn(tabs,url.searchParams.get('tab')) ? url.searchParams.get('tab') : 'board';
let pid = url.searchParams.get('project') || '';
let workspace = workspaceOf(url.searchParams.get('workspace'));
const lastProjects = new Map();
let renderPending = false;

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
  target.className = text ? 'banner ' + kind : '';
  target.textContent = text;
};
function thumb(scene) {
  const pick=chosen(scene);
  const image=pick?.kind==='image' ? pick : scene.versions.find(version=>version.kind==='image');
  return image ? '<img src="'+media(image.file)+'" alt="">' :
    '<span class="empty-still">'+(scene.versions.length?'영상 후보':'이미지를 넣어 주세요')+'</span>';
}
function preview(version,attrs='') {
  if (!version) return '<div class="empty-still">미디어가 없습니다</div>';
  if (version.kind==='image') return '<img src="'+media(version.file)+'" alt="'+esc(version.label)+'">';
  const fragment = version.start !== undefined ? '#t='+version.start+','+version.end : '';
  return '<video controls playsinline preload="metadata" src="'+media(version.file)+fragment+'" '+attrs+'></video>';
}
function updateLocation() {
  url.searchParams.set('workspace',workspace);
  if (pid) url.searchParams.set('project',pid);
  else url.searchParams.delete('project');
  history.replaceState(null,'',url);
}
function setProject(project) {
  workspace=workspaceOf(project.workspace);
  pid=project.id;
  lastProjects.set(workspace,pid);
  updateLocation();
}
const workspaceRecords = () => records.filter(record=>workspaceOf(record.workspace)===workspace);
function workspaceOptions(selected) {
  return Object.entries(workspaces).map(([key,label])=>
    '<option value="'+key+'" '+(selected===key?'selected':'')+'>'+label+'</option>').join('');
}
async function openWorkspace(next) {
  records=await api('projects');
  const items=records.filter(record=>workspaceOf(record.workspace)===next);
  const choice=items.find(record=>record.id===lastProjects.get(next)) || items[0];
  const result=choice ? await api('projects/'+encodeURIComponent(choice.id)) : null;
  workspace=next;
  sceneId='';
  if (!result) {
    pid='';
    view=null;
    updateLocation();
  }
  return result;
}
function mast() {
  $('#connection').hidden=false;
  const gpu=view.gpu;
  const remain=view.jobs.filter(job=>job.status==='cleanup').reduce((total,job)=>total+Math.max(0,(job.outputs?.length || 0)+(job.inputRemote?1:0)-(job.cleanupVerified?.length || 0)),0);
  $('#connection').textContent='ComfyUI '+(gpu.connected?'연결됨':gpu.configured?'연결 끊김':'설정 안 됨');
  $('#connection').classList.toggle('off',!gpu.connected);
  $('#connection').title=gpu.gpu || '원격 작업 연결 상태';
  $('#save-status').textContent=remain ? ('원격 정리 대기 '+remain+'개') : '프로젝트 디스크 저장';
}
function projectSwitch() {
  document.querySelectorAll('[data-workspace]').forEach(button=>{
    if (button.dataset.workspace===workspace) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  $('#production-steps').hidden=!view;
  $('#project-switch').innerHTML=view
    ? '<div class="project-list"><select id="project-select" aria-label="'+workspaces[workspace]+' 프로젝트">'+
      workspaceRecords().map(record=>'<option value="'+esc(record.id)+'" '+(pid===record.id?'selected':'')+'>'+esc(record.title)+'</option>').join('')+
      '</select><button class="btn" data-act="new-project">새 프로젝트</button></div>'
    : '';
}
function videoPanel(title,source,caption,poster) {
  return '<section class="panel media-panel"><h2>'+title+'</h2><div class="media-player '+(source?'has-video':'')+'">'+
    (source?'<video controls playsinline preload="auto" src="'+source+'" '+(poster?'poster="'+poster+'" ':'')+'aria-label="'+title+'"></video>':
     '<p>'+caption+'</p>')+'</div>'+
    (source&&caption?'<p class="description player-caption">'+caption+'</p>':'')+'</section>';
}
function filePicker(id,label,extensions) {
  return '<label class="file-picker"><input type="file" id="'+id+'" accept="'+extensions+'"><span class="btn">'+label+'</span></label>';
}
function drawStage() {
  const record=view.project;
  $('#section-label').textContent=workspaces[workspace]+' · '+tabs[tab];
  $('.section-head h1').textContent=record.title;
  $('.section-head .meta').innerHTML='<span>'+record.scenes.length+'장면</span><span>'+Math.round(record.scenes.reduce((sum,scene)=>sum+scene.seconds,0)*10)/10+'초</span><span>9:16 세로</span>';
  document.querySelectorAll('#production-steps button').forEach(button=>{
    if (button.dataset.tab===tab) button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  });
  const stage=$('#stage');
  if (tab==='brief') {
    stage.innerHTML='<section class="panel media-panel brief-panel"><h2>기획 메모</h2>'+
      '<form data-form="brief"><label class="field">프로젝트 이름<input name="title" required maxlength="100" value="'+esc(record.title)+'"></label>'+
      '<label class="field">작업실<select name="workspace">'+workspaceOptions(workspace)+'</select></label>'+
      '<label class="field">이 영상이 전할 이야기<textarea name="brief" rows="6" maxlength="12000" placeholder="소재, 핵심 메시지, 콘티에서 살릴 장면을 적어 두세요.">'+esc(record.brief)+'</textarea></label>'+
      '<div class="media-actions"><button class="btn primary" type="submit">기획 저장</button><button class="btn" type="button" data-tab="board">콘티·장면 보기</button></div></form></section>';
    return;
  }
  if (tab==='board') {
    const active=current();
    let start=0;
    stage.innerHTML='<div class="stage-head"><h2>장면 순서</h2><div class="stage-tools"><small>승인 '+record.scenes.filter(scene=>scene.status==='approved').length+' / '+record.scenes.length+'</small> <button class="btn" data-act="add-scene">장면 추가</button></div></div><div class="grid">'+
      record.scenes.map((scene,index)=>{
        const previous=start;
        start+=scene.seconds;
        const range=[previous,start].map(value=>Math.round(value*10)/10).join('–');
        return '<button class="scene" data-scene="'+scene.id+'" aria-pressed="'+(active?.id===scene.id)+'" '+(active?.id===scene.id?'aria-current="true"':'')+'><span class="still">'+thumb(scene)+'<span class="num">'+String(index+1).padStart(2,'0')+'</span></span>'+
          '<span class="card-body"><span class="card-top"><b>'+esc(scene.title)+'</b><small>'+range+'초</small></span><span class="card-text">'+esc(scene.text || '콘티 문구를 입력해 주세요.')+'</span>'+
          '<span class="pill '+(scene.status==='approved'?'':'wait')+'">'+reviews[scene.status]+'</span></span></button>';
      }).join('')+'</div>';
    return;
  }
  const latest=view.exports.at(-1);
  const review=record.review;
  if (tab==='edit') {
    const videoSource=latest ? exp(latest.code,'timeline.mp4') : review ? media(review) : null;
    const missing=record.scenes.filter(scene=>!chosen(scene)).length;
    const renderEnabled=record.scenes.length>0 && missing===0 && !renderPending;
    stage.innerHTML='<div class="media-workspace">'+
      videoPanel(latest?'최근 렌더 미리보기':'영상 미리보기',videoSource,latest?'':review?'기존 검수 영상':'영상 렌더링을 하면 이곳에서 재생할 수 있어요.')+
      '<div class="media-controls"><section class="panel media-panel"><h2>음성</h2>'+
      '<p class="description">'+(record.voice?'등록된 음성은 다음 렌더에 들어갑니다.':'영상에 넣을 음성 파일을 선택하세요.')+'</p>'+
      (record.voice?'<audio controls preload="metadata" src="'+media(record.voice)+'" aria-label="등록된 음성"></audio>':'')+
      filePicker('voice-input',record.voice?'음성 바꾸기':'음성 파일 선택','.mp3,.m4a,.wav,.aac,.flac')+
      '</section><section class="panel media-panel"><h2>영상 렌더링</h2>'+
      '<p class="description">콘티 순서대로 선택한 장면을 이어 붙입니다.</p>'+
      '<label class="check-option"><input id="burn" type="checkbox"> 영상에 자막 합성</label>'+
      (!renderEnabled&&!renderPending?'<p class="description">'+(missing?'미디어가 없는 장면이 '+missing+'개 있습니다.':'먼저 장면을 추가해 주세요.')+'</p>':'')+
      '<div class="media-actions"><button class="btn primary" data-act="render" '+(renderEnabled?'':'disabled')+'>'+(renderPending?'렌더링 중…':'영상 렌더링')+'</button>'+
      (latest?'<button class="btn" data-tab="export">내보내기 열기</button>':'')+'</div></section></div></div>';
    return;
  }
  stage.innerHTML='<div class="media-workspace">'+
    videoPanel('편집본 미리보기',review?media(review):null,review?'프로젝트에 저장된 검수 영상':'CapCut에서 내보낸 영상을 가져오면 이곳에서 검수할 수 있어요.')+
    '<div class="media-controls"><section class="panel media-panel"><h2>CapCut 자료</h2>'+
    (latest?'<p class="description">ZIP에 영상, 장면 원본, SRT와 등록된 음성을 담았습니다.</p>'+
      '<ul class="export-list">'+view.exports.slice().reverse().map(entry=>
        '<li><div class="export-info"><strong>'+(entry.burn?'자막 합성':'편집용')+' · '+entry.seconds+'초</strong><small>'+esc(cleanupTime(entry.at))+'</small></div>'+
        '<a class="btn '+(entry===latest?'primary':'')+'" href="'+exp(entry.code,'capcut.zip')+'?download">ZIP 받기</a></li>').join('')+'</ul>':
      '<p class="description">영상·음성에서 렌더링하면 CapCut 자료를 받을 수 있어요.</p><button class="btn primary" data-tab="edit">영상·음성 열기</button>')+
    '</section><section class="panel media-panel"><h2>CapCut 편집본</h2><p class="description">완성한 MP4를 이 프로젝트에 저장하고 검수합니다.</p>'+
    '<div class="media-actions">'+filePicker('review-input',review?'편집본 바꾸기':'편집본 가져오기','.mp4,.mov,.webm')+
    (review?'<a class="btn" href="'+media(review,true)+'">검수 영상 받기</a>':'')+
    '</div></section></div></div>';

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
  return '<section class="panel" id="remote-panel"><div class="panel-heading"><h2>원격 작업</h2><span class="pill '+(gpu.connected?'':'wait')+'">'+(gpu.connected?'연결됨':gpu.configured?'연결 끊김':'설정 안 됨')+'</span></div>'+
    (gpu.configured === false ? '<p>원격 생성은 SSH 설정 후 사용할 수 있습니다.</p>' : gpu.connected ? '<p class="description">'+esc(gpu.free===null?'GPU 상태 미확인':'GPU 여유 '+(gpu.free/1024**3).toFixed(1)+'GB')+'</p>' :
      '<button class="btn wide" data-act="reconnect">기존 연결 복구</button>')+
    (relevant.length ? '<ul class="job-steps">'+relevant.map(job=>{
      const scene=view.project.scenes.find(scene=>scene.id===job.scene);
      return '<li><div>'+esc(scene?.title || '장면')+' · '+(job.kind==='image'?'이미지':'영상')+' <span class="job-id" title="'+esc(job.id)+'">'+job.id.slice(0,8)+'</span>'+
        (job.message?'<small class="remote-file">'+esc(job.message)+'</small>':'')+cleanupDetails(job)+'</div><span class="'+(['complete','running'].includes(job.status)?'':'pending')+'">'+(job.cleanupError?'삭제 미확인':jobs[job.status])+'</span></li>';
    }).join('')+'</ul>' : '<p>등록된 원격 작업이 없습니다.</p>')+'</section>';
}
function drawInspector() {
  const scene=current();
  let inspector='';
  if (scene && tab==='board') {
    const position=view.project.scenes.indexOf(scene);
    const version=chosen(scene);
    const comparisons=scene.versions.length+(scene.reference?1:0);
    const active=view.jobs.some(job=>job.scene===scene.id&&!['complete','failed'].includes(job.status));
    inspector='<section class="panel"><div class="panel-heading"><h2>'+ (position+1)+'. '+esc(scene.title)+'</h2><span class="pill '+(scene.status==='approved'?'':'wait')+'">'+reviews[scene.status]+'</span></div>'+
      '<div class="media-actions">'+filePicker('scene-image-input','이미지 올리기','.jpg,.jpeg,.png,.webp')+
      filePicker('scene-video-input','영상 올리기','.mp4,.mov,.webm')+
      (comparisons>1?'<button class="btn" data-act="compare">버전 비교</button>':'')+'</div>'+
      '<form data-form="scene"><label class="field">장면 이름<input id="scene-title" name="title" maxlength="100" value="'+esc(scene.title)+'"></label>'+
      '<label class="field">콘티 문구<textarea name="text" rows="2" maxlength="900">'+esc(scene.text)+'</textarea></label>'+
      '<div class="between"><label class="field">길이(초)<input name="seconds" type="number" min=".5" max="30" step=".1" value="'+scene.seconds+'"></label>'+
      '<div class="row"><button type="button" class="btn" data-order="-1" aria-label="앞으로" '+(!position?'disabled':'')+'>↑</button><button type="button" class="btn" data-order="1" aria-label="뒤로" '+(position===view.project.scenes.length-1?'disabled':'')+'>↓</button></div></div>'+
      '<label class="field">검수 메모<textarea name="note" rows="2" maxlength="2000">'+esc(scene.note)+'</textarea></label>'+
      (version?'<label class="field">선택 후보<select name="selected">'+scene.versions.map((candidate,i)=>'<option value="'+esc(candidate.file)+'" '+(candidate.file===version.file?'selected':'')+'>v'+(i+1)+' · '+esc(candidate.label)+'</option>').join('')+'</select></label>':'')+
      '<div class="row"><button class="btn">저장</button><button class="btn" value="approved" '+(!version?'disabled':'')+'>승인</button><button class="btn" value="revise">수정 요청</button></div></form></section>'+
      '<section class="panel"><details class="test-controls" '+(!version?'open':'')+'><summary>미디어 생성</summary>'+
      '<form data-form="generate"><label class="field">프롬프트<textarea name="prompt" rows="3" required maxlength="4000">'+esc(scene.prompt)+'</textarea></label>'+
      '<label class="field">영상 기준 이미지<select name="input">'+scene.versions.filter(item=>item.kind==='image').map((item,index)=>'<option value="'+esc(item.file)+'">'+(index+1)+'. '+esc(item.label)+'</option>').join('')+'</select></label>'+
      '<div class="row"><button class="btn" value="image" '+(active?'disabled':'')+'>이미지 생성</button><button class="btn" value="video" '+(active||!scene.versions.some(item=>item.kind==='image')?'disabled':'')+'>영상 생성</button></div></form>'+
      '</details></section>';
  }
  if (tab==='brief') {
    const command='node cli.mjs show '+view.project.id;
    inspector='<section class="panel media-panel terminal-panel"><h2>터미널에서 이어하기</h2>'+
      '<p class="description">Claude나 Codex에 이 명령을 전달하면 저장된 기획과 콘티를 읽을 수 있어요.</p>'+
      '<code id="terminal-command">'+esc(command)+'</code><button class="btn" data-act="copy-terminal">명령 복사</button></section>';
  }
  if (tab==='edit' || tab==='export') {
    const approved=view.project.scenes.filter(item=>item.status==='approved').length;
    const selected=view.project.scenes.filter(item=>chosen(item)).length;
    inspector='<section class="panel media-panel"><h2>프로젝트 상태</h2><dl class="stage-check">'+
      '<div><dt>미디어 준비</dt><dd>'+selected+' / '+view.project.scenes.length+'</dd></div>'+
      '<div><dt>장면 승인</dt><dd>'+approved+' / '+view.project.scenes.length+'</dd></div>'+
      '<div><dt>음성 파일</dt><dd>'+(view.project.voice?'등록됨':'없음')+'</dd></div></dl>'+
      '<button class="btn" data-tab="board">콘티·장면 열기</button></section>';
  }
  $('#inspector').innerHTML=inspector+'<div id="remote-status">'+remotePanel()+'</div>';
}
function draw() {
  projectSwitch();
  if (!view) {
    $('#section-label').textContent='작업실';
    $('.section-head h1').textContent=workspaces[workspace];
    $('.section-head .meta').replaceChildren();
    $('#save-status').textContent='로컬 프로젝트 저장';
    $('#connection').hidden=true;
    $('#inspector').replaceChildren();
    $('#stage').innerHTML='<section class="panel media-panel"><h2>아직 프로젝트가 없습니다</h2><button class="btn primary" data-act="new-project">새 프로젝트</button></section>';
    return;
  }
  mast();
  drawStage();
  drawInspector();
}
async function mutate(fn,text='저장했습니다.') {
  if (working) return;
  working=true;
  try {
    const result=await fn();
    if (result?.project) {
      setProject(result.project);
      view=result;
      records=await api('projects');
    }
    draw();
    notice(text);
  } catch(error) {
    notice(error.message,'error');
  } finally {
    working=false;
  }
}
function compare() {
  const scene=current();
  const a=chosen(scene);
  const b=scene.versions.slice().reverse().find(version=>version.file!==a?.file) ||
    (scene.reference ? {...scene.reference,kind:'video',label:'기존 움직이는 릴스'} : null);
  $('#compare-body').innerHTML='<div class="panel-heading"><h2 id="compare-title">'+esc(scene.title)+' · 버전 비교</h2><button class="btn" data-act="close">닫기</button></div>'+
    '<div class="compare-grid"><figure>'+preview(a)+'<figcaption>'+esc(a?.label)+'</figcaption></figure><figure>'+preview(b)+'<figcaption>'+esc(b?.label)+'</figcaption></figure></div>';
  $('#compare').showModal();
}
document.addEventListener('click',event=>{
  const button=event.target.closest('button');
  if(!button)return;
  const nextWorkspace=button.dataset.workspace;
  if (nextWorkspace) {
    if (workspace!==nextWorkspace) void mutate(()=>openWorkspace(nextWorkspace),'');
    return;
  }
  if(button.dataset.act==='new-project') {
    const title=prompt('새 영상 프로젝트 이름');
    if(title?.trim()) void mutate(async()=>{
      const result=await api('projects',{title,workspace});
      sceneId='';tab='brief';url.searchParams.set('tab',tab);return result;
    },'프로젝트를 만들었습니다.');
    return;
  }
  if(!view)return;
  const data=button.dataset;
  if (data.tab) {
    tab=data.tab;
    url.searchParams.set('tab',tab);
    history.replaceState(null,'',url);
    drawStage();
    drawInspector();
  } else if (data.scene) {
    sceneId=data.scene;
    drawStage();
    drawInspector();
    if (matchMedia('(max-width: 680px)').matches) $('#inspector').scrollIntoView({block:'start'});
  } else if (data.order) {
    void mutate(()=>api(route('/reorder'),{rev:view.project.rev,scene:current().id,delta:Number(data.order)}));
  }
  if (button.id==='connection') $('#remote-panel').scrollIntoView({block:'nearest'});
  if (data.act==='compare') compare();
  if (data.act==='close') $('#compare').close();
  if (data.act==='copy-terminal') {
    const command=$('#terminal-command');
    void navigator.clipboard.writeText(command.textContent).then(
      ()=>{ button.textContent='복사됨'; },
      ()=>{ notice('복사가 제한되었습니다. 명령을 선택해 복사해 주세요.','error'); }
    );
  }
  if (data.act==='add-scene') void mutate(async()=>{
    const result=await api(route('/scene'),{rev:view.project.rev});
    sceneId=result.project.scenes.at(-1).id;
    return result;
  },'장면을 추가했습니다.');
  if (data.act==='reconnect') void mutate(async()=>{
    await api('reconnect',{});
    return api(route());
  },'원격 연결 상태를 새로 확인했습니다.');
  if (data.cleanupJob) {
    button.disabled=true;
    void mutate(async()=>{
      const result = await api(route('/cleanup-retry'),{job:data.cleanupJob});
      return result;
    },'원격 정리 상태를 갱신했습니다.').finally(()=>{button.disabled=false;});
  }
  if (data.act==='render' && !renderPending) {
    const burn=$('#burn').checked;
    renderPending=true;
    drawStage();
    notice('영상과 CapCut 자료를 준비하고 있습니다.');
    void mutate(async()=>{
      try { return await api(route('/export'),{burn}); }
      finally { renderPending=false; }
    },'렌더링을 마쳤습니다. 검수·내보내기에서 받을 수 있어요.').finally(()=>{
      renderPending=false;
      if(tab==='edit')drawStage();
    });
  }
});
document.addEventListener('submit',event=>{
  const form=event.target;
  if(!form.dataset.form)return;
  event.preventDefault();
  const body=Object.fromEntries(new FormData(form));
  const key=form.dataset.form;
  const rev=view.project.rev;
  if (key==='brief') void mutate(()=>api(route(),{...body,rev}));
  if (key==='scene') {
    const status=event.submitter?.value || undefined;
    void mutate(()=>api(route('/scene/'+current().id),{...body,rev,seconds:Number(body.seconds),status}));
  }
  if (key==='generate') {
    const scene=current().id;
    const kind=event.submitter.value;
    void mutate(async()=>{
      await api(route('/scene/'+scene),{prompt:body.prompt,rev});
      return api(route('/jobs'),{...body,kind,scene});
    },'작업 ID를 저장했습니다. 원격 작업에서 진행 상태를 볼 수 있어요.');
  }
});
document.addEventListener('change',event=>{
  const field=event.target;
  if(field.id==='project-select') {
    if(working)return;
    const next=field.value;
    void mutate(async()=>{
      const record=await api('projects/'+encodeURIComponent(next));
      sceneId='';return record;
    },'');
    return;
  }
  const file=field.files?.[0];
  if(!file)return;
  if (working) {
    field.value='';
    notice('진행 중인 작업이 끝난 뒤 파일을 다시 선택해 주세요.');
    return;
  }
  let kind=field.id==='scene-video-input'?'video':'image';
  let role='';
  if(field.id==='voice-input'){kind='audio';role='voice';}
  if(field.id==='review-input'){kind='video';role='review';}
  const search=new URLSearchParams({kind,role,name:file.name,scene:current()?.id || ''});
  field.value='';
  const message=role ? '파일을 프로젝트에 저장했습니다.' : (kind==='image'?'이미지를':'영상을')+' 장면 후보로 올렸습니다.';
  notice('파일을 올리는 중입니다.');
  void mutate(()=>api(route('/upload?'+search),file,true),message);
});
$('#compare').addEventListener('close',()=>$('#compare-body').replaceChildren());
async function init() {
  try {
    records=await api('projects');
    const target=records.find(record=>record.id===pid) || workspaceRecords()[0];
    if (target) {
      view=await api('projects/'+encodeURIComponent(target.id));
      setProject(view.project);
    } else {
      pid='';
      updateLocation();
    }
    draw();
  } catch(error) { notice(error.message,'error'); }
}
void init();
setInterval(async()=>{
  if (!view || working) return;
  try {
    const next=await api(route());
    if (next.project.id!==pid||working)return;
    const briefForm=tab==='brief' ? $('[data-form="brief"]') : null;
    const briefDirty=briefForm && (
      briefForm.elements.title.value!==view.project.title ||
      briefForm.elements.brief.value!==view.project.brief ||
      briefForm.elements.workspace.value!==workspace
    );
    const editing=$('#inspector').contains(document.activeElement) ||
      (briefForm && (briefForm.contains(document.activeElement) || briefDirty));
    if (editing) {
      view={...view,gpu:next.gpu,jobs:next.jobs};
      mast();
      $('#remote-status').innerHTML=remotePanel();
      return;
    }
    const changed=JSON.stringify(next.project)!==JSON.stringify(view.project);
    view=next;
    if (changed) {
      records=records.map(record=>record.id===pid
        ? {id:pid,title:next.project.title,workspace:next.project.workspace,rev:next.project.rev}
        : record);
      setProject(next.project);
      projectSwitch();
    }
    mast();
    if (changed) {
      if(tab!=='edit')drawStage();
      drawInspector();
    } else $('#remote-status').innerHTML=remotePanel();
  } catch {}
},4000);
