import { readFileSync, existsSync, renameSync, openSync, fsyncSync, closeSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createWriteStream } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const target = 'http://127.0.0.1:18188';
const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const remoteName = new RegExp('^ystudio_' + uuid + '(?:_[0-9]{5}_?)?\\.(?:png|jpg|jpeg|webp|mp4|webm)$');
const active = new Set(['preparing','uploading','submitting','queued','running','receiving','cleanup']);
export const busyJob = job => active.has(job.status);

export function command(binary, args, { input, timeout = 20000, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(binary,args,{ cwd, stdio:['pipe','pipe','pipe'] });
    const timer = setTimeout(() => proc.kill('SIGKILL'), timeout);
    let output = '', error = '';
    proc.stdout.on('data', bytes => { if(output.length < 32000) output += bytes; });
    proc.stderr.on('data', bytes => { if(error.length < 32000) error += bytes; });
    proc.stdin.on('error', () => {});
    proc.on('error', err => { clearTimeout(timer); reject(err); });
    proc.on('close', code => {
      clearTimeout(timer);
      if(code === 0) resolve(output);
      else reject(new Error((error || '명령 실행 실패').trim().slice(-1000)));
    });
    proc.stdin.end(input);
  });
}
async function api(route, options = {}, timeout = 7000) {
  const response = await fetch(target + route, { ...options, signal: AbortSignal.timeout(timeout) });
  if (!response.ok) throw Object.assign(new Error((await response.text()).slice(0,700)), { status:response.status });
  return response;
}
async function json(route, options) {
  return (await api(route,options)).json();
}
export async function status() {
  try {
    const data = await json('/system_stats');
    const gpu = data.devices?.find(device => device.type === 'cuda');
    return { connected:true, gpu:gpu?.name || '', free:gpu?.vram_free ?? null };
  } catch {
    return { connected:false, gpu:'', free:null };
  }
}
async function ready(kind) {
  const gpu = await status();
  if (!gpu.connected) throw new Error('원격 ComfyUI 연결 대기');
  // vram_free counts models ComfyUI itself keeps cached; ComfyUI evicts them for a new job,
  // so gate on the remote queue being empty instead of free memory.
  const data = await json('/prompt');
  if (data.exec_info?.queue_remaining !== 0) throw new Error('원격 GPU에 다른 작업이 있어 순서를 기다리는 중');
}
const removeCode = `
import json,os,re,sys
items=json.load(sys.stdin)
home=os.path.realpath(os.path.expanduser('~'))
known=('ComfyUI-Shared','ComfyUI-Installs/ComfyUI/ComfyUI')
for group,name in items:
    if group not in ('input','output') or not re.fullmatch(r'ystudio_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:_[0-9]{5}_?)?\\.(?:png|jpg|jpeg|webp|mp4|webm)',name):
        raise ValueError('invalid studio file')
    checked=0
    for base in known:
        directory=os.path.join(home,base,group)
        if os.path.realpath(directory)!=directory:
            raise ValueError('unexpected ComfyUI directory alias')
        try: folder=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        except FileNotFoundError: continue
        try:
            try: os.unlink(name,dir_fd=folder)
            except FileNotFoundError: pass
            try: os.stat(name,dir_fd=folder,follow_symlinks=False)
            except FileNotFoundError: checked+=1
            else: raise ValueError('studio file still exists')
        finally: os.close(folder)
    if not checked:
        raise ValueError('no supported ComfyUI directory')
print('ok')
`;
const execute = promisify(execFile);

async function listProcesses() {
  const {stdout} = await execute('/bin/ps',['-xww','-o','command='],{
    timeout:2000,maxBuffer:2*1024*1024
  });
  return stdout;
}

function herdrConnections(processes, host) {
  const connections = [];
  for (const line of processes.split('\n').reverse()) {
    const args = line.trim().split(/\s+/);
    if (path.basename(args[0]) !== 'ssh') continue;
    const destination = args.findIndex((arg,index)=>index>0 && (arg===host || arg==='ssh://'+host));
    if (destination < 0 || !args.slice(destination+1).includes('remote-client-bridge')) continue;
    const options = args.slice(1,destination);
    const optionPath = flag => {
      const index = options.lastIndexOf(flag);
      return index < 0 ? '' : options[index+1] || '';
    };
    const config = optionPath('-F');
    const socket = optionPath('-S');
    if (path.isAbsolute(config) && path.isAbsolute(socket)) connections.push({config,socket});
  }
  return connections;
}

export function connection(configPath, { processes=listProcesses, run=command } = {}) {
  const config = () => JSON.parse(readFileSync(configPath,'utf8'));
  const sshArgs = ({config,socket}) => [
    '-F',config,'-S',socket,'-o','BatchMode=yes','-o','ProxyCommand=/usr/bin/false','-o','ConnectTimeout=4'
  ];
  async function activeSshArgs(current) {
    const listing = await processes().catch(()=> '');
    for (const discovered of herdrConnections(listing,current.host)) {
      const args = sshArgs(discovered);
      try {
        await run('/usr/bin/ssh',[...args,'-O','check',current.host],{timeout:2000});
        return args;
      } catch {
        // A bridge process can remain visible briefly after its master has closed.
      }
    }
    return sshArgs(current);
  }
  return {
    async reconnect() {
      if ((await status()).connected) return;
      const current = config();
      const args = await activeSshArgs(current);
      await run('/usr/bin/ssh',[...args,'-O','forward','-L','18188:127.0.0.1:8188',current.host]);
    },
    async clean(items) {
      if (!items.length) return;
      if (items.some(([,name])=>!remoteName.test(name))) throw new Error('정리 파일 이름 확인 필요');
      const current = config();
      const args = await activeSshArgs(current);
      const encoded = Buffer.from(removeCode).toString('base64');
      const output = await run('/usr/bin/ssh',[...args,'-T',current.host,
        "python3 -c 'import base64;exec(base64.b64decode(\"" + encoded + "\"))'"],
        { input:JSON.stringify(items) });
      if (output.trim() !== 'ok') throw new Error('원격 정리 확인이 필요합니다.');
    }
  };
}
function graphFor(job, folder) {
  const graph = JSON.parse(readFileSync(path.join(folder,job.kind + '.json'),'utf8'));
  if (job.kind === 'image') {
    graph['18:17'].inputs.value = job.prompt;
    graph['18:7'].inputs.seed = job.seed;
    graph['18:16'].inputs.switch = false;
    graph['19'].inputs.aspect_ratio = '9:16 (Portrait Widescreen)';
    graph['19'].inputs.megapixels = 0.45;
    graph['9'].inputs.filename_prefix = job.prefix;
  } else {
    graph['114'].inputs.image = job.inputRemote;
    graph['105:104'].inputs.prompt = job.prompt;
    graph['105:15'].inputs.noise_seed = job.seed;
    graph['105:111'].inputs.value = Math.min(4,Math.max(2.1,job.seconds));
    graph['105:126'].inputs.value = true;
    graph['115'].inputs.aspect_ratio = '9:16 (Portrait Widescreen)';
    graph['115'].inputs.megapixels = 0.4;
    delete graph['105:91'].inputs.audio;
    graph['92'].inputs.filename_prefix = job.prefix;
  }
  return graph;
}
export async function advance(job,{ save, workspace, workflows, link, python, verify }) {
  const persist = (patch) => {
    Object.assign(job,patch);
    save(job);
  };
  const clean = async () => {
    const files = [
      ...(job.outputs || []).map(output => ['output',output.filename]),
      ...(job.inputRemote ? [['input',job.inputRemote]] : [])
    ];
    const verified = Array.isArray(job.cleanupVerified) ? job.cleanupVerified : [];
    const pending = files.filter(([, name])=>!verified.includes(name));
    const attempts = (job.cleanupAttempts || 0) + 1;
    const checkedAt = new Date().toISOString();
    if (pending.length) persist({ cleanupAttempts:attempts, cleanupLastAttempt:checkedAt, cleanupNextAt:null });
    try {
      await link.clean(pending);
      for (const [type,filename] of pending) {
        const query = new URLSearchParams({filename,type,subfolder:''});
        const response = await fetch(target+'/view?'+query,{signal:AbortSignal.timeout(5000)});
        await response.body?.cancel();
        if (response.status !== 404) {
          throw new Error(response.ok ? '원격에서 파일이 아직 조회됩니다.' : '원격 파일 확인 실패 (HTTP ' + response.status + ')');
        }
        persist({ cleanupVerified:[...verified,filename] });
        verified.push(filename);
      }
      persist({
        status:job.failure ? 'failed' : 'complete', message:job.failure || '',
        cleanedAt:new Date().toISOString(), cleanupError:null, cleanupNextAt:null
      });
    } catch(error) {
      const reason = error.message === 'fetch failed' || error.name === 'TimeoutError'
        ? '원격 연결이 끊겨 삭제를 확인하지 못했습니다.' : error.message;
      const seconds = Math.min(300, 30 * 2 ** Math.min(attempts - 1, 4));
      persist({
        cleanupError:reason, cleanupNextAt:new Date(Date.now() + seconds * 1000).toISOString(),
        message:''
      });
    }
  };
  const download = async () => {
    const media = path.join(workspace,'media');
    for (const item of job.outputs) {
      const filename = path.join(media,item.local);
      const temp = path.join(media,'.' + item.local + '.part');
      if (!existsSync(filename)) {
        const query = new URLSearchParams({ filename:item.filename, subfolder:'', type:'output' });
        const response = await api('/view?' + query,{},120000);
        const expected = Number(response.headers.get('content-length'));
        await pipeline(response.body,createWriteStream(temp,{ mode:0o600 }));
        await command(python,[verify,temp,job.kind,String(expected)],{ timeout:120000 });
        const fd = openSync(temp,'r');
        try { fsyncSync(fd); } finally { closeSync(fd); }
        renameSync(temp,filename);
      }
    }
    persist({ status:'cleanup', message:'' });
    await clean();
  };
  function recordedOutputs(history) {
    const outputs = [];
    for (const values of Object.values(history.outputs || {})) {
      for (const list of Object.values(values)) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (item.type !== 'output') continue;
          const filename = item.filename || '';
          if (!filename.startsWith(job.prefix) || !remoteName.test(filename) || item.subfolder) {
            throw new Error('출력 경로가 예상과 다릅니다. 작업 ID에서 파일을 확인해 주세요.');
          }
          if (!outputs.some(output=>output.filename===filename)) outputs.push({filename,local:filename});
        }
      }
    }
    return outputs;
  }
  try {
    if (job.status === 'cleanup') return await clean();
    if (job.status === 'receiving') return await download();
    if (job.status === 'preparing' || job.status === 'uploading') {
      await ready(job.kind);
      if (job.kind === 'video') {
        const bytes = readFileSync(path.join(workspace,'media',job.input));
        persist({ status:'uploading', inputRemote:job.prefix + path.extname(job.input).toLowerCase() });
        const form = new FormData();
        form.set('image',new Blob([bytes]),job.inputRemote);
        form.set('type','input');
        form.set('overwrite','true');
        const response = await api('/upload/image',{method:'POST',body:form},30000);
        const uploaded = await response.json();
        if (uploaded.name !== job.inputRemote || uploaded.subfolder) throw new Error('업로드 파일 경로 확인 필요');
      }
      const graph = graphFor(job,workflows);
      persist({ status:'submitting', submittedAt:new Date().toISOString(), message:'' });
      try {
        const result = await json('/prompt',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({ prompt_id:job.id,client_id:job.id,prompt:graph })});
        if (result.prompt_id !== job.id) persist({ serverId:result.prompt_id });
        persist({ status:'queued',message:'' });
      } catch(error) {
        if (error.status === 400 || error.status === 422) {
          persist({ status:'cleanup',failure:'ComfyUI가 워크플로를 거절했습니다. ' + error.message });
          await clean();
        } else {
          throw error;
        }
      }
      return;
    }
    const id = job.serverId || job.id;
    const history = (await json('/history/' + encodeURIComponent(id)))[id];
    if (history?.status?.status_str === 'error') {
      const execution = history.status.messages?.find(([kind])=>kind==='execution_error');
      const outputs = recordedOutputs(history);
      persist({status:outputs.length?'receiving':'cleanup',outputs,failure:execution?.[1]?.exception_message || '원격 생성이 실패했습니다.'});
      return outputs.length ? await download() : await clean();
    }
    if (history?.status?.completed) {
      const outputs = recordedOutputs(history);
      if (!outputs.length) {
        persist({status:'cleanup',failure:'완료된 작업에 저장 가능한 출력이 없습니다.'});
        return await clean();
      }
      persist({status:'receiving',outputs,message:''});
      return await download();
    }
    const queue = await json('/queue');
    const contains = list => (list || []).some(entry=>entry[1]===id);
    if (contains(queue.queue_running)) persist({status:'running', message:''});
    else if (contains(queue.queue_pending)) persist({status:'queued',message:''});
    else persist({message:'같은 작업 ID로 원격 접수 여부를 확인하는 중입니다.'});
  } catch(error) {
    const fallback = error.message === 'fetch failed' || error.name === 'TimeoutError'
      ? '원격 연결이 끊겼습니다. 복구 뒤 같은 작업 ID로 이어갑니다.' : error.message;
    if (job.message !== fallback) persist({ message:fallback });
  }
}
