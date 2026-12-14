import { mkdirSync,readFileSync,writeFileSync,renameSync,readdirSync,existsSync,openSync,closeSync,fsyncSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export const uid = randomUUID;
export const now = () => new Date().toISOString();
export const idPattern = /^[a-z0-9-]{1,64}$/;
export const mediaPattern = /^[\p{L}\p{N}_.-]{1,180}$/u;
export const projectRoot = path.resolve(process.env.STUDIO_PROJECTS || fileURLToPath(new URL('./projects',import.meta.url)));
export const fail = (message,status=400) => Object.assign(new Error(message),{status});
const workspaces = new Set(['instagram','youtube','other']);
export const workspaceOf = value => workspaces.has(value) ? value : 'instagram';
export function validateWorkspace(value) {
  if (!workspaces.has(value)) throw fail('작업실을 확인해 주세요.');
  return value;
}
mkdirSync(projectRoot,{recursive:true,mode:0o700});
export function folder(id) {
  if (!idPattern.test(id)) throw fail('프로젝트 ID에 문제가 있습니다.');
  return path.join(projectRoot,id);
}
export function read(file) { return JSON.parse(readFileSync(file,'utf8')); }
export function atomic(file,value) {
  const temp = file + '.' + uid() + '.tmp';
  const fd = openSync(temp,'wx',0o600);
  try {
    writeFileSync(fd,JSON.stringify(value,null,2) + '\n','utf8');
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(temp,file);
  const dir = openSync(path.dirname(file),'r');
  try { fsyncSync(dir); } finally { closeSync(dir); }
}
export function list() {
  return readdirSync(projectRoot,{withFileTypes:true})
    .filter(entry=>entry.isDirectory() && idPattern.test(entry.name))
    .filter(entry=>existsSync(path.join(folder(entry.name),'project.json')))
    .map(entry=>read(path.join(folder(entry.name),'project.json')))
    .sort((a,b)=>a.created.localeCompare(b.created));
}
export function project(id) {
  const file = path.join(folder(id),'project.json');
  if (!existsSync(file)) throw fail('프로젝트를 찾을 수 없습니다.',404);
  return read(file);
}
function trashFolder(id) {
  return path.join(projectRoot,'.trash',path.basename(folder(id)));
}
export function trashProjects() {
  const directory=path.join(projectRoot,'.trash');
  if (!existsSync(directory)) return [];
  return readdirSync(directory,{withFileTypes:true})
    .filter(entry=>entry.isDirectory()&&idPattern.test(entry.name))
    .map(entry=>read(path.join(directory,entry.name,'project.json')));
}
export function archiveProject(id) {
  const target=trashFolder(id);
  if (existsSync(target)) throw fail('같은 프로젝트가 이미 휴지통에 있어요.',409);
  mkdirSync(path.dirname(target),{recursive:true,mode:0o700});
  renameSync(folder(id),target);
}
export function restoreProject(id,rev) {
  const source=trashFolder(id);
  const metadata=path.join(source,'project.json');
  if (!existsSync(metadata)) throw fail('휴지통에서 프로젝트를 찾을 수 없어요.',404);
  const record=read(metadata);
  if (record.rev!==rev||existsSync(folder(id))) throw fail('프로젝트 목록을 다시 확인해 주세요.',409);
  record.rev++;
  atomic(metadata,record);
  renameSync(source,folder(id));
  return record;
}
export function saveProject(value) {
  value.rev = (value.rev || 0) + 1;
  atomic(path.join(folder(value.id),'project.json'),value);
  return value;
}
export function jobList(id) {
  const directory = path.join(folder(id),'jobs');
  if (!existsSync(directory)) return [];
  return readdirSync(directory).filter(name=>/^[a-f0-9-]{36}\.json$/.test(name))
    .map(name=>read(path.join(directory,name))).sort((a,b)=>a.created.localeCompare(b.created));
}
export function addProject(id,title,scenes=[],workspace='instagram',brief='',format) {
  const directory = folder(id);
  if (existsSync(path.join(directory,'project.json'))) throw fail('이미 존재하는 프로젝트입니다.',409);
  for (const name of ['media','jobs','exports']) mkdirSync(path.join(directory,name),{recursive:true,mode:0o700});
  return saveProject({ id,title,workspace,brief,created:now(),scenes,voice:null,review:null,...(format?{format}:{}) });
}
export function newScene() {
  return { id:uid(),title:'새 장면',text:'',seconds:3,prompt:'',note:'',status:'pending',versions:[],selected:null };
}
export function sceneOf(record,id) {
  const scene = record.scenes.find(scene=>scene.id===id);
  if (!scene) throw fail('장면을 찾을 수 없습니다.',404);
  return scene;
}
export function asset(id,name) {
  if (!mediaPattern.test(name) || name.startsWith('.')) throw fail('파일 이름을 확인해 주세요.');
  return path.join(folder(id),'media',name);
}
