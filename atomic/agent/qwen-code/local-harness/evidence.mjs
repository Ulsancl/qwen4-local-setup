// Qwen4 model-independent, read-only project hints and evidence checks.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const names=['src','app','lib','packages','backend','frontend','web','api','test','tests','__tests__','spec','e2e','scripts','dist','build','legacy','archive','old','README.md','AGENTS.md','QWEN.md','package.json','pyproject.toml','pytest.ini','Makefile','go.mod','pom.xml','Cargo.toml','gradlew','tsconfig.json','CMakeLists.txt','requirements.txt','pnpm-lock.yaml','package-lock.json','yarn.lock','uv.lock'];
export function projectInfo(cwd){
 const present=names.filter(f=>{try{const e=fs.lstatSync(path.join(cwd,f));return e.isFile()||e.isDirectory()}catch{return false}});
 const indicate=present.length?'루트에서 확인한 항목은 '+present.slice(0,18).join(', ')+'입니다.':'';
 return {indicate};
}

export function shellCheck(i,event,failed){
 if(!['run_shell_command','shell'].includes(i.name))return '';
 const cmd=String(i.args.command||'');
 const chunks=[];let quote='',offset=0;
 for(let i=0;i<cmd.length;i++){
   const ch=cmd[i];
   if(ch.charCodeAt(0)===96||(ch==='\\'&&quote==='"'&&cmd[i+1]==='"')){i++;continue}
   if(quote){if(ch===quote)quote='';continue}
   if(ch==="'"||ch==='"'){quote=ch;continue}
   if(ch===';'||ch==='\n'||(ch==='&'&&cmd[i+1]==='&')){
     chunks.push(cmd.slice(offset,i));if(ch==='&')i++;offset=i+1;
   }
 }
 chunks.push(cmd.slice(offset));
 const parts=chunks.filter(x=>x.trim()).map(x=>{
   const a=x.trim().match(/^(?:&\s*)?(?:"([^"]+)"|'([^']+)'|(\S+))(.*)$/);
   if(!a)return '';
   return (a[1]||a[2]||a[3]).split(/[\\/]/).pop().replace(/\.(exe|cmd)$/i,'')+a[4];
 });
 const test=parts.some(p=>/^(?:(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+(?:test|check|typecheck|build|lint)\b|(?:npx\s+)?(?:vitest|jest|mocha|playwright\s+test|tsc|pytest|mvn\s+test|gradlew?\s+test)\b|(?:node|deno|bun)\s+.*(?:--test\b|(?:test|check|smoke|spec)[^\\/\s]*\.[cm]?[jt]s\b|(?:-e|--eval)\b.*(?:assert|throw|console\.log))|(?:py|python3?)\s+.*(?:(?:-m\s+)?(?:pytest|unittest)\b|(?:test|check|smoke)[^\\/\s]*\.py\b|-c\b.*(?:assert|print\())|(?:cargo|go|dotnet)\s+(?:test|check|build)\b|qflow\s+verify\b|qcheck\b|make\s+(?:test|check)\b)/i.test(p));
 if(!test||i.args.is_background||i.args.run_in_background)return '';
 if(parts.length===1&&/^(?:node\b.*\s(?:-e|--eval)\b|(?:py|python3?)\b.*\s-c\b)/i.test(parts[0])&&!/\b(?:import|require|runpy|readFile|open|from|fetch|vm|spawn|execFile)\b/i.test(parts[0]))return '';
 const staticOnly=parts.every(p=>/^(?:qcheck\b|qflow\s+verify\b|(?:npx\s+)?tsc\b|(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+(?:typecheck|lint|build)\b|(?:cargo|go|dotnet)\s+(?:build|check)\b)/i.test(p));
 const res=event.tool_response;
 const exit=res?.exitCode??res?.exit_code??res?.returncode;
 const body=res?.llmContent??res;
 const text=typeof body==='string'?body:JSON.stringify(body||{});
 const skipped=/^Ran (\d+) tests?\b[^\n]*\r?\n\s*OK \(skipped=\1\)/im.test(text);
 const empty=skipped||(/(?:ℹ|#) tests 0\b|no tests (?:ran|found|collected)|collected 0 items|^Ran 0 tests?\b|^Tests:\s+0 total\b|\b0 passed\b|\[no test files\]\s*$|(?:ℹ|#) (?:skipped|todo) [1-9]|\b[1-9]\d* (?:skipped|pending|deselected|xfailed|todo)\b/im.test(text)&&!/(?:ℹ|#) pass [1-9]|^Ran [1-9]\d* tests?\b|\b[1-9]\d* passed\b|^ok\s+\S+\s+(?:[\d.]+s|\(cached\))/im.test(text));
 const bad=failed||((typeof exit==='number'||typeof exit==='string')&&/^-?\d+$/.test(String(exit).trim())&&Number(exit)!==0)||/exit (?:code|status)\s*[:=]?\s*-?[1-9]|(?:\b[1-9]\d* failed\b|^FAIL\s|^FAILED(?:\s|\(|$)|^not ok |(?:#|ℹ) fail [1-9]|^Tests run:.*(?:Failures|Errors):\s*[1-9]|Error: Command failed|command not found|is not recognized as)/im.test(text);
 // An empty suite is not a passing test, but it cannot invalidate a successful independent check.
 if(empty&&!bad&&!parts.some(s=>/^(?:node|python3?|py)\s+.*(?:-c|-e|--eval)\b.*(?:import|require|from|runpy|open|fetch)\b/.test(s)))return 'empty';
 if(bad)return 'failed';
 const explicit=exit===0||exit==='0'||/(?:exit (?:code|status)\s*[:=]?\s*0\b|(?:#|ℹ) pass [1-9]|^Ran [1-9]\d* tests?\b|\b[1-9]\d* passed\b|^ok\s+\S+\s+(?:[\d.]+s|\(cached\)))/im.test(text);
 if(!explicit)return 'unknown';
 return staticOnly?'build':'observed';
}
function suiteKey(st,i){
 const text=String(i.args.command||'').trim()
 if(/^(?:&\s*)?(?:["']?(?:[^"'\n]*[\\/])?)(?:(?:py|python3?)(?:\.exe)?["']?(?:\s+-[BISuO]+)*\s+-c|(?:node|bun|deno)(?:\.exe)?["']?\s+(?:-e|--eval))(?=\s|=)/i.test(text))return ''
 return createHash('sha256').update(JSON.stringify([st.turn,i.args.cwd??i.args.directory??i.args.working_directory??'',text])).digest('hex')
}
export function trackAfter(st,fields,i,e,failed,evidence=shellCheck(i,e,failed)){
 const update={};
 if(fields.length){
   update.evidence='pending';
   update.lastEdit=st.toolCalls||0;
   update.proofNotice=false;
   update.behaviorSeen=false;
 }else if(evidence&&!e.is_interrupt&&!st.userStopped&&!st.interrupted){
   const key=suiteKey(st,i),open=new Set(st.openChecks||[]);
   if(key&&evidence==='failed')open.add(key);
   if(key&&(evidence==='observed'||evidence==='build'))open.delete(key);
   if(open.size>32)update.moreChecks=true;
   update.openChecks=[...open].slice(-32);
   if(st.files?.length||st.untrackedChange){
     const seen=st.behaviorSeen||st.evidence==='observed'||evidence==='observed';
     update.behaviorSeen=!!seen;
     if(evidence==='failed'||open.size||st.moreChecks)update.evidence='failed';
     else if(evidence==='observed'||(key&&st.openChecks?.includes(key)&&seen))update.evidence='observed';
     else if(evidence==='build'&&key&&st.openChecks?.includes(key))update.evidence='build';
     else if(!['failed','observed'].includes(st.evidence))update.evidence=evidence;
     update.rechecks=(st.rechecks||0)+1;
   }
 }
 if(!failed&&(['edit','write_file','multi_edit','apply_patch','notebook_edit','replace'].includes(i.name)||(['shell','run_shell_command'].includes(i.name)&&/(?:writeFile|write_text|set-content|add-content|out-file|tee |(?:cp|mv|sed|patch|touch|mkdir) |>[^>])/i.test(String(i.args.command||'')))))update.untrackedChange=true;
 if(e.is_interrupt||/permission denied|user denied|user rejected|user cancel|승인 거부|접근이 거부/i.test(String(e.error||'')))update.userStopped=true;
 return update
}

// A complete implementation brief can be planned by the main HIGH turn. Preserve the
// independent planner on open-ended design, debugging, migrations and risky changes.
export function planInline(q,st){
 if(!st.hard||!st.code||st.review||st.noTools||st.cmd||st.repairs)return false;
 if(/설계|계획|병렬|경합|보안|인증|권한|마이그레이션|삭제|근본 원인|분석|디버그|리팩[터토]|보존이 불확실|architecture|debug|root cause|race condition|security|migration|refactor|plan\b/i.test(q))return false;
 const targets=new Set([...q.matchAll(/[\w./\\가-힣-]+\.(?:[cm]?[jt]sx?|pyi?|json|toml|go|rs|java|cpp|cs|ts|html|css|yaml|sql)\b/giu)].map(m=>m[0].toLowerCase()));
 return targets.size>=2&&/(?:수정|추가|고쳐|구현|바꿔|변경|적용|fix|implement|change|update|add\b)/i.test(q)&&
   /(?:기대|유지|그대로|확인|검증|회귀|테스트|바꾸지|unchanged|expected|assert|test|preserve)/i.test(q);
}
export function guide(pr,inline){
 const lines=[pr.indicate,'독립적인 파일 읽기는 한 번에 묶고, 최신 요청과 직접 관련된 경로만 수정하세요. 지침과 호출부를 먼저 확인하고 이미 끝낸 작업은 반복하지 마세요.'];
 if(inline)lines.push('요청에 파일과 완료 조건이 명시됐습니다. 파일 간 연결과 유지할 조건을 내부에서 대조한 뒤 변경하고 결과를 확인하세요.');
 return lines.filter(Boolean).join(' ');
}
