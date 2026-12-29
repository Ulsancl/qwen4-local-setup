// The terminal's choice is fixed by its launcher. Never write the server-wide defaults.
import path from 'node:path';
import fs from 'node:fs';
import {createHash} from 'node:crypto';

export const known = Object.freeze({
 'r16':['Unbound-code-agent-r16-s025.gguf','e1c880ded00d9d0b9676f1ca110798d05fbfdc05953989bff64ffffe1c6637bd'],
 'v2-r32':['Unbound-v13-code-agent-v2-r32.gguf','1db229c10c0eaf6aa362c323b7dad45b887f5bc5860ea19d5903630326d27d02'],
 'v3-main':['Unbound-v13-code-agent-v3-main-r64.gguf','cff2725c5f0b96c8b241b5d99e93e88161aac41e75817ca2cceee1c9fbcaceec'],
 'v3-focus':['Unbound-v13-code-agent-v3-focus-r64.gguf','f3d17cce9438d2d93437df6f9e1118f9979aa7c2a7f36f98c8286f9d4a01fa31']
});

export function resolveAdapter(rows, adapter, local=process.env.LOCALAPPDATA){
 const invalid=()=>{throw Error('Qwen4 어댑터 등록 정보 또는 파일 검증에 실패했습니다.')};
 if(!Array.isArray(rows)||rows.length>512)invalid();
 const ids=new Set(), paths=new Set();
 for(const row of rows){
  if(!Number.isSafeInteger(row?.id)||row.id<0||ids.has(row.id)||!Number.isFinite(row.scale)||
     typeof row.path!=='string'||!row.path||paths.has(row.path.toLowerCase()))invalid();
  ids.add(row.id);paths.add(row.path.toLowerCase());
 }
 if(adapter==='stock')return rows.length?[{id:rows[0].id,scale:0}]:[];
 if(!Object.hasOwn(known,adapter)||!local||!path.isAbsolute(local)||/^[\\/]{2}/.test(local))invalid();
 const [leaf,pin]=known[adapter],root=path.join(local,'q4adapter'),file=path.join(root,leaf);
 const match=rows.find(r=>r.path.toLowerCase()===file.toLowerCase());
 if(!match||file.includes(','))invalid();
 try{
  const d=fs.lstatSync(root),s=fs.lstatSync(file);
  if(!d.isDirectory()||d.isSymbolicLink()||!s.isFile()||s.isSymbolicLink()||s.size>4194304||
     createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==pin)invalid();
 }catch{invalid()}
 return [{id:match.id,scale:1}];
}

export async function setAdapter(body,fetcher,origin,signal,adapter=process.env.Q4H_ADAPTER){
 if(!adapter)return;
 if(adapter!=='stock'&&!Object.hasOwn(known,adapter))throw Error('Qwen4 어댑터 등록 정보를 확인하세요.');
 if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw Error('로컬 Qwen4 주소를 확인하세요.');
 const timeout=AbortSignal.timeout(3000);
 const r=await fetcher(origin+'/lora-adapters',{redirect:'error',signal:signal?AbortSignal.any([timeout,signal]):timeout});
 if(!r.ok){
  await r.body?.cancel();
  const error=Error('Qwen4 어댑터 목록을 확인할 수 없습니다.');
  if([502,503,504].includes(r.status))error.code='Q4H_ADAPTER_UNAVAILABLE';
  throw error;
 }
 const reader=r.body.getReader(),chunks=[];
 let size=0;
 try{
  for(;;){
   const {done,value}=await reader.read();if(done)break;
   if((size+=value.byteLength)>65536)throw Error('Qwen4 등록 정보 용량 초과');
   chunks.push(value);
  }
 }finally{await reader.cancel().catch(()=>{});reader.releaseLock()}
 body.lora=resolveAdapter(JSON.parse(Buffer.concat(chunks).toString('utf8')),adapter);
}

export function configureRole(body,review,env=process.env){
 const field=review?'findings':'steps';
 if(env.Q4H_SHORT_ROLES==='1'){
  body.reasoning_effort='low';
  body.reasoning_budget_tokens=review?768:512;
  body.max_tokens=body.reasoning_budget_tokens+512;
 }
 body.response_format={type:'json_schema',json_schema:{name:review?'qwen_review':'qwen_plan',strict:true,
  schema:{type:'object',required:[field],additionalProperties:false,properties:{
   [field]:{type:'array',minItems:review?0:1,maxItems:review?2:3,items:{type:'string'}}
  }}}};
}
