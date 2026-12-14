import { readFileSync } from 'node:fs';
const [action,id,scene,param] = process.argv.slice(2);
const base='http://127.0.0.1:'+(process.env.STUDIO_PORT || '8765')+'/api/projects';
const resource=(pid,suffix='')=>base+'/'+encodeURIComponent(pid)+suffix;
async function call(url,body) {
  const response=await fetch(url,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json','X-Studio-Request':'1'},body:JSON.stringify(body)});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error);
  return data;
}
function input(value) {
  if (!value) throw new Error('JSON 파일의 절대 경로나 표준 입력(-)을 지정해 주세요.');
  return JSON.parse(readFileSync(value==='-'?0:value,'utf8'));
}
try {
  let result;
  if (action==='list') result=await call(base);
  else if (action==='show'&&id) result=await call(resource(id));
  else if (action==='new'&&id) result=await call(base,{title:id,workspace:scene,format:param});
  else if (action==='carousel'&&id&&scene) {
    const value=/^\s*[\[{]/u.test(scene)?JSON.parse(scene):input(scene);
    const {project}=await call(resource(id));
    const body=Array.isArray(value)?{scenes:value}:value;
    result=await call(resource(id,'/carousel'),{...body,rev:body.rev??project.rev});
  }
  else if (action==='render-carousel'&&id) {
    const {project}=await call(resource(id));
    result=await call(resource(id,'/render-carousel'),{rev:project.rev});
  }
  else if (action==='storyboard'&&id&&scene) result=await call(resource(id,'/storyboard'),input(scene));
  else if (action==='brief'&&id&&scene) result=await call(resource(id),input(scene));
  else if (action==='caption'&&id&&scene) {
    const caption=readFileSync(scene==='-'?0:scene,'utf8');
    const {project}=await call(resource(id));
    result=await call(resource(id),{caption,rev:project.rev});
  }
  else if ((action==='youtube-post'||action==='youtube-post-en')&&id&&scene) {
    const field=action==='youtube-post-en'?'youtubePostEn':'youtubePost';
    const value=input(scene);
    const {project}=await call(resource(id));
    result=await call(resource(id),{[field]:value,rev:project.rev});
  }
  else if (action==='add'&&id&&scene) result=await call(resource(id,'/scene'),input(scene));
  else if (action==='scene'&&id&&scene&&param) result=await call(resource(id,'/scene/'+encodeURIComponent(scene)),input(param));
  else if (action==='generate'&&id&&scene&&param) result=await call(resource(id,'/jobs'),{...input(param),scene});
  else if (action==='render'&&id) result=await call(resource(id,'/export'),{burn:scene==='--burn'});
  else throw new Error('사용법: cli.mjs list | show <프로젝트> | new <이름> [instagram|youtube|other] [carousel] | carousel <프로젝트> <JSON|파일|-> | render-carousel <프로젝트> | storyboard <프로젝트> <JSON> | brief <프로젝트> <JSON> | caption <프로젝트> <파일|-> | youtube-post <프로젝트> <JSON|-> | youtube-post-en <프로젝트> <JSON|-> | add <프로젝트> <JSON> | scene <프로젝트> <장면> <JSON> | generate <프로젝트> <장면> <JSON> | render <프로젝트> [--burn]');
  process.stdout.write(JSON.stringify(result,null,2)+'\n');
} catch(error) {
  console.error(error.message);
  process.exitCode=1;
}
