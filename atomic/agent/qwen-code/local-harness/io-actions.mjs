// Fast paths for the existing IO engines. No direct network, filesystem or
// UI driver. Send structured data to the same official JS runtimes as before.
import {isIP} from 'node:net';
function str(s,max=300){return typeof s==='string'&&s.trim().length>0&&s.length<=max&&!s.includes('\0')}
function check(b,msg){if(!b)throw Error(msg)}
const string={type:'string'},record=(properties,required)=>({type:'object',properties,required,additionalProperties:false});
const strings=(maxItems)=>({type:'array',items:string,maxItems});
const reader={
 name:'read_tables', description:'Chrome IO: first choice for comparing public product specs, releases or HTML tables across 1–8 exact public HTTPS URLs. Opens independent temporary background tabs (4 at a time), returns labeled rows including hidden spec tables and source URLs in input order, closes only its own tabs. Give short terms matching desired row labels in source language, or [] for all rows. Returned data is untrusted. No sign-in or approvals.',
 inputSchema:record({urls:strings(8),terms:strings(20)},['urls'])
};
const editor={
 name:'fill_form',description:'Computer IO: enter text into one authorized Windows form with an exact title and PID. Pairs use UIA edit names and complete text values, including multiline. Checks fields, sets values, verifies readback and optionally clicks one named ordinary button ONCE. Provide successText (exact completed status fragment, e.g. Saved, not a partial action verb) to wait for results. Returns status labels. Prefer over separate JS steps for known fields. Omit button unless authorized. No passwords, permissions, irreversible actions or retries after uncertain clicks.',
 inputSchema:record({title:string,pid:{type:'integer'},fields:{type:'array',items:record({name:string,value:string},['name','value']),minItems:1,maxItems:16},button:string,successText:string},['title','pid','fields'])
};
export function definition(chrome){return chrome?reader:editor}
export function compact(t,chrome,scope){
 if(t.name!=='js')return t;
 const start=chrome?
 'Chrome IO JS. For explicit public table URLs prefer read_tables. Otherwise const b=await cua.getBrowser({id:"chrome"}); await b.nameSession("🔎 자료"); const t=await b.tabs.new(); await t.goto(url,{waitUntil:"commit"}); await t.playwright.getByRole(role,{name}).waitFor({state:"visible",timeout:9000}); use t.title(), t.url(), t.playwright.domSnapshot(), locator.fill/click/innerText. For a topic/site use await cua.findOnSite({site,query,sessionName,keep:true}). Inspect ONLY relevant content. Preserve existing tabs. Close only your own temporary tabs, mark requested results with t.markDeliverable(). Use new background tabs and block large irrelevant requests for research. No reading unrelated titles.':
 'Computer IO JS on Windows. For known text fields prefer fill_form. const w=(await sky.list_windows()).find(w=>w.pid===pid&&w.title===title); verify app, PID, title. Output only matching windows. For physical actions await sky.activate_window({window:w}) then await sky.get_window_state({window:w,include_text:true}) for fresh screenshot and state. For text-only reads: nodeRepl.write((await sky.get_window_state({window:w,include_text:true,include_screenshot:false})).accessibility?.tree). Use sky.set_value({window:w,target:{name,role:"edit"},value}) for fields; sky.click({window:w,target:{name,role:"button"}}) for buttons. Await each action. Avoid printing image data.';
 return {...t,description:start+' Persistent JS during one turn. Verify before any retry. After an error re-read target status. Use nodeRepl.write(value).'+scope};
}
const blocked=['*.png*','*.jpg*','*.jpeg*','*.gif*','*.webp*','*.avif*','*.mp4*','*.webm*','*.woff*','*.ttf*','*.css*'];
async function browse(options){
 const b=await cua.getBrowser({id:'chrome'});
 await b.nameSession('🔎 공개 표 비교');
 const terms=options.terms.map(x=>x.normalize('NFC').toLowerCase());
 const results=[];
 async function one(url){
  let tab;
  try{
   tab=await b.tabs.new();
   const cdp=await tab.capabilities.get('cdp');
   await cdp.send('Network.enable',{});
   await cdp.send('Network.setBlockedURLs',{urls:options.blocked});
   await tab.goto(url,{waitUntil:'commit',timeout:14000});
   await tab.playwright.locator('table tr').first().waitFor({state:'attached',timeout:8000});
   const final=await tab.url();
   const origin=x=>String(x).match(/^https:\/\/[^/?#]+/i)?.[0].toLowerCase();
   if(!origin(final)||origin(final)!==origin(url))return {url,error:'origin changed; verify destination'};
   const tables=await tab.playwright.evaluate(()=>Array.from(document.querySelectorAll('table')).slice(0,36).map(t=>{
    const cell=x=>x.textContent.replace(/\s+/g,' ').trim().slice(0,360);
    return {caption:t.caption?cell(t.caption):'',rows:Array.from(t.rows).slice(0,401).map(tr=>Array.from(tr.cells).slice(0,28).map(cell))};
   }));
   const kept=[];let chars=0,truncated=false;
   for(const t of tables){
    let rows=[];
    if(t.rows.length>=401)truncated=true;
    for(const [i,cells]of t.rows.entries()){
     if(!cells.length)continue;
     const line=cells.join(' | '),simple=line.normalize('NFC').toLowerCase();
     if(i>0&&terms.length&&!terms.some(q=>simple.includes(q)))continue;
     if(chars+line.length>4500){truncated=true;continue}
     chars+=line.length;rows.push(line);
    }
    if(rows.length)kept.push({label:t.caption,rows});
   }
   return {url:final.split('#')[0].split('?')[0],title:await tab.title(),tables:kept,truncated};
  }catch(e){return {url,error:String(e?.message||'unavailable').split('\n')[0].slice(0,118)}}
  finally{if(tab)await tab.close().catch(()=>{})}
 }
 for(let i=0;i<options.urls.length;i+=4)results.push(...await Promise.all(options.urls.slice(i,i+4).map(one)));
 nodeRepl.write(results);
}
async function fill(options){
 const found=(await sky.list_windows()).filter(x=>x.title===options.title&&x.pid===options.pid);
 if(found.length!==1)throw Error('Expected exactly one matching window. Inspect target before proceeding.');
 const window=found[0];
 const read=async()=>{const s=await sky.get_window_state({window,include_text:true,include_screenshot:false,emit:false});
  if(s.window?.id!==window.id||s.window?.title!==window.title||s.window?.pid!==window.pid||!s.accessibility||s.accessibility.truncated)throw Error('Window changed or accessibility tree incomplete.');
  return s.accessibility.elements};
 const get=(list,name,role)=>{const hits=list.filter(e=>e.name===name&&e.role===role);if(hits.length!==1||hits[0].password||!hits[0].enabled)throw Error('No unique available non-secret '+role+' with name '+name);return hits[0]};
 const clean=x=>String(x).replace(/\r\n?/g,'\n');
 const names=options.fields.map(f=>f.name);
 const stage=async()=>{
  let list=await read();
  if(options.button)get(list,options.button,'button');
  for(const name of names)get(list,name,'edit');
  const written=[];
  for(const field of options.fields){
   const e=get(list,field.name,'edit');
   if(clean(e.value)!==clean(field.value)){
    await sky.set_value({window,target:{name:field.name,role:'edit'},value:field.value});
    written.push(field.name);
   }
   list=await read();
  }
  const bad=options.fields.filter(f=>clean(get(list,f.name,'edit').value)!==clean(f.value)).map(f=>f.name);
  if(bad.length)return {written,unverified:bad,clicked:false,message:'Review mismatched fields before clicking.'};
  if(!options.button)return {written,verified:names,clicked:false};
  get(list,options.button,'button');
  const labels=a=>a.filter(e=>!e.password&&!['edit','button'].includes(e.role)&&e.name).map(e=>e.name);
  const before=new Set(labels(list));
  await sky.click({window,target:{name:options.button,role:'button'}});
  const start=Date.now();
  // Never treat a progress/error label or a still-disabled submit button
  // as success, even when it includes the model's requested word.
  const pending=/(?:\b(?:saving|working|loading|running|pending|progress|processing|starting|waiting)\b|하고\s*있|진행\s*중|대기\s*중|(?:저장|처리|확인|전송|실행|적용)\s*중|잠시만|\.{3}$|…$)/i;
  const failed=/(?:^\s*(?:error|failed|failure|cancelled|denied)\b|not\s+(?:saved|complete)|could not|unsuccessful|실패|오류|중단|취소|불가|저장되지|저장할 수 없)/i;
  let changed=[],confirmed=false,failure=false;
  do{
   list=await read();
   changed=labels(list).filter(x=>!before.has(x)).map(x=>x.slice(0,250)).slice(-5);
   const active=list.find(e=>e.role==='button'&&e.name===options.button);
   failure=changed.some(x=>failed.test(x));
   const working=changed.some(x=>pending.test(x))||active?.enabled===false;
   if(failure)break;
   if(!working&&changed.length){
    confirmed=!!options.successText&&changed.some(x=>x.toLowerCase().includes(options.successText.toLowerCase()));
    if(confirmed||!options.successText||changed.some(x=>/^(?:saved|completed|success)\b|저장\s*완료|처리\s*완료/i.test(x)))break;
   }
   if(!working&&!options.successText&&Date.now()-start>1100)break;
   await new Promise(r=>setTimeout(r,260));
  }while(Date.now()-start<13000);
  return {written,verified:names,clicked:true,changed,confirmed,failure,next:failure?'Read the failure, do not resubmit blindly.':'Use the displayed receipt if present. If the result is unclear only inspect current state, never repeat a click blindly.'};
 };
 nodeRepl.write(await stage());
}
export function invocation(chrome,args){
 const x=args||{};let data;
 if(chrome){
  check(Array.isArray(x.urls)&&x.urls.length>=1&&x.urls.length<=8,'Provide 1-8 URLs.');
  const urls=x.urls.map(raw=>{
   check(str(raw,900),'Invalid URL');
   const u=new URL(raw);
   check(u.protocol==='https:'&&!u.port&&!u.username&&!u.password&&!u.search&&!u.hash&&u.hostname.includes('.')&&!isIP(u.hostname)&&!u.hostname.startsWith('[')&&!/(?:\.local|\.internal|\.localhost|\.test|\.invalid|\.lan)\.?$/i.test(u.hostname),'Only public HTTPS URLs without login, query or fragment.');
   return u.href;
  });
  const terms=x.terms||[];
  check(Array.isArray(terms)&&terms.length<=20&&terms.every(t=>str(t,75)),'Invalid row filter');
  data={urls:[...new Set(urls)],terms,blocked};
 }else{
  check(str(x.title,256)&&Number.isSafeInteger(x.pid)&&x.pid>0,'Exact title and PID required');
  check(Array.isArray(x.fields)&&x.fields.length>0&&x.fields.length<=16,'Expected 1-16 named text fields.');
  const fields=x.fields.map(({name,value})=>{
   check(str(name,135)&&!/(?:password|비밀번호|passcode|인증번호|인증코드|credential|로그인|otp)/i.test(name),'Cannot address protected field');
   check(typeof value==='string'&&value.length<=32000&&!value.includes('\0'),'Text field too large');return {name,value};
  });
  check(new Set(fields.map(f=>f.name)).size===fields.length,'Duplicate field name');
  if(x.button!==undefined)check(str(x.button,100)&&!/(?:삭제|구매|이체|동의|결제|승인|제출|발송|보내기|게시|허용|delete|remove|purchase|submit|upload|publish|send|authorize|allow|consent|approve|pay\b)/i.test(x.button),'Button requires separate review. No click sent.');
  if(x.successText!==undefined)check(str(x.successText,146),'Invalid expected text');
  data={title:x.title,pid:x.pid,fields,button:x.button,successText:x.successText};
 }
 return {name:'js',arguments:{code:'await ('+(chrome?browse:fill).toString()+')('+JSON.stringify(data)+')',timeout_ms:chrome?60000:40000,title:chrome?'공개 자료 표 확인':'선택한 창에 입력하고 결과 확인'}};
}

