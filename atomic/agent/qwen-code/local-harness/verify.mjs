// qcheck is always static. Only the terminal owner can register a trusted test set.
// Registered tests and the dependencies they import run with the user's normal rights.
import {createHash,randomUUID} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {existsSync,lstatSync,realpathSync,readFileSync,writeFileSync,mkdirSync,renameSync,unlinkSync} from 'node:fs';
import {isAbsolute,resolve,join,dirname,relative,sep,parse,extname,delimiter,basename} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createInterface} from 'node:readline/promises';

const home=join(process.env.LOCALAPPDATA||process.env.HOME||'.','AtomicChat-Qwen4');
const kit=join(home,'coding-tools');
const qcheck=join(kit,'bin','qcheck.mjs');
const python=join(kit,'python','python.exe');
const defaultStore=process.env.Q4H_STORE||join(home,'agent','qwen-code','local-harness','state');
const windows=process.platform==='win32';
const hash=x=>createHash('sha256').update(x).digest('hex');
const norm=p=>windows?p.toLowerCase():p;
const eq=(a,b)=>norm(a)===norm(b);
const badPath=/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/;
const codeFiles=new Set(['.py','.pyi','.js','.mjs','.cjs','.ts','.tsx','.mts','.cts','.java']);
const configs=new Set(['.json','.jsonl','.ndjson','.toml']);
const denyParts=/^(?:\.git|\.hg|\.svn|node_modules|__pycache__|\.venv|venv|env|\.tox|\.mypy_cache|\.ruff_cache|\.pytest_cache|\.gradle|\.idea|\.vscode|dist|build|target|\.cache|\.next|vendor|coverage)$/i;
const cap=32,MAX_STATIC=100,MAX_BYTES=4*1024*1024;
const sensitive=/(?:password|passwd|api.?key|access.?token|secret|credential|bearer|authorization|private.?key|cookie|\.env(?:\.|$)|[A-Za-z0-9_-]{32,}|[0-9]{8,}|@)/i;
class Stop extends Error { constructor(status,message){super(message);this.status=status;} }
const block=msg=>{throw new Stop('blocked',msg);};
const problem=msg=>{throw new Stop('error',msg);};
const inside=(base,file)=>{const d=relative(base,file);return d!==''&&!isAbsolute(d)&&d!=='..'&&!d.startsWith('..'+sep);};
const cleanPath=p=>sensitive.test(p)?'[경로 숨김]':p.replace(/[^\p{L}\p{N}_./ ()+-]/gu,'?').slice(0,180);
function localPath(p) {
  if(typeof p!=='string'||!p.trim()||badPath.test(p)||/^(?:[/\\]{2}|[a-z]:[^\\/])/i.test(p)||p.length>1600)block('로컬 경로를 확인하세요.');
  if(windows&&/^[\\/]/.test(p))block('상대 경로나 드라이브를 포함한 절대 경로가 필요합니다.');
  if(p.replace(/^[a-z]:/i,'').split(/[\\/]/).some(x=>x==='..'||(/[. ]$/.test(x)&&x!=='.')||/[:*?"<>|]/.test(x)))block('경로 이동·대체 데이터 스트림·와일드카드는 허용하지 않습니다.');
}
function plainPath(path,kind,missing=false){
  const full=resolve(path),root=parse(full).root;
  let cursor=root;
  for(const part of full.slice(root.length).split(sep).filter(Boolean)){
    cursor=join(cursor,part);
    let s;
    try{s=lstatSync(cursor);}catch(e){
      if(missing&&e.code==='ENOENT')return false;
      block('경로를 열 수 없습니다. 파일의 이동·삭제 여부를 확인하세요.');
    }
    if(s.isSymbolicLink()||(!eq(full,cursor)&&!s.isDirectory()))block('링크 또는 리디렉션 경로를 거부했습니다.');
    if(eq(cursor,full)&&(kind==='dir'?!s.isDirectory():!s.isFile()||s.nlink!==1))block('일반 파일 또는 폴더만 사용할 수 있습니다.');
  }
  if(!eq(realpathSync.native(full),full))block('경로가 다른 위치를 가리킵니다.');
  return true;
}
function envForTools(cwd){
  const env={};for(const n of ['SystemRoot','WINDIR','ComSpec','TEMP','TMP','LOCALAPPDATA','APPDATA','USERPROFILE','ProgramData','ProgramFiles','ProgramFiles(x86)','ProgramW6432','HOME','HOMEDRIVE','HOMEPATH','PATHEXT','LANG','LC_ALL']){
    if(process.env[n])env[n]=process.env[n];
  }
  const paths=[dirname(process.execPath),dirname(python),join(kit,'bin')];
  if(windows){
    const win=process.env.SystemRoot||'C:\\Windows';
    paths.push(join(win,'System32'),win,join(process.env.LOCALAPPDATA,'Android','Java','jdk-21.0.13.1+2','bin'));
    if(process.env.JAVA_HOME&&isAbsolute(process.env.JAVA_HOME))paths.push(join(process.env.JAVA_HOME,'bin'));
  }else paths.push('/usr/bin','/bin');
  env.PATH=paths.filter(p=>!eq(p,cwd)&&!inside(cwd,p)&&!/^[\\/]{2}/.test(p)).join(delimiter);
  return {...env,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1',PYTEST_DISABLE_PLUGIN_AUTOLOAD:'1',NO_COLOR:'1'};
}
// lstat() identifies symlinks and junctions. Also reject other NTFS reparse tags.
function rejectReparse(files){
  if(!windows||!files.length)return;
  const script='import ctypes,sys,json\nf=ctypes.windll.kernel32.GetFileAttributesW\nf.argtypes=[ctypes.c_wchar_p]\nf.restype=ctypes.c_uint32\nsys.exit(int(any(f(x)&1024 for x in json.loads(sys.stdin.buffer.read()))))';
  const paths=new Set();
  for(let p of files)while(dirname(p)!==p){paths.add(p);p=dirname(p);}
  try{execFileSync(python,['-I','-S','-B','-c',script],{input:JSON.stringify([...paths]),stdio:['pipe','ignore','ignore'],cwd:kit,timeout:3000,windowsHide:true,shell:false,env:envForTools(kit)});}
  catch{block('파일 경로의 재분석 지점 검사 실패. 등록과 검사를 중단했습니다.');}
}
function scope(cwd,store){
  localPath(cwd);localPath(store);
  const root=resolve(cwd),dir=resolve(store,'verified-tests');
  if(eq(root,parse(root).root)||eq(root,dir)||inside(root,dir)||inside(dir,root))block('프로젝트 루트와 등록 저장소를 분리하세요.');
  plainPath(root,'dir');plainPath(dir,'dir',true);
  const id=hash(norm(root));
  const file=join(dir,id+'.json');
  return {root,dir,id,file};
}
function inspect(root,p,test=false){
  localPath(p);
  const path=resolve(root,p),rel=relative(root,path).split(sep).join('/'),ext=extname(path).toLowerCase();
  if(!inside(root,path)||rel.startsWith('-')||rel.split('/').some(x=>denyParts.test(x)))block('프로젝트 밖이거나 제외된 파일입니다.');
  if(test&&/[\[\]{}]/.test(path))block('테스트 경로에 패턴 문자를 사용할 수 없습니다.');
  if(test&&(!/\.(?:[cm]?[jt]s|py|java)$/i.test(rel)||/\.d\.[cm]?ts$/i.test(rel)))block('테스트는 Python, Node JS·TS 또는 Java 파일을 선택하세요.');
  if(!test&&!codeFiles.has(ext)&&!configs.has(ext))return null;
  plainPath(path,'file');
  const stat=lstatSync(path);
  if(stat.size>MAX_BYTES)block('검사 파일이 4 MiB를 초과했습니다.');
  return {path,rel,ext,bytes:stat.size};
}
function filesFor(root,files,test){
  if(!Array.isArray(files)||files.length>(test?cap:MAX_STATIC))block('검사 파일 수가 허용 범위를 넘었습니다.');
  const all=new Map();for(const arg of files){const f=inspect(root,arg,test);if(f)all.set(norm(f.rel),f);}
  const items=[...all.values()];
  if(items.reduce((n,x)=>n+x.bytes,0)>16777216||items.reduce((n,x)=>n+x.path.length+4,0)>23000)block('선택한 파일 범위가 너무 큽니다.');
  rejectReparse(items.map(x=>x.path));
  for(const file of items)file.sha=hash(readFileSync(file.path));
  return items;
}
function activeTests(s){
  if(!plainPath(s.file,'file',true))return [];
  rejectReparse([s.file]);
  if(lstatSync(s.file).size>131072)block('등록 파일 크기 오류');
  let data;try{data=JSON.parse(readFileSync(s.file,'utf8'));}catch{block('등록 기록을 다시 확인하세요.');}
  if(data?.version!==1||data.id!==s.id||!Array.isArray(data.tests)||!data.tests.length||data.tests.length>cap)block('테스트 등록 정보가 유효하지 않습니다.');
  const files=filesFor(s.root,data.tests.map(d=>d?.rel),true);
  if(files.length!==data.tests.length||files.some((x,i)=>x.rel!==data.tests[i].rel||x.sha!==data.tests[i].sha))block('등록 테스트가 바뀌었습니다. 내용을 검토하고 다시 등록하세요.');
  return files;
}
export function registeredTests({cwd=process.cwd(),store=defaultStore}={}){
  return activeTests(scope(cwd,store)).map(t=>t.rel);
}
function checkStillSame(items) {
  for(const f of items){plainPath(f.path,'file'); if(lstatSync(f.path).size!==f.bytes||hash(readFileSync(f.path))!==f.sha)block('검사 중 파일이 변경되어 결과를 폐기했습니다.');}
}
function command(binary,args,cwd,end){
  return new Promise((accept,deny)=>{
    if(Date.now()>=end||!existsSync(binary)){deny(new Stop('error','검사 도구 또는 사용 시간 확인 필요'));return;}
    const out=[];let size=0,stopped=false;
    const proc=spawn(binary,args,{cwd,shell:false,windowsHide:true,env:envForTools(cwd),stdio:['ignore','pipe','pipe']});
    function stop(){
      if(stopped)return;stopped=true;
      if(windows&&proc.pid&&proc.exitCode===null){
        try{execFileSync(join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(proc.pid),'/T','/F'],{timeout:2000,stdio:'ignore',windowsHide:true,shell:false});}
        catch{proc.kill();}
      }else proc.kill();
    }
    const timer=setTimeout(stop,Math.max(1,end-Date.now()));
    proc.on('error',()=>{clearTimeout(timer);deny(new Stop('error','검사 프로그램을 시작할 수 없습니다.'));});
    for(const stream of [proc.stdout,proc.stderr])stream.on('data',b=>{
      size+=b.length;if(size>2*1024*1024)stop();else if(stream===proc.stdout)out.push(b);
    });
    proc.on('close',(rc,signal)=>{
      clearTimeout(timer);
      if(stopped||signal||rc===null)return deny(new Stop('error','검사 시간 또는 출력 한도를 넘었습니다. 범위를 줄이세요.'));
      accept({rc,body:Buffer.concat(out).toString('utf8')});
    });
  });
}
function result(status,summary,ran=false,tests=0,files=[]){
  const text=summary.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').slice(0,1400);
  return {status,summary:text,ran,failed:status==='fail',signature:hash(status+'|'+text),tests,files:files.map(x=>cleanPath(x.rel))};
}

// Never pass through raw stdout, tracebacks, local variables, free-form exception
// messages or assertion strings. A tiny allow-list provides useful data safely.
function atom(v){
  if(v===undefined||v===null)return '';
  const x=String(v).trim();
  if(x.length>64||/[\r\n]/.test(x))return '[가림]';
  const scalar='(?:-?\\d{1,6}(?:\\.\\d{1,5})?|true|false|False|True|null|None)';
  if(new RegExp('^'+scalar+'$').test(x))return x;
  if(new RegExp('^\\[\\s*(?:'+scalar+'(?:\\s*,\\s*'+scalar+'){0,6})?\\s*\\]$').test(x))return x;
  return '[가림]';
}
function label(s){
  return typeof s==='string'&&/^[\p{L}_][\p{L}\p{N}_ -]{0,44}$/u.test(s)&&!sensitive.test(s)?s:'';
}
function values(actual,expected){
  return actual!==undefined&&expected!==undefined?' 실제 '+atom(actual)+' / 기대 '+atom(expected):'';
}
function locations(files,source,line){
  const file=files.find(t=>eq(t.path,source)||eq(t.rel,source.replaceAll('\\','/')));
  return (file?cleanPath(file.rel):files.length===1?cleanPath(files[0].rel):'선택된 테스트')+(file&&/^\d{1,7}$/.test(line)?'('+line+'행)':'');
}
async function qrun(root,sub,files,end){
  const r=await command(process.execPath,['--experimental-vm-modules','--disable-warning=ExperimentalWarning',qcheck,sub,...files.map(x=>x.rel),'--json'],root,end);
  let d;try{d=JSON.parse(r.body);}catch{problem('qcheck 응답을 확인하지 못했습니다.');}
  if(![0,1].includes(r.rc)||d.ok!==(r.rc===0)||d.command!==sub||d.files!==files.length)problem('qcheck 실행 환경 또는 지원되는 경로를 확인하세요.');
  const errors=(d.problems||[]).slice(0,5).map(p=>{
    const code=/^[A-Za-z_][\w.-]{0,40}$/.test(p.code)?p.code:'STATIC_ERROR';
    return locations(files,String(p.path||''),String(p.line||''))+' '+code;
  });
  if(!d.ok&&!errors.length)problem('검사 진단을 확인할 수 없습니다.');
  return {fail:!d.ok,count:sub==='test'?(d.runners||[]).length:0,info:errors.join(' / ')};
}
const testFailures=['AssertionError','TypeError','SyntaxError','NameError','ValueError','IndexError','ReferenceError','RangeError','ZeroDivisionError','KeyError','Error','RuntimeError','AttributeError'];
function nodeReport(r,files){
  const tap=r.body.replace(/\r/g,'');
  const field=k=>Number(tap.match(new RegExp('^# '+k+' (\\d+)$','m'))?.[1])||0;
  const count=field('pass')+field('fail');
  if(!count&&!r.rc)return {count:0,info:'Node 실행된 테스트 없음'};
  if(!r.rc&&field('fail')===0&&field('cancelled')===0)return {count};
  if(!field('fail')||field('cancelled')>0)problem('Node 검사가 정상 종료되지 않았습니다.');
  const lines=tap.split(/^not ok \d+ - /m).slice(1);
  const info=lines.slice(0,3).map(part=>{
    const extract=k=>new RegExp('^  '+k+': ([^\\n]+)','m').exec(part)?.[1];
    const exc=(extract('name')||'').replace(/['"]/g,'');
    const code=(extract('code')||'').replace(/['"]/g,'');
    if(/^(ERR_MODULE_NOT_FOUND|MODULE_NOT_FOUND|ERR_UNKNOWN_FILE_EXTENSION|ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|EACCES|EPERM|ENOENT)$/.test(code))problem('Node 테스트의 의존성·권한·실행 환경을 확인하세요.');
    const location=extract('location')?.match(/^['"]?(.+):(\d+):\d+['"]?$/);
    const file=(location?.[1]||'').replaceAll('\\\\','\\');
    const name=label(part.split('\n',1)[0]);
    return [locations(files,file,location?.[2]),name,testFailures.includes(exc)?exc:'NODE_TEST'].filter(Boolean).join(' ')+values(extract('actual'),extract('expected'));
  });
  return {count,fail:true,info:info.join(' / ')||'NODE_TEST'};
}
const pytestScript=String.raw`
import sys,os,json,pytest,re
sys.path.insert(0,os.getcwd())
def brief(value):
 if type(value) in (bool,int,float,type(None)): return repr(value)[:66]
 if type(value) in (tuple,list) and len(value)<=7 and all(type(x) in (bool,int,float,type(None)) for x in value): return repr(list(value))[:66]
 return '[hidden]'
class Recorder:
 def __init__(self):
  self.error=[];self.count=0;self.env=False;self.comparison=None;self.reason=''
 def pytest_runtest_setup(self,item):
  self.comparison=None;self.reason=''
 def pytest_assertrepr_compare(self,config,op,left,right):
  if op=='==': self.comparison=[brief(left),brief(right)]
 @pytest.hookimpl(hookwrapper=True)
 def pytest_runtest_makereport(self,item,call):
  result=yield
  if call.excinfo is not None: self.reason=call.excinfo.type.__name__
 def pytest_runtest_logreport(self,report):
  if report.when!='call':
   if report.failed:self.env=True
   return
  if report.skipped:return
  self.count+=1
  if report.failed:
   if self.reason in ['ImportError','ModuleNotFoundError','PermissionError','FileNotFoundError','ConnectionError','TimeoutError']:self.env=True
   if len(self.error)<3:
    f,i,n=report.location
    loc=getattr(report.longrepr,'reprcrash',None)
    args=re.search(r'^E\s+\+\s+where .{1,64}? = \w+\(([-., 0-9]{1,48})\)\s*$',report.longreprtext[:8192],re.M)
    self.error.append([str(f),getattr(loc,'lineno',(i or 0)+1),str(n).split('[')[0],self.reason,self.comparison,args.group(1) if args else None])
rec=Recorder()
code=pytest.main(['-q','--tb=short','--color=no','--no-header','--show-capture=no','--noconftest','--disable-plugin-autoload','-p','no:cacheprovider','-c',os.devnull,'--',*sys.argv[1:]],plugins=[rec])
print('Q4_RESULT '+json.dumps([int(code),rec.count,rec.env,rec.error],ensure_ascii=True),flush=True)
sys.exit(int(code))
`;
function pythonReport(r,files){
  let d;
  try{d=JSON.parse(r.body.trim().split(/\r?\n/).at(-1).replace(/^Q4_RESULT /,''));}catch{problem('pytest를 불러오지 못했습니다. 설치·가져오기 경로를 확인하세요.');}
  if(!Array.isArray(d)||r.rc!==d[0]||d[2]||![0,1,5].includes(r.rc)||!Number.isSafeInteger(d[1])||d[1]<0||!Array.isArray(d[3]))problem('pytest 수집·설정 오류입니다. 의존성·권한·fixture를 확인하세요.');
  if(r.rc===5||!d[1])return {count:0,info:'pytest 실행된 테스트 없음'};
  if(!r.rc)return {count:d[1]};
  if(!d[3].length)problem('pytest 오류 진단이 없습니다.');
  const info=d[3].slice(0,3).map(([path,line,n,exc,v,input])=>{
    const text=[locations(files,path,String(line)),label(n),testFailures.includes(exc)?exc:'PYTHON_TEST'].filter(Boolean).join(' ');
    return text+(input?' 입력 '+atom('['+input+']'):'')+(Array.isArray(v)?values(v[0],v[1]):'');
  });
  return {count:d[1],fail:true,info:info.join(' / ')};
}
async function execute(root,set,end){
  const done=[];
  const js=set.filter(f=>/\.[mc]?[jt]s$/i.test(f.rel)),py=set.filter(f=>f.ext==='.py'),java=set.filter(f=>f.ext==='.java');
  if(js.length){
    const r=await command(process.execPath,['--test','--test-isolation=none','--test-timeout=15000','--test-reporter=tap','--',...js.map(t=>t.path)],root,end);
    done.push(nodeReport(r,js));
  }
  if(py.length){
    checkStillSame(py);
    const r=await command(python,['-I','-B','-c',pytestScript,...py.map(f=>f.path)],root,end);
    done.push(pythonReport(r,py));
  }
  if(java.length){
    checkStillSame(java);
    const r=await qrun(root,'test',java,end);
    if(r.fail&&r.info&&!r.info.includes('JAVA_TEST'))problem('Java 테스트 컴파일에 실패했습니다.');
    done.push(r);
  }
  return done;
}
export async function verify(options={}){
  let ran=false,targets=[];
  try{
    if(!options||typeof options!=='object'||Array.isArray(options))block('검사 인자를 확인하세요.');
    const {cwd=process.cwd(),files=[],store=defaultStore,allowTests=true}=options;
    const end=Date.now()+26000;
    const s=scope(cwd,store);
    targets=filesFor(s.root,files,false);
    if(!targets.length&&files.length)return result('skipped','지원되는 변경 소스·설정 파일이 없습니다.');
    const approved=allowTests===true?activeTests(s):[];
    if(targets.some(a=>approved.some(b=>eq(a.path,b.path))))block('등록한 테스트 자체를 수정하는 작업에서는 자동 테스트를 보류합니다.');
    const registration=approved.length?hash(readFileSync(s.file)):null;
    const covered=targets.filter(f=>codeFiles.has(f.ext)),config=targets.filter(f=>configs.has(f.ext));
    const jobs=[['check',covered],['config',config]].filter(([,part])=>part.length>0);
    // Static-only independent groups may overlap; runtime test suites stay ordered.
    const settled=await Promise.allSettled(jobs.map(([tag,part])=>qrun(s.root,tag,part,end)));
    for(const outcome of settled)if(outcome.status==='rejected')throw outcome.reason;
    const runs=settled.map(x=>x.value);
    checkStillSame(targets);
    const bad=runs.filter(g=>g.fail);
    if(bad.length)return result('fail','정적 검사 실패. '+bad.map(t=>t.info).join(' / ')+'. 실행 테스트는 보류했습니다.',false,0,targets);
    const prefix=targets.length?'정적 검사 '+targets.length+'개 통과. ':'';
    if(allowTests!==true)return result(targets.length?'static':'blocked',prefix+'실행 테스트 비활성.',false,0,targets);
    if(!approved.length)return result(targets.length?'static':'skipped',prefix+'등록된 테스트가 없어 실행하지 않았습니다.',false,0,targets);
    function unchangedRegistration(){
      if(!plainPath(s.file,'file',true)||hash(readFileSync(s.file))!==registration)block('테스트 등록 상태가 변경되었습니다.');
    }
    unchangedRegistration();
    checkStillSame(approved);
    ran=true;
    const done=await execute(s.root,approved,end);
    unchangedRegistration();checkStillSame(approved);checkStillSame(targets);
    const total=done.reduce((n,v)=>n+v.count,0);
    if(done.some(t=>t.fail))return result('fail',prefix+'등록 테스트 실패. '+done.filter(t=>t.fail).map(t=>t.info).join(' / '),true,total,targets);
    if(done.some(t=>!t.count))return result('skipped',prefix+'선택한 테스트 중 실행되지 않은 묶음이 있습니다.',true,total,targets);
    return result('pass',prefix+'등록 테스트 '+total+'건 통과.',true,total,targets);
  }catch(e){
    return result(e instanceof Stop?e.status:'error',e instanceof Stop?e.message:'검사기 실행 환경과 입력 경로를 확인하세요.',ran,0,targets);
  }
}

function requireOwner(){
  if(!process.stdin.isTTY||!process.stdout.isTTY||!process.stderr.isTTY||
    ['Q4H_SESSION','QWEN_HOME','QWEN_CODE','QWEN4_GUFO_LOCAL_KEY'].some(k=>Object.hasOwn(process.env,k)))
    block('등록 변경은 Qwen Code 바깥의 대화형 PowerShell에서 직접 실행하세요.');
}
async function change(s,operation,args){
  requireOwner();
  const adding=operation==='register';
  if(adding&&!args.length||!adding&&args.length)block('등록할 테스트 파일을 명시하거나 clear만 실행하세요.');
  const files=adding?filesFor(s.root,args,true):[];
  const token=adding?'REGISTER':'CLEAR';
  const terminal=createInterface({input:process.stdin,output:process.stderr,terminal:true});
  let answer='';
  try{
    console.error('프로젝트',s.root);
    if(adding){
      console.error('기존 등록 목록을 교체합니다. 신뢰하는 테스트만 선택하세요. 해당 테스트와 불러오는 코드는 현재 계정 권한으로 실행됩니다.');
      console.error('Node 내장 테스트, 격리한 pytest, 기본 패키지 Java main을 지원합니다. 테스트 자체가 바뀌면 재등록해야 합니다.');
      for(const f of files)console.error('  '+f.rel);
    }else console.error('이 프로젝트의 자동 테스트 등록만 해제합니다.');
    answer=await terminal.question('확인하려면 '+token+' 입력 > ');
  }finally{terminal.close();}
  if(answer.trim()!==token)block('취소했습니다.');
  if(!adding){
    if(plainPath(s.file,'file',true)){rejectReparse([s.file]);unlinkSync(s.file);}
    return {ok:true,registered:[]};
  }
  checkStillSame(files);
  plainPath(s.dir,'dir',true);mkdirSync(s.dir,{recursive:true,mode:0o700});
  plainPath(s.dir,'dir');rejectReparse([s.dir,s.root]);
  if(plainPath(s.file,'file',true))rejectReparse([s.file]);
  const temp=join(s.dir,'.verify-'+randomUUID()+'.tmp');
  const obj={version:1,id:s.id,tests:files.map(({rel,sha})=>({rel,sha}))};
  writeFileSync(temp,JSON.stringify(obj),{flag:'wx',mode:0o600});
  renameSync(temp,s.file);
  return {ok:true,registered:activeTests(s).map(f=>f.rel)};
}
async function cli([cmd,...args]){
  if(cmd==='check'){
    const r=await verify({files:args});console.log(JSON.stringify(r));
    process.exitCode=r.failed?1:['error','blocked'].includes(r.status)?2:0;return;
  }
  if(cmd==='list'&&!args.length){
    console.log(JSON.stringify({registered:registeredTests().map(cleanPath)}));return;
  }
  if(['register','clear'].includes(cmd)){
    requireOwner();
    console.log(JSON.stringify(await change(scope(process.cwd(),defaultStore),cmd,args)));
    return;
  }
  block('사용법  verify.mjs register <테스트 파일...> | list | clear | check [변경 파일...]');
}
if(process.argv[1]&&eq(resolve(process.argv[1]),fileURLToPath(import.meta.url))){
  cli(process.argv.slice(2)).catch(e=>{
    console.error(e instanceof Stop?e.message:'테스트 등록 또는 확인을 마치지 못했습니다.');
    process.exitCode=2;
  });
}
