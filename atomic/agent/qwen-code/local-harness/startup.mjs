// Imported only by Start-QwenCode.ps1, scoped to this launcher and its Windows CLI child.
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {readdirSync} from 'node:fs';
const env=process.env,script=path.resolve(process.argv[1]||'').toLowerCase();
const install=path.join(process.env.LOCALAPPDATA,'AtomicChat-Qwen4','agent','qwen-code');
const target=path.join(install,'app').toLowerCase();
const active=!!env.Q4H_SESSION && /^[a-z0-9_-]{8,80}$/i.test(env.Q4H_SESSION);
if(active&&script===path.join(target,'cli-entry.js')){
 env.Q4H_PRIOR_NODE=env.NODE_OPTIONS||'';
 env.NODE_OPTIONS=[env.Q4H_PRIOR_NODE,'--import='+import.meta.url].filter(Boolean).join(' ');
}else if(active&&script===path.join(target,'cli.js')){
 if(env.QWEN_CODE_NO_RELAUNCH){
  if(env.Q4H_PRIOR_NODE)env.NODE_OPTIONS=env.Q4H_PRIOR_NODE;else delete env.NODE_OPTIONS;
  delete env.Q4H_PRIOR_NODE;
 }
 try{
  const {adaptFetch}=await import('./transport.mjs');
  const endpoint=env.QWEN_HOME!==path.join(install,'state')&&env.Q4H_FIXTURE==='offline'&&/^http:\/\/127\.0\.0\.1:\d+$/.test(env.Q4H_FIXTURE_ORIGIN||'')?env.Q4H_FIXTURE_ORIGIN:'http://127.0.0.1:18086';
  // Qwen Code 0.29.9 passes a bundled undici transport explicitly to the SDK.
  // Decorate its function only in this one CLI process, without modifying the vendor package.
  const chunks=path.join(install,'app','chunks');
  const names=readdirSync(chunks).filter(n=>/^undici-[\w-]+\.js$/.test(n));
  if(names.length!==1)throw Error('unexpected provider');
  const client=(await import(pathToFileURL(path.join(chunks,names[0])).href)).default;
  if(typeof client?.fetch!=='function')throw Error('transport unavailable');
  client.fetch=adaptFetch(client.fetch.bind(client),{origin:endpoint});
 }catch(e){
  if(env.Q4H_ADAPTER)throw Error('Qwen4 어댑터 전송 모듈을 불러올 수 없습니다.');
  process.stderr.write('Qwen Code 로컬 최적화 모듈을 읽지 못해 기존 연결을 사용합니다.\n')
 }
}
