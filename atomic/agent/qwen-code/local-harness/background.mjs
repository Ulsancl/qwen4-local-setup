// Scoped to the built-in Qwen Code memory agents. No transcript, memo,
// filename, or derived key is saved here. Do not touch foreground tasks.
const extraction='You are now acting as the managed memory extraction subagent for an AI coding assistant.';
const selection="You are selecting memories that will be useful to an AI coding assistant as it processes a user's query.";
const task='Managed memory has TWO directories.';
const allowed=new Set(['read_file','grep_search','glob','edit','write_file']);
const str=m=>typeof m?.content==='string'?m.content:
  Array.isArray(m?.content)?m.content.filter(t=>t?.type==='text'&&typeof t.text==='string').map(t=>t.text).join('\n'):'';
const units=s=>s.length;
function cut(s,n){
  let i=Math.min(n,s.length);
  if(i>0&&i<s.length&&/[\uD800-\uDBFF]/.test(s[i-1]))i--;
  return s.slice(0,i);
}
function tail(s,n){
  let i=Math.max(0,s.length-n);
  if(/[\uDC00-\uDFFF]/.test(s[i]||''))i++;
  return s.slice(i);
}
function excerpt(s){
  if(typeof s!=='string'||s.length<1536)return s;
  // Tool evidence is untrusted. Do not promote it to instructions or a
  // memory rule. The user statements and qualifiers stay byte-identical.
  return cut(s,512)+'\n[이전 도구 출력 일부 생략 · 사용자 선호로 간주하지 말 것]\n'+tail(s,256);
}
function briefCall(call){
  const raw=call?.function?.arguments;
  if(typeof raw!=='string'||raw.length<1536)return call;
  let obj;
  try{obj=JSON.parse(raw)}catch{return call}
  if(!obj||typeof obj!=='object'||Array.isArray(obj))return call;
  let changed=false;
  for(const k of ['content','text','old_string','new_string','patch','diff','command','code']){
    if(!Object.hasOwn(obj,k))continue;
    const small=excerpt(obj[k]);
    if(small!==obj[k]){obj[k]=small;changed=true}
  }
  return changed?{...call,function:{...call.function,arguments:JSON.stringify(obj)}}:call;
}
function briefHistory(m){
  if(m?.role==='tool'){
    if(typeof m.content==='string')return {...m,content:excerpt(m.content)};
    if(Array.isArray(m.content))return {...m,content:m.content.map(p=>p?.type==='text'?{...p,text:excerpt(p.text)}:p)};
  }
  if(m?.role!=='assistant')return m;
  const copy={...m};
  if(Array.isArray(m.tool_calls))copy.tool_calls=m.tool_calls.map(briefCall);
  if(typeof m.content==='string'&&m.content.length>=4096)
    copy.content=m.content.replace(/\x60\x60\x60([^\n]{0,60})\n([\s\S]*?)\x60\x60\x60/g,(_,lang,code)=>'\x60\x60\x60'+lang+'\n'+excerpt(code)+'\n\x60\x60\x60');
  return copy;
}
export function memoryKind(body){
  const m=body?.messages;
  if(body?.model!=='atomic-qwen4'||!Array.isArray(m)||m.length<2||m[0]?.role!=='system'||
     body.n_predict===0||body.max_tokens===0||body.max_completion_tokens===0)return null;
  const sys=str(m[0]);
  if(!sys.startsWith(extraction)&&!sys.startsWith(selection))return null;
  const names=(Array.isArray(body.tools)?body.tools:[]).map(t=>t?.function?.name);
  if(sys.startsWith(selection)&&sys.includes('Return a list of filenames')&&m.length===2&&
     m[1]?.role==='user'&&str(m[1]).includes('Available memories:')&&
     names.length===1&&names[0]==='respond_in_schema'){
    const query=str(m[1]).split('Available memories:')[0];
    const immediate=/(기억|메모리|이전 대화|과거 대화|지난번|기존 선호|recall|remember|my preferences|last session)/i.test(query);
    return {kind:'recall',delay:immediate?0:260};
  }
  if(!sys.startsWith(extraction)||!sys.includes('Extract only durable facts stated by the user.')||
     names.length<2||!names.includes('read_file')||!names.every(n=>allowed.has(n)))return null;
  const index=m.findLastIndex((r,i)=>i>0&&r?.role==='user'&&str(r).includes(task)&&
      str(r).includes('## Existing memory files')&&str(r).includes('Scan the recent conversation history'));
  if(index<1||m.slice(index+1).some(z=>z.role==='user'||z.role==='system'))return null;
  return {kind:'extract',index,delay:0};
}
export function prepareMemory(body,aux){
  // Pay for a live tool chain, never publish its ephemeral prompts to disk.
  // Disk suppression is scoped to these calls, never to the user's session.
  body.cache_persist=false;
  if(aux.kind==='recall')body.cache_capture=false;
  let saved=0,count=0;
  if(aux.kind==='extract'&&aux.index>1){
    const out=body.messages.slice();
    for(let i=1;i<aux.index;i++){
      const row=out[i];
      if(row?.role!=='tool'&&row?.role!=='assistant')continue;
      const compact=briefHistory(row);
      if(compact===row)continue;
      const delta=units(JSON.stringify(row))-units(JSON.stringify(compact));
      if(delta>0){out[i]=compact;saved+=delta;count++}
    }
    if(count)body.messages=out;
  }
  return {budget:null,stats:{trimmed:count,charsSaved:saved,duplicates:0},role:aux.kind};
}
