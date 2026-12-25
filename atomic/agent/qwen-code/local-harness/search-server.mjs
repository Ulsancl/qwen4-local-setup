// Read-only project search. Enumerate only unignored workspace sources.
// No model-provided shell, network, persisted file contents or execution.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {session,load,project,allowed,redact} from './core.mjs';
const rg=path.join(process.env.LOCALAPPDATA,'AtomicChat-Qwen4/agent/qwen-code/app/node_modules/@qwen-code/native-win32-x64/vendor/ripgrep/x64-win32/rg.exe');
const expected='331303d50b7cb4abe04ee549e57b04f65550ce936da1eeba4d4b05909c96eb29';
const spec={name:'project_search',description:'Fast local search inside the selected project. Pass a short symbol, phrase or Korean keywords. Finds definitions, uses, files and tests with path:line. Optionally restrict to a relative folder. Read the indicated lines before editing.',inputSchema:{type:'object',additionalProperties:false,properties:{query:{type:'string',minLength:2,maxLength:100},mode:{type:'string',enum:['all','definition','references','files']},folder:{type:'string',maxLength:170},limit:{type:'integer',minimum:1,maximum:14}},required:['query']},annotations:{readOnlyHint:true,openWorldHint:false,destructiveHint:false,idempotentHint:true}};
const ext=/\.(?:[cm]?[jt]sx?|pyi?|go|rs|c|cc|cpp|cxx|h|hpp|cs|kt|kts|java|swift|rb|php|dart|r|lua|html?|css|scss|vue|svelte|md|rst|txt|toml|yaml|yml|jsonc?|sql|xml|gradle|ps1|sh)$/i;
const sensitive=/(?:private[._ -]?key|password|passphrase|secret|credential|api[._ -]?key|access[._ -]?token|authorization|bearer\s|쿠키|비밀번호|인증키|ssh-rsa|BEGIN .*KEY|프로필\s*암호|(?:sk-|ghp_)[a-z0-9_-]{12})/i;
const unwanted=/(?:^|\/)(?:\.|node_modules\/|vendor\/|dist\/|build\/|target\/|coverage\/|out\/|generated\/|bin\/|obj\/|local-harness\/|__pycache__\/|venv\/|backups?\/|logs?\/)|(?:\.min|\.bundle|\.generated|\.map)\.|(?:^|\/)(?:package-lock|yarn\.lock|pnpm-lock|composer.lock|settings\.json|config\.local|tokens?\.json)/i;
const norm=x=>x.normalize('NFKC').toLowerCase();
const trim=x=>norm(x).replace(/[\s._:/\\-]+/gu,'');
const clean=(s,n)=>redact(s,n).replace(/[\r\n]/g,' ');
function check(ok,msg){if(!ok)throw Error(msg)}
function guard(q){
 check(typeof q==='string'&&q.trim().length>=2&&q.length<=100&&!/[\x00-\x1f\x7f]/.test(q)&&!sensitive.test(q),'Enter a short non-secret project term.');
}
function rooted(cwd,sub){
 const root=fs.realpathSync.native(cwd);
 check(path.parse(root).root!==root&&root.toLowerCase()!==os.homedir().toLowerCase()&&!root.startsWith('\\\\'),'Choose a local project folder.');
 if(sub===''||sub==='.')return {root,base:root};
 check(typeof sub==='string'&&sub.length<=170&&!path.isAbsolute(sub)&&!sub.split(/[\\/]/).some(x=>!x||x.startsWith('.')||/[. ]$|[:*?"<>|]/.test(x)),'Use a project-relative subdirectory.');
 const safe=allowed(root,sub);check(safe&&!unwanted.test(safe+'/'),'Excluded directory.');
 const base=path.join(root,safe);
 check(fs.lstatSync(base).isDirectory()&&fs.realpathSync.native(base).toLowerCase()===base.toLowerCase(),'Not a project directory.');
 return {root,base};
}
const isTest=x=>/(?:^|[./_-])(?:__tests__|tests?|specs?|fixtures?|e2e)(?:[./_-]|$)/i.test(x);
const declaration=/^\s*(?:export\s+|default\s+|async\s+|public\s+|private\s+|internal\s+|static\s+|abstract\s+|final\s+|pub\s+)*(?:function\s*\*?|class|def|func|fn|struct|type|interface|enum|const|let|var|module|record|trait|impl)\s+([_\p{L}$][\w\p{L}$]*)/u;
const method=/^\s*(?:(?:private|public|export|protected|static|override|virtual|async|final|internal)\s+)*(?:[\w.<?>\[\],]+\s+)?([\w\p{L}$]+)\s*\([^;]*\)\s*(?::\s*[^;=]+)?\s*\{/u;
function enumerate(root,base){
 const s=fs.lstatSync(rg);
 check(s.isFile()&&!s.isSymbolicLink()&&s.size<50000000&&createHash('sha256').update(fs.readFileSync(rg)).digest('hex')===expected,'Bundled rg version changed. Use built-in grep_search.');
 // Run from the workspace root to honor ancestor ignore rules. No hidden files.
 const args=['--no-config','--files','-0','--no-require-git','--no-follow','--max-depth','24','--max-filesize','1M'];
 for(const f of ['.qwenignore','.geminiignore']){
   const file=path.join(root,f);
   if(fs.existsSync(file)){const st=fs.lstatSync(file);check(st.isFile()&&!st.isSymbolicLink()&&st.nlink===1&&st.size<524288,'Unsupported ignore file.');args.push('--ignore-file',file)}
 }
 for(const glob of ['node_modules','vendor','dist','build','target','coverage','obj','bin','venv','__pycache__','logs','backups','local-harness'])args.push('-g','!**/'+glob+'/**');
 args.push('--','.');
 const child=spawnSync(rg,args,{cwd:root,windowsHide:true,shell:false,timeout:4200,maxBuffer:8*1024*1024,env:{SYSTEMROOT:process.env.SystemRoot,USERPROFILE:process.env.USERPROFILE,LOCALAPPDATA:process.env.LOCALAPPDATA}});
 check(!child.error&&[0,1].includes(child.status),'Search scope too broad or access denied. Narrow the project first.');
 const prefix=path.relative(root,base).split(path.sep).join('/');
 return child.stdout.toString('utf8').split('\0').map(v=>v.replace(/\\/g,'/').replace(/^\.\//,'')).filter(v=>v&&v.length<=240&&(!prefix||v.toLowerCase().startsWith(prefix.toLowerCase()+'/'))&&ext.test(v)&&!v.includes('\ufffd')&&!sensitive.test(v)&&!unwanted.test(v));
}
function read(root,file,metadataOnly=false){
 const name=allowed(root,file);
 if(!name)return null;
 const abs=path.join(root,name),meta=fs.lstatSync(abs,{bigint:true});
 if(!meta.isFile()||meta.nlink!==1n||meta.size>1048576n||meta.isSymbolicLink()||fs.realpathSync.native(abs).toLowerCase()!==abs.toLowerCase())return null;
 if(metadataOnly)return {size:0};
 const fd=fs.openSync(abs,'r');
 try{
  const st=fs.fstatSync(fd,{bigint:true});if(st.ino!==meta.ino||st.dev!==meta.dev||st.size!==meta.size||st.mtimeNs!==meta.mtimeNs)return null;
  const b=Buffer.alloc(Number(st.size));if(fs.readSync(fd,b,0,b.length,0)!==b.length||b.includes(0))return null;
  if(fs.fstatSync(fd,{bigint:true}).mtimeNs!==st.mtimeNs)return null;
  const text=b.toString('utf8');
  return text.includes('\ufffd')||text.includes('-----BEGIN PRIVATE KEY')?null:{text,size:b.length};
 }finally{fs.closeSync(fd)}
}
export function search(cwd,{query,folder='',mode='all',limit=8}){
 guard(query);check(['all','definition','references','files'].includes(mode)&&Number.isInteger(limit)&&limit>0&&limit<=14,'Bad mode or limit.');
 const {root,base}=rooted(cwd,folder),q=norm(query.trim()),compact=trim(q),parts=[...new Set(q.split(/\s+/u).filter(x=>x.length>=2))].slice(0,6);
 const hits=[],files=enumerate(root,base);
 function filename(p){const name=norm(path.posix.basename(p));return name===q?28:name.includes(q)?15:compact.length>=3&&trim(name).includes(compact)?7:0}
 const order=new Map(files.map(f=>[f,filename(f)]));
 files.sort((a,b)=>order.get(b)-order.get(a)||a.localeCompare(b,'en'));
 let bytes=0,seen=0,skipped=0,partial=false;const start=performance.now();
 for(const file of files){
  if(seen>=4500||bytes>48*1024*1024||performance.now()-start>5500||hits.length>15000){partial=true;break}
  seen++;
  const fscore=order.get(file);
  try{
   const isfile=fscore||norm(file).includes(q);
   if(mode==='files'&&!isfile)continue;
   const record=read(root,file,mode==='files');
   if(!record){skipped++;continue}
   bytes+=record.size;
   if(isfile&&['files','all'].includes(mode))hits.push({path:file,kind:'file',score:mode==='files'?80+fscore:17+fscore});
   if(mode==='files')continue;
   let count=0;
   const source=record.text.split(/\r?\n/);
   for(const [index,line] of source.entries()){
    if(line.length>6000||sensitive.test(line))continue;
    const lower=norm(line),idx=lower.indexOf(q);
    if(idx<0&&!(parts.length>1&&parts.every(k=>lower.includes(k)))&&!(compact.length>=3&&trim(lower).includes(compact)))continue;
    const dec=(line.match(declaration)||line.match(method))?.[1];
    const declared=dec&&trim(dec)===compact;
    const boundary=idx>=0&&!/[\p{L}\p{N}_$]/u.test(lower[idx-1]||'')&&!/[\p{L}\p{N}_$]/u.test(lower[idx+q.length]||'');
    const category=declared?'definition':isTest(file)?'test':/^\s*(?:\/\/|#|\/\*|\*|<!--)/.test(line)||/\.(md|txt|rst)$/i.test(file)?'text':'reference';
    if(mode==='definition'&&!declared||mode==='references'&&declared)continue;
    const pos=idx>=0?idx:Math.max(0,lower.indexOf(parts[0]));
    const excerpt=clean((pos>68?'…':'')+line.slice(Math.max(0,pos-68),pos+171)+(line.length>pos+171?'…':''),238);
    if(!excerpt||excerpt.includes('[redacted]'))continue;
    const weight=declared?132:category==='test'?69:category==='reference'?73:34;
    let context;
    if(declared){
     const parts=[];
     for(let j=index+1;j<Math.min(index+4,source.length);j++){
       const body=source[j];
       if(!body.trim()||body.length>240||sensitive.test(body)||declaration.test(body)||method.test(body))break;
       const lineText=clean(body,148);
       if(!lineText||/\[redacted\]|\[email\]|\[number\]|\.env\b/.test(lineText))break;
       parts.push([j+1,lineText]);
     }
     if(parts.length)context=parts;
    }
    hits.push({path:file,line:index+1,kind:category,excerpt,...(context?{context}:{}),score:weight+(boundary?19:idx>=0?12:4)+fscore});
    if(++count>=128){partial=true;break}
   }
  }catch{skipped++}
 }
 hits.sort((a,b)=>b.score-a.score||a.path.localeCompare(b.path,'en')||(a.line||0)-(b.line||0));
 const out=[],paths=new Map(),used=new Set();
 function take(h,max){
   if(out.length>=limit||used.has(h)||(paths.get(h.path)||0)>=max)return;
   used.add(h);paths.set(h.path,(paths.get(h.path)||0)+1);const {score,...rest}=h;out.push(rest);
 }
 if(mode==='all'&&limit>=3)for(const k of ['definition','reference','test']){const h=hits.find(i=>i.kind===k);if(h)take(h,3)}
 for(const h of hits)take(h,2);
 for(const h of hits)take(h,limit);
 return {searched:seen-skipped,skipped,totalMatches:hits.length,partial:partial||skipped>0,more:out.length<hits.length,results:out};
}
const answer=(obj,isError=false)=>({content:[{type:'text',text:JSON.stringify(obj)}],isError});
function run(m){
 if(m.method==='initialize')return {protocolVersion:m.params?.protocolVersion||'2024-11-05',capabilities:{tools:{}},serverInfo:{name:'q4-project-search',version:'1.0.0'}};
 if(m.method==='tools/list')return {tools:[spec]};
 if(m.method==='ping')return {};
 if(m.method==='tools/call'&&m.params?.name===spec.name){
  const ok=st=>session&&st.turn&&st.project===project(process.cwd()).key&&!st.noTools&&!st.ioOnly&&!st.singleRead&&!st.finished&&!st.interrupted&&!st.repairs&&!st.userStopped&&!st.checkOnly&&!st.cmd&&(st.code||st.searchCode)&&st.mode!=='plan'&&process.env.Q4H_MODE!=='plan';
  try{
   const before=load();check(ok(before),'Select an authorized project and request project search.');
   const r=search(process.cwd(),m.params.arguments||{}),after=load();
   check(after.turn===before.turn&&ok(after),'Request ended.');
   return answer(r);
  }catch(e){return answer({error:'Project search stopped. '+(String(e.message).startsWith('Search scope')?'Limit scope.':'Check scope and permissions.')},true)}
 }
 return null;
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url){
 let buffer='';process.stdin.setEncoding('utf8');
 process.stdin.on('data',chunk=>{
  buffer+=chunk;if(buffer.length>1048576){process.stdin.destroy();return}
  for(let k;(k=buffer.indexOf('\n'))>=0;){
   const s=buffer.slice(0,k);buffer=buffer.slice(k+1);if(!s.trim())continue;
   let m;try{m=JSON.parse(s)}catch{continue}
   if(m.id==null)continue;
   const result=run(m);
   process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:m.id,...(result?{result}:{error:{code:-32601,message:'Unsupported method'}})})+'\n');
  }
 });
}
