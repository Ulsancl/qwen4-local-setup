import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {known,resolveAdapter,configureRole} from '../atomic/agent/qwen-code/local-harness/profiles.mjs';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'qwen-test-'));
const source=fileURLToPath(new URL('../q4adapter',import.meta.url));
const adapterDir=path.join(root,'q4adapter');
fs.cpSync(source,adapterDir,{recursive:true});
const rows=Object.values(known).map(([name],i)=>({path:path.join(adapterDir,name),id:8-i,scale:i===1?0.5:0}));
const requests=[];
let rejected=false;
const server=http.createServer(async(req,res)=>{
 res.setHeader('Content-Type','application/json');
 if(req.method==='GET'&&req.url==='/lora-adapters')return res.end(JSON.stringify(rows));
 if(req.method==='GET'&&req.url==='/slots')return res.end('[{"is_processing":false}]');
 if(req.method!=='POST'||req.url!=='/v1/chat/completions'){res.writeHead(405);return res.end()}
 let raw='';for await(const chunk of req)raw+=chunk;
 const body=JSON.parse(raw);
 requests.push(body);
 if(rejected&&body.response_format){
  res.writeHead(400);return res.end('{"error":{"code":"unsupported_response_format"}}');
 }
 const content=body.messages[0].content.includes('reviewer')?'{"findings":[]}':'{"steps":["경계를 검증하세요."]}';
 res.end(JSON.stringify({choices:[{message:{content},finish_reason:'stop'}]}));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
Object.assign(process.env,{LOCALAPPDATA:root,QWEN_HOME:root,Q4H_SESSION:'test_session',Q4H_STORE:path.join(root,'state'),
 Q4H_FIXTURE:'offline',Q4H_FIXTURE_ORIGIN:origin,Q4H_ADAPTER:'v3-main',Q4H_SHORT_ROLES:'1'});
after(()=>{server.close();server.closeAllConnections();fs.rmSync(root,{recursive:true,force:true})});
const {adaptFetch}=await import('../atomic/agent/qwen-code/local-harness/transport.mjs');
const {roleJob}=await import('../atomic/agent/qwen-code/local-harness/roles.mjs');
test('stock and four named profiles use current IDs and pinned GGUF files',()=>{
 assert.deepEqual(resolveAdapter(rows,'stock'),[{id:8,scale:0}]);
 Object.keys(known).forEach((key,i)=>assert.deepEqual(resolveAdapter(rows,key),[{id:8-i,scale:1}]));
 assert.throws(()=>resolveAdapter([...rows,rows[0]],'r16'));
 assert.throws(()=>resolveAdapter(rows.slice(1),'r16'));
 assert.throws(()=>resolveAdapter([{...rows[0],path:'Z:\\unknown.gguf'}],'r16'));
});
test('regular CLI stays HIGH and auxiliary roles use bounded LOW without tools',async()=>{
 const post=adaptFetch(fetch,{origin,cwd:root});
 const body={model:'atomic-qwen4',messages:[{role:'user',content:'코드 검토'}],max_tokens:45,reasoning_effort:'off'};
 const response=await post(origin+'/v1/chat/completions',{method:'POST',body:JSON.stringify(body)});
 await response.json();
 assert.equal(requests.at(-1).reasoning_effort,'high');
 assert.equal(requests.at(-1).max_tokens,undefined);
 assert.deepEqual(requests.at(-1).lora,[{id:6,scale:1}]);
 assert.equal(await roleJob('plan',{goal:'계획'}),'경계를 검증하세요.');
 assert.equal(requests.at(-1).reasoning_budget_tokens,512);
 assert.equal(requests.at(-1).response_format.json_schema.schema.properties.steps.maxItems,3);
 assert.deepEqual(requests.at(-1).lora,[{id:6,scale:1}]);
 assert.equal(requests.at(-1).tools,undefined);
 assert.equal(requests.at(-1).reasoning_effort,'low');
 assert.equal(await roleJob('review',{goal:'검토'}),'별도 검토에서 추가 지적 없음');
 assert.equal(requests.at(-1).reasoning_budget_tokens,768);
 const defaultRole={reasoning_effort:'high'};
 configureRole(defaultRole,true,{});
 assert.equal(defaultRole.reasoning_effort,'high');
 assert.equal(defaultRole.reasoning_budget_tokens,undefined);
});
test('only an unsupported schema response gets one retry with legacy parser',async()=>{
 rejected=true;
 const n=requests.length;
 assert.equal(await roleJob('plan',{goal:'계획'}),'경계를 검증하세요.');
 assert.equal(requests.length,n+2);
 assert.equal(requests.at(-1).response_format,undefined);
 assert.equal(requests.at(-1).reasoning_effort,'low');
});
test('a changed file blocks transmission instead of silently reverting to stock',async()=>{
 fs.writeFileSync(rows[2].path,'changed');
 const n=requests.length;
 const post=adaptFetch(fetch,{origin,cwd:root});
 await assert.rejects(post(origin+'/v1/chat/completions',{method:'POST',
  body:JSON.stringify({model:'atomic-qwen4',messages:[{role:'user',content:'비공개'}]})}),/어댑터/);
 assert.equal(requests.length,n);
});
