// Per-user-turn loop guard. Keep only digests and small counters. No command execution.
import {hashing} from './core.mjs';
const WIDTH=16;
const reads=new Set(['grep_search','search_file_content','glob','list_directory','read_file','web_search','web_fetch','tool_search']);
const search=new Set(['grep_search','search_file_content','glob','list_directory']);
const shell=n=>n==='run_shell_command'||n==='shell';
const digest=v=>hashing(v).slice(0,24);
const metadata=new Set(['description','timeout','timeout_ms','display_name']);
function ordered(v){
 if(Array.isArray(v))return v.map(ordered);
 if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,ordered(v[k])]));
 return v;
}
function identity(i){
 if(!reads.has(i.name)&&!shell(i.name))return '';
 const args=Object.fromEntries(Object.entries(i.args||{}).filter(([k])=>!metadata.has(k)));
 if(shell(i.name)&&typeof args.command==='string')args.command=args.command.trim().replace(/\r\n/g,'\n');
 return digest(JSON.stringify([i.name,ordered(args)]));
}
function outcome(e,i,q){
 const raw=q.failed?(e.error??e.tool_response??''):(e.tool_response??'');
 let text=typeof raw==='string'?raw:JSON.stringify(raw);
 if(i.name==='read_file'&&i.file?.hash&&!q.failed)return digest(i.file.hash+'|'+q.signature);
 if(shell(i.name)||search.has(i.name)){
  text=text.replace(/\\r\\n|\\n|\r\n/g,'\n')
    .replace(/(?:process group (?:id|pgid)|process id|elapsed|duration|wall time)\s*[:=]\s*\d+(?:\.\d+)?\s*(?:ms|seconds?|s)?\b/gi,'')
    .replace(/[ \t]+$/gm,'').trim();
  if(search.has(i.name)&&text.length<262144)text=text.split('\n').sort().join('\n');
 }
 return digest(text);
}
function match(rows,n,times){
 const blocks=[];
 for(let j=0;j<times;j++){
  const end=rows.length-j*n;
  const group=rows.slice(end-n,end);
  // Never count a single parallel response as successive attempts.
  if(j&&group.at(-1).batch===blocks[j-1][0].batch)return null;
  blocks.push(group);
 }
 const keys=[...new Set(blocks[0].map(x=>x.key))];
 if(keys.length<2)return null;
 let stable=0;
 for(const key of keys){
  const sets=blocks.map(b=>b.filter(x=>x.key===key));
  if(!sets.every(s=>s.length===sets[0].length))return null;
  const bag=prop=>sets.map(s=>s.map(x=>x[prop]).sort().join('|'));
  if(new Set(bag('failed')).size>1)return null;
  // The first pass can discover new files. Later passes must agree on the
  // latest filesystem state, including edits made by other programs.
  if(times===3&&bag('stamp')[0]!==bag('stamp')[1])return null;
  if(new Set(bag('result')).size===1)stable++;
  else if(!sets[0][0].noisy)return null;
 }
 // Listings and process summaries can change order or contain volatile fields.
 // At least half of the distinct calls must be stable; noisy calls alone never trip the guard.
 return stable*2>=keys.length?keys:null;
}
function advice(kind){
 const next=kind==='failure'?'오류 원인 하나를 좁혀 전제 조건부터 확인하세요.':
  kind==='search'?'검색 결과에 이미 나온 파일·정의 중 필요한 범위만 직접 읽거나, 근거가 충분하면 요청한 다음 작업으로 넘어가세요.':
  '이미 확보한 출력에서 빠진 사실 하나만 정하고 다른 출처나 더 좁은 범위로 확인하세요.';
 return '진전 없이 같은 도구 묶음이 반복됐습니다. 같은 조회를 다시 보내지 마세요. '+next+
  ' 사용자 범위와 권한을 지키고, 대안이 없으면 확인한 사실과 막힌 이유를 보고하세요.';
}
export const stopped='다른 방법으로 전환하라는 안내 뒤에도 같은 호출이 반복돼 현재 요청을 중지했습니다. 작업 파일과 대화는 유지됩니다.';
const batch=s=>digest(String(s.request||'')+'|'+String(s.started||s.toolCalls));
const callId=e=>e.tool_use_id?digest(e.tool_use_id):'';
export function ignoredPost(s,e){
 return Boolean(callId(e)&&s.cycle?.denied?.includes(callId(e)));
}
export function recordCycle(s,e,i,q,changed,stamp){
 const old=s.cycle||{};
 if(s.observe||s.userStopped||s.interrupted||s.finished||s.screen||e.is_interrupt||changed)return {};
 const key=identity(i);
 if(!key)return {};
 if(old.hold?.includes(key))return {cycle:old}; // late result in the same parallel batch
 const row={key,batch:batch(s),result:outcome(e,i,q),failed:q.failed,stamp:stamp().slice(0,24),
  noisy:search.has(i.name)||shell(i.name)&&/\b(?:Get-(?:ChildItem|CimInstance|Process|Item)|dir|ls|rg|grep|Select-String|tasklist)\b/i.test(i.args.command||'')};
 const rows=[...(old.hold?[]:old.rows||[]),row].slice(-3*WIDTH);
 const cycle={rows,denied:old.denied||[],warn:old.hold?'':old.warn};
 for(const times of [3,2])for(let n=2;n<=WIDTH&&n*times<=rows.length;n++){
  const keys=match(rows,n,times);
  if(!keys)continue;
  const sig=digest(keys.sort().join(' '));
  if(times===2&&old.warn===sig)return {cycle};
  cycle.warn=sig;
  const kind=rows.slice(-n).some(x=>x.failed)?'failure':rows.slice(-n).some(x=>x.noisy)?'search':'read';
  if(times===3)Object.assign(cycle,{hold:keys,kind,attempts:0});
  return {cycle,hint:advice(kind)};
 }
 return {cycle};
}
// Count retries under the session lock, once per model reply, not per parallel sibling.
export function guardCycle(s,e,i,stamp){
 if(s.observe||s.screen||!s.cycle?.hold)return;
 const c=s.cycle,key=identity(i);
 if(!c.hold.includes(key))return;
 const last=c.rows.findLast(x=>x.key===key);
 if(!last||last.stamp!==stamp().slice(0,24))return {reset:true};
 const now=s.request||s.started?batch(s):String(Math.floor(Date.now()/4000)),attempts=(c.attempts||0)+(now===c.lastDenied?0:1);
 const denied=[...(c.denied||[]),callId(e)].filter(Boolean).slice(-48);
 return {cycle:{...c,denied,lastDenied:now,attempts},reason:advice(c.kind),stop:attempts>=3};
}
