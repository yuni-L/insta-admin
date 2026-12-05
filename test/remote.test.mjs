import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { connection } from '../remote.mjs';

const host = 'worker@comfy.example';
const old = {config:'/tmp/old/config',socket:'/tmp/old/control',host};
const output = [['output','ystudio_00000000-0000-0000-0000-000000000000_00001_.mp4']];

async function fixture(context) {
  const folder = await mkdtemp(path.join(tmpdir(),'insta-admin-ssh-'));
  context.after(()=>rm(folder,{recursive:true,force:true}));
  const config = path.join(folder,'ssh-local.json');
  await writeFile(config,JSON.stringify(old));
  return config;
}

test('cleanup follows a live Herdr bridge only for the configured host',async context=>{
  const config = await fixture(context);
  const calls = [];
  const processes = async()=>[
    `ssh -F /tmp/live/config -S /tmp/live/control -T ssh://${host} exec herdr remote-client-bridge`,
    `ssh -F /tmp/closed/config -S /tmp/closed/control -T ssh://${host} exec herdr remote-client-bridge`,
    'ssh -F /tmp/foreign/config -S /tmp/foreign/control -T ssh://worker@elsewhere.example exec herdr remote-client-bridge',
    `ssh -F /tmp/not-herdr/config -S /tmp/not-herdr/control -T ssh://${host} exec shell`,
    `zsh -c ssh -F /tmp/wrapper/config -S /tmp/wrapper/control -T ssh://${host} exec herdr remote-client-bridge`
  ].join('\n');
  const remote = connection(config,{processes,run:async (binary,args,options)=>{
    assert.equal(binary,'/usr/bin/ssh');
    calls.push(args);
    if (args.includes('check') && args.includes('/tmp/closed/control')) throw new Error('closed master');
    if (args.includes('check')) return '';
    assert.deepEqual(JSON.parse(options.input),output);
    return 'ok';
  }});
  await remote.clean(output);
  assert.deepEqual(calls.map(args=>args.slice(0,4)),[
    ['-F','/tmp/closed/config','-S','/tmp/closed/control'],
    ['-F','/tmp/live/config','-S','/tmp/live/control'],
    ['-F','/tmp/live/config','-S','/tmp/live/control']
  ]);
  assert.ok(calls[2].includes(host));
});

test('reconnect falls back to the configured paths when process lookup fails',async context=>{
  const config = await fixture(context);
  context.mock.method(globalThis,'fetch',async()=>{ throw new Error('no local tunnel'); });
  const calls = [];
  const remote = connection(config,{
    processes:async()=>{ throw new Error('process list unavailable'); },
    run:async (binary,args)=>{ calls.push({binary,args}); }
  });
  await remote.reconnect();
  assert.deepEqual(calls,[{binary:'/usr/bin/ssh',args:[
    '-F',old.config,'-S',old.socket,'-o','BatchMode=yes','-o','ProxyCommand=/usr/bin/false',
    '-o','ConnectTimeout=4','-O','forward','-L','18188:127.0.0.1:8188',host
  ]}]);
});
