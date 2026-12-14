const carouselBlocks={cover:'표지 제목',tag:'흰 라벨',key:'형광 강조',body:'본문',burst:'별 스티커'};
const carouselLimit=20;
let carouselDraft=null;

function carouselList(changes={}) {
  return view.project.scenes.map(({id})=>id===changes.id?changes:{id});
}

function carouselBlock(block={type:'body',text:''}) {
  return '<fieldset class="carousel-block" data-carousel-block><legend>문구 블록</legend>'+
    '<label class="carousel-block-type">종류<select name="block-type">'+Object.entries(carouselBlocks).map(([id,label])=>
      '<option value="'+id+'"'+(id===block.type?' selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
    '<label>문구<textarea name="block-text" rows="2" maxlength="900">'+esc(block.text)+'</textarea></label>'+
    '<div class="actions"><button type="button" class="text-button" data-act="carousel-block-up" aria-label="이 문구 블록을 위로">위로</button>'+
    '<button type="button" class="text-button" data-act="carousel-block-down" aria-label="이 문구 블록을 아래로">아래로</button>'+
    '<button type="button" class="text-button danger" data-act="carousel-block-delete">블록 삭제</button></div></fieldset>';
}
const ratioInput=(name,value,min=0,max=1)=>'<input name="'+name+'" type="number" min="'+min+'"'+
  (max===null?'':' max="'+max+'"')+' step="any" value="'+esc(value)+'" required>';
function blurBox(box=[.1,.1,.9,.9]) {
  return '<fieldset class="carousel-blur" data-carousel-blur><legend>흐림 영역</legend>'+
    ['왼쪽','위','오른쪽','아래'].map((label,index)=>'<label>'+label+ratioInput('blur-'+index,box[index])+'</label>').join('')+
    '<button type="button" class="text-button danger" data-act="carousel-blur-delete">영역 삭제</button></fieldset>';
}
function carouselValues(form) {
  const fields=form.elements;
  return {id:form.dataset.slide,title:fields.title.value,selected:fields.selected?.value||null,
    align:fields.align.value, crop:{x:Number(fields.x.value),y:Number(fields.y.value),zoom:Number(fields.zoom.value)},
    blocks:[...form.querySelectorAll('[data-carousel-block]')].map(row=>({
      type:row.querySelector('select').value,text:row.querySelector('textarea').value
    })),
    blur:[...form.querySelectorAll('[data-carousel-blur]')].map(row=>[...row.querySelectorAll('input')].map(input=>Number(input.value))),
    note:fields.note.value,prompt:fields.prompt.value
  };
}
function rememberCarousel(form) {
  carouselDraft={slide:carouselValues(form),rev:carouselDraft?.rev??view.project.rev};
}
function carouselPhotos() {
  return view.project.scenes.filter(slide=>slide.selected).length;
}
function drawCarouselDelivery() {
  const section=$('#delivery');
  if (!section) return;
  const latest=view.exports.at(-1);
  const ready=view.project.scenes.length>0&&carouselPhotos()===view.project.scenes.length;
  const busy=view.rendering||renderPending;
  section.innerHTML='<div class="sheet-heading"><h2>캐러셀 내보내기</h2></div>'+
    '<div class="actions"><button type="button" class="btn '+(view.exportCurrent?'':'primary')+'" data-act="carousel-export"'+(!ready||busy?' disabled':'')+'>'+
      (busy?'이미지 만드는 중…':latest?'현재 내용으로 다시 만들기':'이미지 묶음 만들기')+'</button>'+
    (latest?'<a class="btn '+(view.exportCurrent?'primary':'')+'" href="'+exp(latest.code,'carousel.zip')+'?download">'+
      (view.exportCurrent?'캐러셀 ZIP 받기':'이전 캐러셀 ZIP 받기')+'</a>':'')+'</div>'+
    (latest?'<p class="hint">'+latest.slides+'장 · 1080×1080 · 게시 글을 함께 담았어요.</p>':
      '<p class="hint">'+(ready?'슬라이드를 순서대로 JPG로 만들고 게시 글을 함께 담아요.':'모든 슬라이드에 사진을 선택하면 묶음을 만들 수 있어요.')+'</p>')+
    (view.exports.length>1?'<details><summary>이전 내보내기</summary><ul class="export-list">'+view.exports.slice(0,-1).reverse().map(entry=>
      '<li><span>'+esc(cleanupTime(entry.at))+' · '+entry.slides+'장</span><a class="btn" href="'+exp(entry.code,'carousel.zip')+'?download">ZIP 받기</a></li>').join('')+'</ul></details>':'');
}
function drawCarouselSelection() {
  const section=$('#selection');
  const saved=current();
  if (!saved) {
    section.innerHTML='<p class="hint">슬라이드를 추가해 사진과 문구를 넣으세요.</p>';
    return;
  }
  const draft=carouselDraft?.slide.id===saved.id?carouselDraft.slide:null;
  const slide={...saved,...draft};
  const index=view.project.scenes.indexOf(saved);
  const rendered=!draft&&view.exportCurrent&&view.exports.at(-1);
  const localPreview=!draft&&saved.previewKey;
  const previewSrc=localPreview?'/carousel-preview/'+encodeURIComponent(pid)+'/'+encodeURIComponent(saved.id)+'/'+encodeURIComponent(localPreview):
    rendered?exp(rendered.code,String(index+1).padStart(2,'0')+'.jpg'):'';
  section.innerHTML='<div class="carousel-preview"><div class="sheet-heading"><h2 tabindex="-1">'+(index+1)+'번 슬라이드</h2><span class="hint">'+
    (previewSrc?'렌더 미리보기':slide.selected?'원본 사진':'사진 없음')+'</span></div>'+
    '<div class="carousel-photo" id="carousel-drop">'+
    (previewSrc?'<img src="'+previewSrc+'" alt="'+(index+1)+'번 슬라이드 미리보기">':
      slide.selected?'<img src="'+media(slide.selected)+'" alt="선택한 원본 사진">':'<p>여기에 사진을 끌어 놓으세요.</p>')+
    '</div><div class="actions">'+filePicker('carousel-image-input','사진 올리기','image/jpeg,image/png,image/webp')+
    '<button type="button" class="btn" data-act="carousel-preview"'+(!slide.selected?' disabled':'')+'>미리보기 만들기</button></div></div>'+
    '<form data-form="carousel-slide" data-slide="'+esc(slide.id)+'">'+
    '<div class="carousel-fields"><label>슬라이드 이름<input name="title" maxlength="100" value="'+esc(slide.title)+'"></label>'+
    '<label>글 위치<select name="align"><option value="top"'+(slide.align==='top'?' selected':'')+'>위</option><option value="bottom"'+(slide.align==='bottom'?' selected':'')+'>아래</option></select></label></div>'+
    (saved.versions.length?'<label>사용할 사진<select name="selected">'+(slide.selected?'':'<option value="">사진을 선택하세요</option>')+
      saved.versions.filter(version=>version.kind==='image').map((version,i)=>'<option value="'+esc(version.file)+'"'+(version.file===slide.selected?' selected':'')+'>'+
        (i+1)+'. '+esc(version.label)+'</option>').join('')+'</select></label>':'')+
    '<div id="carousel-blocks">'+slide.blocks.map(carouselBlock).join('')+'</div>'+
    '<button type="button" class="btn" data-act="carousel-block-add">문구 블록 추가</button>'+
    '<details class="carousel-details"><summary>사진 크롭·흐림</summary><div class="carousel-fields">'+
      '<label>가로 중심'+ratioInput('x',slide.crop.x)+'</label><label>세로 중심'+ratioInput('y',slide.crop.y)+'</label>'+
      '<label>확대 배율'+ratioInput('zoom',slide.crop.zoom,1,null)+'</label></div>'+
      '<p class="hint">중심은 원본의 0–1 비율이에요. 0.5는 가운데예요.</p>'+
      '<div id="carousel-blur">'+slide.blur.map(blurBox).join('')+'</div>'+
      '<button type="button" class="btn" data-act="carousel-blur-add">흐림 영역 추가</button></details>'+
    '<details class="carousel-details"><summary>제작 메모</summary>'+
      '<label>사진 생성 설명<textarea name="prompt" rows="2" maxlength="4000">'+esc(slide.prompt)+'</textarea></label>'+
      '<label>확인 메모<textarea name="note" rows="2" maxlength="2000">'+esc(slide.note)+'</textarea></label></details>'+
    '<div class="actions"><button type="submit" class="btn primary">슬라이드 저장</button>'+
    '<button type="button" class="btn" data-act="carousel-move" data-delta="-1"'+(!index?' disabled':'')+'>앞으로</button>'+
    '<button type="button" class="btn" data-act="carousel-move" data-delta="1"'+(index===view.project.scenes.length-1?' disabled':'')+'>뒤로</button>'+
    '<button type="button" class="text-button danger" data-act="carousel-delete">슬라이드 삭제</button></div></form>';
}

function drawCarousel(record) {
  const saved=current();
  const oldScroll=$('.scene-scroll')?.scrollLeft;
  $('#stage').innerHTML=episodeHead(record)+'<section class="sheet" aria-labelledby="carousel-title"><div class="sheet-heading">'+
    '<div><h2 id="carousel-title">캐러셀 슬라이드</h2><span class="hint">'+carouselPhotos()+' / '+record.scenes.length+'장 사진 선택</span></div>'+
    '<button type="button" class="btn" data-act="carousel-add"'+(record.scenes.length>=carouselLimit?' disabled':'')+'>슬라이드 추가</button></div>'+
    '<div class="scene-scroll">'+record.scenes.map((slide,index)=>'<button type="button" class="scene-chip" data-act="carousel-select" data-slide="'+esc(slide.id)+
      '" aria-label="'+esc((index+1)+'번 '+slide.title)+'" aria-pressed="'+(slide.id===saved?.id)+'">'+
      '<span class="thumb carousel-thumb">'+thumb(slide)+'</span><span class="chip-number">'+(index+1)+'번</span></button>').join('')+'</div></section>'+
    '<section class="sheet carousel-selection" id="selection"></section><section class="sheet" id="delivery"></section>'+
    '<section class="sheet" id="post-caption" aria-labelledby="post-caption-title"></section>';
  if (oldScroll&&$('.scene-scroll')) $('.scene-scroll').scrollLeft=oldScroll;
  drawCarouselSelection();
  drawCarouselDelivery();
  drawCaption();
}

async function saveCarouselDraft() {
  if (!carouselDraft) return view;
  const {slide,rev}=carouselDraft;
  const result=await api(route('/carousel'),{rev,scenes:carouselList(slide)});
  carouselDraft=null;
  view=result;
  return result;
}
function changeCarouselOrder(action,delta) {
  if (carouselDraft&&action!=='delete') {
    notice('슬라이드 문구를 먼저 저장해 주세요.');
    return;
  }
  const slides=carouselList();
  const index=slides.findIndex(item=>item.id===current()?.id);
  if (action==='add') slides.push({});
  if (action==='delete') slides.splice(index,1);
  if (action==='move') [slides[index],slides[index+delta]]=[slides[index+delta],slides[index]];
  void mutate(async()=>{
    const result=await api(route('/carousel'),{rev:view.project.rev,scenes:slides});
    if (action==='add') sceneId=result.project.scenes.at(-1).id;
    if (action==='delete') {
      carouselDraft=null;
      sceneId=result.project.scenes[Math.min(index,slides.length-1)]?.id??'';
    }
    return result;
  },'슬라이드 목록을 저장했어요.',{closeModal:action==='delete'});
}
function carouselAction(button) {
  const {act,slide}=button.dataset;
  if (!act?.startsWith('carousel-')) return;
  const form=$('[data-form="carousel-slide"]');
  if (act==='carousel-select') {
    if (slide===current()?.id || carouselDraft&&!window.confirm('저장하지 않은 슬라이드 수정이 있어요. 이동할까요?')) return;
    carouselDraft=null;
    sceneId=slide;
    document.querySelectorAll('[data-act="carousel-select"]').forEach(chip=>chip.setAttribute('aria-pressed',String(chip.dataset.slide===slide)));
    drawCarouselSelection();
    $('#selection h2')?.focus({preventScroll:true});
  }
  if (act==='carousel-add'||act==='carousel-move') changeCarouselOrder(act==='carousel-add'?'add':'move',Number(button.dataset.delta));
  if (act==='carousel-delete') {
    showModal('슬라이드 삭제','<p><strong>'+esc(current().title)+'</strong> 슬라이드를 이 목록에서 삭제할까요?</p>'+
      (carouselDraft?'<p class="hint">저장하지 않은 슬라이드 수정도 함께 삭제돼요.</p>':'')+
      '<form data-form="carousel-delete"><button type="submit" class="btn danger">슬라이드 삭제</button></form>');
  }
  if (act==='carousel-export'||act==='carousel-preview') {
    const exporting=act==='carousel-export';
    if (exporting&&captionDrafts.size) {notice('게시 글을 저장한 뒤 묶음을 만들어 주세요.');return;}
    if (form&&!form.reportValidity()) return;
    if (renderPending||view.rendering) return;
    renderPending=true;
    button.disabled=true;
    drawCarouselDelivery();
    notice(exporting?'캐러셀 이미지를 만들고 있어요.':'슬라이드 미리보기를 만들고 있어요.');
    const suffix=exporting?'/render-carousel':'/carousel-preview/'+encodeURIComponent(current().id);
    void mutate(async()=>{
      try {
        const saved=await saveCarouselDraft();
        return await api(route(suffix),{rev:saved.project.rev});
      } finally {renderPending=false;}
    },exporting?'캐러셀 ZIP을 만들었어요.':'미리보기를 만들었어요.').finally(()=>{
      if (button.isConnected) button.disabled=false;
      drawCarouselDelivery();
    });
  }
  const block=button.closest('[data-carousel-block]');
  const blur=button.closest('[data-carousel-blur]');
  if (act==='carousel-block-add'&&form.querySelectorAll('[data-carousel-block]').length<12) {
    $('#carousel-blocks').insertAdjacentHTML('beforeend',carouselBlock());
    $('#carousel-blocks').lastElementChild.querySelector('textarea').focus();
  }
  if (act==='carousel-blur-add'&&form.querySelectorAll('[data-carousel-blur]').length<12) {
    $('#carousel-blur').insertAdjacentHTML('beforeend',blurBox());
    $('#carousel-blur').lastElementChild.querySelector('input').focus();
  }
  if (act==='carousel-block-delete') block.remove();
  if (act==='carousel-blur-delete') blur.remove();
  if (act==='carousel-block-up'&&block.previousElementSibling) block.previousElementSibling.before(block);
  if (act==='carousel-block-down'&&block.nextElementSibling) block.nextElementSibling.after(block);
  if (act.startsWith('carousel-block-')||act.startsWith('carousel-blur-')) rememberCarousel(form);
}

function uploadCarouselPhoto(file) {
  if (!file||!current()) return;
  if (working) {notice('진행 중인 작업이 끝나면 다시 올려 주세요.');return;}
  if (!/\.(jpe?g|png|webp)$/i.test(file.name)) {notice('JPG, PNG 또는 WebP 사진을 올려 주세요.','error');return;}
  const form=$('[data-form="carousel-slide"]');
  if (form&&!form.reportValidity()) return;
  const search=new URLSearchParams({kind:'image',name:file.name,scene:current().id});
  notice('사진을 올리는 중이에요.');
  void mutate(async()=>{
    await saveCarouselDraft();
    return api(route('/upload?'+search),file,true);
  },'새 사진을 올렸어요. 사용할 사진은 목록에서 선택할 수 있어요.');
}

for (const type of ['dragover','dragleave','drop']) document.addEventListener(type,event=>{
  const target=event.target.closest?.('#carousel-drop');
  if (!target) return;
  event.preventDefault();
  if (type==='dragover') target.classList.add('dragging');
  if (type==='dragleave'&&!target.contains(event.relatedTarget)||type==='drop') target.classList.remove('dragging');
  if (type==='drop') uploadCarouselPhoto(event.dataTransfer.files[0]);
});
