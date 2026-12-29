import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const root=fs.mkdtempSync(path.join(os.tmpdir(),'q4-recovery-'));
after(()=>fs.rmSync(root,{recursive:true,force:true}));
Object.assign(process.env,{LOCALAPPDATA:root,Q4H_STORE:path.join(root,'data'),Q4H_SESSION:'test_session',Q4H_ADAPTER:'stock'});
const {adaptFetch}=await import('../atomic/agent/qwen-code/local-harness/transport.mjs');
const origin='http://127.0.0.1:18086';
const rows=id=>Response.json([{id,path:'fixture.gguf',scale:1}]);

function fixture(content,discovery,{model='atomic-qwen4',signal,restart=false}={}){
 const calls=[],posts=[];
 const request=adaptFetch(async(url,init)=>{
  const route=url.slice(origin.length);
  calls.push(route);
  if(route==='/lora-adapters')return discovery(calls.length);
  if(route==='/v1/models')return Response.json({data:[{id:model}]});
  assert.equal(route,'/v1/chat/completions');
  assert.equal(init.method,'POST');
  posts.push(JSON.parse(init.body));
  if(restart&&posts.length===1)return new Response(null,{status:503});
  return Response.json({choices:[]});
 },{origin,cwd:root,delays:[0]});
 const body=JSON.stringify({model:'atomic-qwen4',messages:[{role:'user',content}]});
 return {calls,posts,send:()=>request(origin+'/v1/chat/completions',{method:'POST',signal,body})};
}
for(const status of [502,503,504,'ECONNRESET']){
 test('recover initial '+status+' with a single generation',async()=>{
  const f=fixture('one '+status,n=>{
   if(n>1)return rows(42);
   if(typeof status==='string')throw Object.assign(new Error(),{cause:{code:status}});
   return new Response(null,{status});
  });
  assert.equal((await f.send()).status,200);
  assert.deepEqual(f.calls,['/lora-adapters','/v1/models','/lora-adapters','/v1/chat/completions']);
  assert.deepEqual(f.posts[0].lora,[{id:42,scale:0}]);
 });
}
test('bounded recovery and no replay while pending',async()=>{
 const f=fixture('offline',()=>new Response(null,{status:503}));
 await assert.rejects(f.send(),/어댑터/);
 assert.equal((await f.send()).status,422);
 assert.deepEqual(f.calls,['/lora-adapters','/v1/models','/lora-adapters']);
});
test('wrong server alias never receives a retry',async()=>{
 const f=fixture('alias',()=>new Response(null,{status:503}),{model:'another'});
 await assert.rejects(f.send(),/어댑터/);
 assert.deepEqual(f.calls,['/lora-adapters','/v1/models']);
});
test('invalid HTTP, JSON and registration data fail immediately',async()=>{
 for(const response of [new Response(null,{status:400}),new Response('bad json'),rows(-1)]){
  const f=fixture('invalid',()=>response);
  await assert.rejects(f.send());
  assert.deepEqual(f.calls,['/lora-adapters']);
 }
});
test('unknown profile fails before network access',async()=>{
 process.env.Q4H_ADAPTER='unknown';
 try{
  const f=fixture('unknown',()=>rows(0));
  await assert.rejects(f.send(),/어댑터/);
  assert.deepEqual(f.calls,[]);
 }finally{process.env.Q4H_ADAPTER='stock'}
});
test('cancelled discovery does not issue a POST',async()=>{
 const c=new AbortController();
 const f=fixture('cancel',()=>{c.abort();return rows(0)},{signal:c.signal});
 await assert.rejects(f.send(),{name:'AbortError'});
 assert.deepEqual(f.calls,['/lora-adapters']);
});
test('server restart between generations refreshes numeric adapter ID',async()=>{
 const f=fixture('restart',n=>rows(n),{restart:true});
 assert.equal((await f.send()).status,200);
 assert.deepEqual(f.posts.map(p=>p.lora[0]),[{id:1,scale:0},{id:4,scale:0}]);
});
test('concurrent duplicate is held during the initial adapter lookup',async()=>{
 let finish;
 const waiting=new Promise(resolve=>{finish=resolve});
 const f=fixture('concurrent',()=>waiting);
 const first=f.send();
 try{assert.equal((await f.send()).status,409)}
 finally{finish(rows(7))}
 assert.equal((await first).status,200);
 assert.deepEqual(f.calls,['/lora-adapters','/v1/chat/completions']);
});
