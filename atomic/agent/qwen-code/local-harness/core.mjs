// Local session state shared by hooks, the request adapter and the status line.
import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
export const home=path.dirname(fileURLToPath(import.meta.url));
export const store=path.resolve(process.env.Q4H_STORE||path.join(home,'state'));
export const session=/^[A-Za-z0-9_-]{8,80}$/.test(process.env.Q4H_SESSION||'')?process.env.Q4H_SESSION:'';
export const hashing=x=>createHash('sha256').update(String(x)).digest('hex');
export const stateFile=path.join(store,'sessions',session+'.json');
export const localTime=()=>Date.now();
// Local JSON files can be momentarily busy while concurrent tool hooks or the HUD read them.
// Retry only the state-store operation. Never repeat a model request or a tool call here.
function stateIO(fn){
 for(let i=0;;i++)try{return fn()}catch(e){
  if(i>=6||!['EBUSY','EPERM','EACCES'].includes(e.code))throw e;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,6*2**i);
 }
}
function readState(file,def) {
 try{
   const s=stateIO(()=>fs.lstatSync(file));
   if(!s.isFile()||s.isSymbolicLink()||s.size>200000)throw new Error('invalid state file');
   return JSON.parse(stateIO(()=>fs.readFileSync(file,'utf8')).replace(/^\ufeff/,''));
 }catch(e){if(e.code==='ENOENT')return def;throw e}
}
export function load(file=stateFile,def={}){
 try{return readState(file,def)}catch{return def}
}
function dir(f){fs.mkdirSync(f,{recursive:true});if(fs.lstatSync(f).isSymbolicLink())throw Error('linked state')}
function lock(f,fn){
 dir(path.dirname(f));const file=f+'.lck',end=Date.now()+2600;let h;
 for(;;)try{h=stateIO(()=>fs.openSync(file,'wx'));break}catch(e){
  if(e.code!=='EEXIST')throw e;
  try{if(Date.now()-fs.lstatSync(file).mtimeMs>30000)fs.unlinkSync(file)}catch{}
  if(Date.now()>=end)throw Error('state busy');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,14);
 }
 try{return fn()}finally{fs.closeSync(h);try{stateIO(()=>fs.unlinkSync(file))}catch{}}
}
export function update(fn,file=stateFile){
 if(!session)throw Error('inactive');
 return lock(file,()=>{
  const prior=readState(file,{});const next={...(typeof fn==='function'?fn(prior):{...prior,...fn}),updated:Date.now()};
  const tmp=file+'.'+randomUUID()+'.tmp';
  try{fs.writeFileSync(tmp,JSON.stringify(next),{flag:'wx',mode:0o600});stateIO(()=>fs.renameSync(tmp,file))}finally{try{fs.unlinkSync(tmp)}catch{}}
  return next;
 })
}
export function canon(cwd){return fs.realpathSync.native(path.resolve(cwd))}
export function project(cwd){
 const root=canon(cwd),key=hashing(process.platform==='win32'?root.toLowerCase():root);
 return {root,key,memory:path.join(store,'projects',key+'.json')};
}
export function allowed(cwd,raw){
 try{
  if(!raw||typeof raw!=='string')return null;
  const root=canon(cwd),abs=path.resolve(root,raw),rel=path.relative(root,abs);
  if(!rel||rel.startsWith('..')||path.isAbsolute(rel)||/[\0-\x1f:]/.test(rel)||rel.length>240)return null;
  if(/(^|[\\/])(?:\.git|\.env(?:\..*)?|\.ssh|\.aws|\.qwen|\.codex|node_modules|\.venv|vendor|dist|build|\.npmrc|[^\\/]*(?:credential|password|secret|private.key|api.key|\.pfx|\.pem|\.key|\.p12|token\.json)[^\\/]*)($|[\\/])/i.test(rel))return null;
  let cur=root;
  for(const part of rel.split(path.sep)){cur=path.join(cur,part);try{if(fs.lstatSync(cur).isSymbolicLink())return null}catch(e){if(e.code!=='ENOENT')return null;break}}
  return rel.split(path.sep).join('/');
 }catch{return null}
}
export function fileFacts(cwd,raw,includeText=false){
 const file=allowed(cwd,raw);if(!file)return null;const p=path.resolve(cwd,file);
 try{const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink>1)return null;
  if(s.size>1024*1024)return {file,hash:hashing(s.size+' '+s.mtimeMs),large:true};
  const b=fs.readFileSync(p); const hash=createHash('sha256').update(b).digest('hex');
  if(b.includes(0))return null;
  return {file,hash,...(includeText?{text:b.toString('utf8')}:{})};
 }catch(e){return e.code==='ENOENT'?{file,hash:'missing'}:null}
}
export function redact(x,max=260){
 return String(x??'').slice(0,24000).replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/ig,'[redacted]')
 .replace(/(?:(?:(?:api|auth|refresh|access|private)?[_ .-]?(?:key|token)|authorization|password|passwd|secret|bearer|cookie|비밀키|비밀번호|인증키)\s*["']?\s*(?:[:=]|is|는|은)?\s*)(?:(?:Bearer|Basic)\s+)?(?:["'][^"'\n]*["']|[^\s,;]+)/ig,'[redacted]')
 .replace(/(?:https?|ftp):\/\/[^\s<>"']+/ig,'[url]').replace(/\b[\w.+-]+@[\w.-]+\.\w+\b/g,'[email]')
 .replace(/\b\d{3}[- ]?\d{3,4}[- ]?\d{4}\b/g,'[number]').replace(/[A-Za-z0-9_+\/=-]{32,}/g,'[redacted]')
 .replace(/(?:[A-Z]:\\Users\\|\/(?:users|home)\/)[^\/\\\s]+/gi,'~')
 .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim().slice(0,max)
}
export function choose(text,mode='default',changed=false){
 const q=String(text||'').slice(0,16000);
 const prohibit=/(?:수정|편집|변경|고치|패치).{0,7}(?:하지\s*마|하지\s*말|말아|금지|없이|말고)|(?:고치지|수정하지|변경하지|건드리지)\s*(?:마|말)|(?:do not|don['’]t|never)\s+(?:edit|modify|change|execute|write)\b/i.test(q);
 const review=mode==='plan'||prohibit||/(?:검토만|리뷰만|읽기\s*전용|수정\s*(?:금지|하지\s*마)|read.only|review.only|do not (?:edit|modify)|no edits?\b)/i.test(q);
 const banTools=t=>/도구.{0,12}(?:쓰지|사용하지|실행하지|금지|말고|없이)|(?:do not|don['’]t|never)\s+(?:call|use)\s+(?:any\s+|the\s+)?tools?\b/i.test(t)||/(?:도구.{0,8}(?:금지|쓰지|사용하지|없이)|no tools?\b|do not (?:call|use) tools?)/i.test(t);
 // Explicitly scoped "one read, no other tools" still goes through normal CLI permission checks.
 const otherOnly=/다른\s*도구(?:는|를|의)?\s*(?:사용하지|쓰지|실행하지)\s*(?:말고|마세요|마\b|말아)/i;
 const singleRead=typeof text==='string'&&text.length<=2000&&otherOnly.test(q)&&
   /\bread_file\s*(?:한\s*번|1\s*회)(?:만)?(?:으로|로)\s*(?:찾아|읽어|확인해)(?=[.!,\s]|$)/i.test(q)&&
   !banTools(q.replace(otherOnly,''))&&!/(?:금지|거부|취소|금지된|말라|절대|예시|예제|인용|하지\s*마|하지\s*말|지\s*마|지\s*말|하지\s*않|사용\s*불가|read_file.{0,18}없이|do not|never|don't|["‘’“”'`])/i.test(q.replace(otherOnly,''));
 const noTools=banTools(q)&&!singleRead;
 const noTests=noTools||singleRead||/(?:테스트|검사|검증|실행).{0,20}(?:돌리지|생략|건너뛰|제외|마세요|하지\s*말|불필요|필요\s*없|금지|하지\s*마|없이|빼고)|(?:without|skip|omit|no)\s+(?:any\s+|the\s+)?test(?:s|ing)?\b|(?:do not|don['’]t|never)\s+(?:run|execute|do|perform|launch)\s+.{0,20}(?:test|checks?|command)/i.test(q)||/테스트.{0,12}(?:금지|하지\s*마|실행하지|없이|제외)|(?:실행|검사)\s*(?:금지|하지\s*마)|skip tests?|no tests?|do not (?:run|execute) (?:any )?(?:tests?|commands?)/i.test(q);
 const complex=/(?:여러\s*파일|리팩터|리팩토|의존성|복잡|원인\s*분석|최적화|병렬|메모리\s*누수|충돌|데드락|동시성|회귀|아키텍처|마이그레이션|설계|race.condition|multi.file|refactor|debug|architecture|migration|concurren|deadlock|regression|최단\s*경로|동적\s*계획|알고리즘)/i.test(q);
 const code=changed||/(?:코드|코딩|함수|버그|오류|컴파일|파이썬|프로그램|테스트|소스|패치|구현|스크립트|리팩|코드리뷰|디버깅|\b(?:test|tests|code|bug|debug|function|patch|fix|refactor|python|javascript|typescript|compile|lint|review|implement|repository)\b|\.(?:py|js|ts|java|mjs|cpp|rs|cs|go|json)\b)/i.test(q);
 const lookup=/(?:파일.{0,20}(?:목록|찾아|위치|이름|열어|읽어)|파일명|경로만|list files|locate|find (?:a )?file|show files)/i.test(q);
 const hard=complex||(code&&q.length>420)||/(?:고난도|깊게|정밀|자세히|최대한|high\b|5120|5,120)/i.test(q);
 const role=review?'review':code?'code':lookup?'plan':'chat';
 // Keep ordinary chat and explicit requests for deep reasoning unchanged.
 const budget=null;
 return {role,budget,code,hard,review,noTools,noTests,...(singleRead?{singleRead:true}:{})};
}
export const WAIT='기존 도구 작업이 끝나기를 기다립니다.';
export function safeMode(ev){
 const pm=String(ev.permission_mode||'').toLowerCase();
 if(pm==='plan'||process.env.Q4H_MODE==='plan')return 'plan';
 if(pm)return pm==='yolo'||pm==='bypasspermissions'?'yolo':'default';
 return process.env.Q4H_MODE==='yolo'?'yolo':'default'
}
export function nextSession(cwd,prompt,mode,opt={}){
 const p=project(cwd),pol=choose(prompt,mode);
 if(opt.review){pol.review=true;pol.role='review';pol.code=true;pol.budget=null}
 if(opt.test){pol.code=true;pol.role='verify';pol.budget=null}
 const current={version:1,project:p.key,turn:randomUUID(),mode,...pol,phase:'요청 확인',tests:'none',repairs:0,apiRetries:0,trimmed:0,charsSaved:0,toolCalls:0,
 busy:false,goal:(pol.code||pol.review)&&!/(?:credential|authorization|secret|password|token|api.?key|private.?key|쿠키|암호|비밀번호|인증키|개인정보|[A-Za-z0-9=_-]{32,})/i.test(prompt)?redact(prompt,185):'',files:[],read:[],history:[],patches:[],checkOnly:!!opt.test,finished:false,source:opt.source||'prompt'};
 return update(()=>current)
}
