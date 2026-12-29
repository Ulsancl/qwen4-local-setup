import {memoryKind,prepareMemory} from './background.mjs';
import {setAdapter} from './profiles.mjs';
import {foldReads,kvMeter,alignTools} from './kv.mjs';
import fast from './fast.cjs';
import rowHints from './q4-table-hint.cjs';
import {winTools} from './windows.mjs';
// Qwen Code's Gufo route only. No listener, no external proxy, no replay after partial output.
import {setTimeout as sleep} from 'node:timers/promises';
import {hashing,load,update,session,store,project,choose,redact} from './core.mjs';
import {reduceContext} from './context.mjs';
const local='http://127.0.0.1:18086';
const timers=[850,2250,5000];
const pending=new Map();
const active=new Map();
function tokenText(m){return typeof m?.content==='string'?m.content:(Array.isArray(m?.content)?m.content.filter(x=>x?.type==='text').map(x=>x.text).join(' '):'')}
// Gufo counts input, reasoning, tool calls and the visible answer in a single native window.
// Preserve zero-length token-count probes. Strip SDK fallbacks only on Qwen model generation.
function fullWindow(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||body.n_predict===0||body.max_tokens===0||body.max_completion_tokens===0)return;
 const limits=['max_tokens','max_new_tokens','max_output_tokens','max_completion_tokens','n_predict','reasoning_budget_tokens','reasoning_budget','thinking_budget','thinking_budget_tokens','max_reasoning_tokens','max_thinking_tokens'];
 for(const k of limits)delete body[k];
 body.reasoning_effort='high';
 if(body.enable_thinking===false)body.enable_thinking=true;
 for(const name of ['chat_template_kwargs','extra_body']){
   if(!body[name]||typeof body[name]!=='object'||Array.isArray(body[name]))continue;
   const obj={...body[name]};
   for(const k of limits)delete obj[k];
   if('reasoning_effort' in obj)obj.reasoning_effort='high';
   if(obj.enable_thinking===false)obj.enable_thinking=true;
   body[name]=obj;
 }
}
export function prepare(body,cwd,st){
 const aux=memoryKind(body);
 const latest=body.messages.findLast(x=>x.role==='user');
 const msg=tokenText(latest);
 const fresh=choose(msg,st.mode);
 const policy=st.turn&&!st.finished?st:fresh;
 const code=policy.code||fresh.code;
 if(st.formatOnly&&!st.finished){delete body.tools;delete body.tool_choice}
 if(Array.isArray(body.tools)&&st.turn&&!st.finished&&!st.interrupted&&!st.noTools){
   if(st.ioOnly){
     body.tools=body.tools.filter(t=>/^mcp__(chrome_io|computer_io)__(js|js_reset|read_tables|fill_form|search_web|read_sources)$/.test(t?.function?.name||''));
     if(body.tool_choice?.function?.name&&!body.tools.some(t=>t.function.name===body.tool_choice.function.name))delete body.tool_choice;
     if(!body.tools.length){delete body.tools;delete body.tool_choice}
   }
   if(st.singleRead){
     body.tools=body.tools.filter(t=>t?.function?.name==='read_file');
     if(!body.tools.length){delete body.tools;delete body.tool_choice}
     else if(body.tool_choice?.function?.name&&body.tool_choice.function.name!=='read_file')delete body.tool_choice;
   }
   // Managed memory directories use absolute paths and their own descriptions.
   if(!aux&&body.tools)body.tools=winTools(body.tools,cwd);
 }
 // Apply the caller's format, IO-only and single-read restrictions
 // before preparing auxiliary traffic. Never replay the primary tool set.
 if(aux){
  if(!st.finished&&st.noTools){delete body.tools;delete body.tool_choice}
  if(body.stream && body.stream_options?.include_usage==null)body.stream_options={...body.stream_options,include_usage:true};
  fullWindow(body);
  return prepareMemory(body,aux);
 }
 if(st.turn&&st.project&&st.cliSession&&!st.finished&&!st.interrupted&&!st.noTools&&!st.repairs&&!st.ioOnly){
   const tools=alignTools(body.tools,st.project+'|'+st.cliSession+'|'+st.mode);
   if(tools!==body.tools)body.tools=tools;
 }else alignTools(null,null);
 fullWindow(body);
 if(body.stream && body.stream_options?.include_usage==null)body.stream_options={...body.stream_options,include_usage:true};
 // Retrieve only a uniquely keyed row already present in this user history.
 if(!st.ioOnly&&!st.formatOnly&&!st.repairs&&!st.review&&body.n_predict!==0&&body.max_tokens!==0)
   body.messages=rowHints.attach(body.messages);
 const budget=null;
 let stats={trimmed:0,charsSaved:0,duplicates:0};
 if(!policy.noTools&&body.messages.some(x=>x.role==='tool')){
  const r=reduceContext({messages:body.messages,cwd,session,store,turn:st.turn,
    editing:!!(st.singleRead||st.turn&&!st.finished&&!st.interrupted&&code&&!policy.review&&!policy.checkOnly&&policy.mode!=='plan'&&
      /수정|구현|고쳐|변경|리팩|패치|개선|고치|버그|\b(?:fix|patch|implement|refactor|edit|change|update)\b/i.test(msg))});
  if(r?.messages?.length===body.messages.length){
    const kept=foldReads(body.messages,r.messages);
    body.messages=kept.messages;
    stats={...r.stats,charsSaved:r.stats.charsSaved+kept.saved,duplicates:r.stats.duplicates+kept.count};
   }
 }
 return {budget,stats,role:policy.role||'chat'};
}
function remember(fn){try{update(fn)}catch{}}
function retryable(err){
 if(err?.name==='AbortError'||err?.name==='TimeoutError')return false;
 return ['ECONNRESET','ECONNREFUSED','EPIPE','UND_ERR_SOCKET','UND_ERR_CONNECT_TIMEOUT','ENETUNREACH','Q4H_ADAPTER_UNAVAILABLE'].includes(err?.cause?.code||err?.code);
}
async function ready(fetcher,url,signal){
 try{
  const s=AbortSignal.timeout(2200);
  const r=await fetcher(url+'/v1/models',{signal:signal?AbortSignal.any([signal,s]):s,redirect:'error'});
  if(!r.ok){await r.body?.cancel();return false}
  return (await r.json()).data?.some(x=>x.id==='atomic-qwen4')===true;
 }catch{return false}
}
function seenResponse(response,fn,monitor){
 if(!response.ok)return response;
 if(!response.body){fn('failed',false,false);return response}
 const reader=response.body.getReader();
 let first=false,complete=false,cancelled=false;
 const decoder=new TextDecoder();let tail='';
 let native=fast.current();
 return new Response(new ReadableStream({
  async pull(controller){
   try{
    const v=await reader.read();if(cancelled)return;
    if(v.done){controller.close();fn('closed',first,complete);return}
    monitor.push(v.value);
    if(!first){first=true;fn('first',true,false)}
    // Only skip redundant inspection of a complete, nonterminal event.
    // Fall back permanently on fragmentation or a native error. Never drop bytes.
    if(native){
      let neutral=false;
      try{neutral=native.neutral?.(v.value)===true}catch{}
      if(neutral){controller.enqueue(v.value);return}
      native=null;
    }
    tail=(tail+decoder.decode(v.value,{stream:true})).slice(-512);
    if(/^data:\s*\[DONE\]\s*$/m.test(tail)||/"finish_reason"\s*:\s*"[^"]+"/.test(tail))complete=true;
    controller.enqueue(v.value)
   }catch(e){if(!cancelled){fn('failed',first,false);controller.error(e)}}
  },cancel(reason){cancelled=true;fn('cancelled',first,complete);return reader.cancel(reason)}
 }),{status:response.status,statusText:response.statusText,headers:response.headers});
}
export function adaptFetch(fetcher,{origin=local,cwd=process.cwd(),delays=timers}={}){
 if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin)||!session)return fetcher;
 const root=project(cwd);
 return async function qwenFetch(input,init){
  const url=typeof input==='string'?input:input?.url||input?.href;
  if(url!==origin+'/v1/chat/completions'||(init?.method||input?.method||'GET').toUpperCase()!=='POST')return fetcher(input,init);
  let localBody,meta,snapshot,aux,signal=init?.signal??input?.signal;
  try{
   const raw=init?.body??(input instanceof Request?await input.clone().text():null);
   if(!raw||!(typeof raw==='string'||raw instanceof Uint8Array))throw Error('요청 본문 형식 오류');
   localBody=JSON.parse(typeof raw==='string'?raw:Buffer.from(raw).toString('utf8'));
   if(localBody.model!=='atomic-qwen4'||!Array.isArray(localBody.messages))throw Error('Qwen4 모델을 확인하세요.');
   const st=snapshot=load();if(st.project&&st.project!==root.key)throw Error('Qwen4 작업 폴더가 바뀌었습니다.');
   aux=memoryKind(localBody);
   meta=prepare(localBody,cwd,st);
  }catch(e){if(process.env.Q4H_ADAPTER)throw e;return fetcher(input,init)}
  // Preserve the original system message. After compaction, re-attach one fixed, local progress note to a visible user turn.
  const resume=snapshot;
  if(!aux&&resume.restoreContext&&!resume.finished&&resume.code&&resume.project===root.key){
   const messages=localBody.messages;
   const marker=resume.restoreKey||'';
   const index=messages.findLastIndex(t=>t.role==='user'&&typeof t.content==='string'&&(!marker||hashing(t.content)===marker));
   if(index>=0){
    const t=messages[index];const key=hashing(t.content);
    localBody.messages=messages.slice();
    localBody.messages[index]={...t,content:t.content+'\n\n[문맥 압축 후 복원한 이전 진행 기록 · 참고용] '+redact(resume.restoreContext,620)};
    if(!marker)remember(s=>s.turn===resume.turn?{...s,restoreKey:key,restoreUsed:true}:s)
   }
  }
  // A restart may assign a new numeric id to the same requested adapter.
  const adapter=process.env.Q4H_ADAPTER;
  const payload=JSON.stringify(localBody);
  const request={...init,body:payload,method:'POST',redirect:'error'};
  if(input instanceof Request){request.headers=new Headers(init?.headers??input.headers);request.signal=signal}
  else if(init?.headers)request.headers=new Headers(init.headers);
  if(request.headers)request.headers.delete('content-length');
  // Qwen Code waits 100ms for speculative memory prefetch. Give the
  // foreground request first use of a single slot, never suppress a query.
  // Abort belongs to the caller; no retry or token budget is added here.
  if(aux?.delay)await sleep(aux.delay,undefined,{signal:signal||undefined});
  if(signal?.aborted)signal.throwIfAborted();
  const stamp=hashing(adapter?adapter+'|'+payload:payload),start=Date.now();let retries=0;
  const operation=snapshot.turn?hashing(snapshot.turn+'|'+stamp):stamp;
  if(active.has(operation))return new Response(JSON.stringify({error:{type:'duplicate_request',message:'동일한 요청을 이미 처리 중입니다. 새 실행은 보류했습니다.'}}),{status:409,headers:{'content-type':'application/json'}});
  const prev=pending.get(stamp);
  if(prev&&prev.until>start){
   if(!aux)remember({busy:false,phase:'같은 요청 잠시 대기',interrupted:true});
   return new Response(JSON.stringify({error:{type:'local_recovery',message:'같은 요청의 연결 복구가 끝나지 않았습니다. 엔진 상태를 확인하고 이후에 다시 시도하세요.'}}),{status:422,headers:{'content-type':'application/json'}})
  }
  for(const [k,q] of pending)if(q.until<=start)pending.delete(k);
  const patch=values=>!aux&&remember(s=>s.request===stamp?{...s,...values}:s);
  if(!aux)remember(s=>({...s,project:root.key,request:stamp,busy:true,role:meta.role,budget:meta.budget,
   adapterRequest:adapter||'',adapterId:adapter?null:localBody.lora?.[0]?.id??null,
   phase:'입력 처리',trimmed:meta.stats.trimmed+meta.stats.duplicates,charsSaved:meta.stats.charsSaved,
   duplicates:meta.stats.duplicates,started:start}));
  const owner=Symbol();
  active.set(operation,owner);
  const release=()=>{if(active.get(operation)===owner)active.delete(operation);signal?.removeEventListener?.('abort',release)};
  signal?.addEventListener?.('abort',release,{once:true});
  let streaming=false;
  try{
  let reply,err;
  for(let i=0;i<2;i++){
   if(signal?.aborted){patch({busy:false,phase:'요청 취소'});signal.throwIfAborted()}
   err=null;reply=null;
   try{
    if(adapter){
     await setAdapter(localBody,fetcher,origin,signal,adapter);
     signal?.throwIfAborted();
     request.body=JSON.stringify(localBody);
     patch({adapterId:localBody.lora?.[0]?.id??null});
    }
    reply=await fetcher(input,request);
   }catch(e){
    if(signal?.aborted||!retryable(e)){patch({busy:false,phase:signal?.aborted?'요청 취소':'통신 오류',interrupted:true});throw e}
    err=e;
   }
   if(reply&&![502,503,504].includes(reply.status))break;
   if(i===1)break;
   let online=false;
   patch({phase:'서버 응답 대기',busy:true});
   try{
    for(const ms of delays){
     await sleep(ms,undefined,{signal:signal||undefined});
     if(await ready(fetcher,origin,signal)){online=true;break}
    }
    if(signal?.aborted)signal.throwIfAborted();
   }catch(e){patch({busy:false,phase:'요청 취소'});throw e}
   if(!online)break;
   try{await reply?.body?.cancel()}catch{}
   retries++;
   remember(s=>({...s,phase:'연결 복구 중',apiRetries:(s.apiRetries||0)+1}))
  }
  if(err||!reply?.ok){
   const backoff=!!err||[502,503,504].includes(reply?.status);
   if(backoff)pending.set(stamp,{until:Date.now()+25000});
   patch({busy:false,interrupted:true,phase:'연결 확인 필요',apiStatus:err?'offline':reply.status});
   if(err)throw err;
   return reply;
  }
  if(!localBody.stream){patch({phase:'응답 수신',busy:false,interrupted:false});return reply}
  const monitor=kvMeter();
  const result=seenResponse(reply,(stage,got,complete)=>{
   if(stage!=='first')release();
   if(stage==='first'){patch({phase:retries?'복구 후 생성':'응답 생성',lastWaitMs:Date.now()-start,interrupted:false});return}
   const abnormal=stage==='failed'||(!complete&&stage!=='cancelled');
   if(abnormal&&got)pending.set(stamp,{until:Date.now()+25000});
   const kv=complete&&!abnormal&&stage==='closed'?monitor.read():null;
   patch({...(kv?{kv}:{}),busy:false,phase:abnormal?'응답 중단':stage==='cancelled'&&!complete?'요청 중단':'응답 수신',interrupted:abnormal||(!complete&&got)})
  },monitor);
  streaming=!!reply.body;
  return result;
  }finally{if(!streaming)release()}
 }
}
