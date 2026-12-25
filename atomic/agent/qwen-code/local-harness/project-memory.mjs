// Local project memory: rank existing user notes + hash-verified edit receipts.
// No embeddings, external requests, cross-project search or raw conversation storage.
import {fileFacts,redact,hashing,load} from './core.mjs';
const day=86400000;
const norm=s=>String(s||'').normalize('NFC').replace(/\\/g,'/').toLowerCase().replace(/\s+/g,' ').trim();
const ignore=new Set('test tests file files code js py ts json src check update modify fix data run local read project 함수 파일 코드 수정 변경 작업 개발 검토 테스트 설정 찾아 추가 해줘 확인 개선 내용 결과'.split(' '));
function terms(raw){
 const t=norm(raw).slice(0,12288),set=new Set();
 for(const word of (t.match(/[\p{L}\d_]+/gu)||[])){
  const root=word.replace(/([가-힣]{2,})(?:에서|으로|하고|은|는|이|가|을|를|의|도|에)$/u,'$1');
  if(root.length>=2&&!ignore.has(root)&&!/^\d+$/.test(root))set.add(root);
 }
 return set;
}
const pinned=s=>/항상|원칙|기본값|금지|반드시|절대|하지\s*마|하지\s*말|보안|규칙|\b(?:always|never|must|prefer|policy|security|default)\b/i.test(s);
function overlap(q,s){
 let points=0;
 for(const k of terms(s))if(q.has(k))points+=Math.min(9,k.length);
 return points;
}
const sig=x=>hashing(JSON.stringify([(x.paths||[]).map(f=>[f.file,f.hash]).sort(),x.status,x.repairs||0]));
export function editHistory(items,rec){
 const now=Date.now(),seen=new Set(),out=[];
 for(const x of [rec,...(items||[])]){
  if(!x||now-x.at>30*day||!x.paths?.length)continue;
  const id=sig(x);
  if(!seen.has(id))out.push(x);
  seen.add(id);
  if(out.length>=5)break;
 }
 return out;
}
export function memory(p,limit=1,question='',allowPaths=true){
 const memo=load(p.memory),now=Date.now(),full=limit>1;
 const keys=terms(question);
 const recent=x=>x&&Number.isFinite(x.at)&&x.at<=now&&now-x.at<30*day;
 const known=new Set(),notes=[];
 for(const x of (memo.notes||[]).filter(recent).slice(0,5)){
   const s=redact(x.label,240),id=norm(s);
   if(!id||known.has(id)||s.includes('[redacted]'))continue;
   known.add(id);
   notes.push({s,always:pinned(s),score:overlap(keys,s)});
 }
 const relevant=notes.filter(n=>n.always||n.score>0);
 const selected=full?notes:relevant.length?
    [...relevant.filter(n=>n.always),...relevant.filter(n=>!n.always).sort((a,b)=>b.score-a.score).slice(0,2)]:
    notes.slice(0,1);
 const chunks=selected.length?[('사용자 메모 (참고 자료) ')+selected.map(x=>x.s).join(' · ')]:[];
 if(allowPaths){
  const items=(memo.items||[]).filter(recent).slice(0,5)
    .map(x=>({x,paths:(x.paths||[]).slice(0,8).map(f=>({...f,score:overlap(keys,f.file)}))}));
  for(const rec of items)rec.score=Math.max(0,...rec.paths.map(p=>p.score));
  items.sort((a,b)=>b.score-a.score||b.x.at-a.x.at);
  const seen=new Set(),verified=new Map(),matches=[];
  for(const {x,paths,score} of items){
   const valid=[];
   for(const f of paths.sort((a,b)=>b.score-a.score)){
    if(!f?.file||!f.hash||f.hash==='missing'||seen.has(f.file)||!full&&score&&!f.score)continue;
    if(!verified.has(f.file))verified.set(f.file,fileFacts(p.root,f.file));
    const curr=verified.get(f.file);
    if(!curr||curr.large||curr.hash!==f.hash)continue;
    seen.add(f.file);valid.push(redact(f.file,90));
    if(!full&&valid.length>=3)break;
   }
   if(valid.length)matches.push(valid.join(', ')+' ('+redact(x.status,16)+')');
   if(matches.length>=limit)break;
  }
  if(matches.length)chunks.push('최근 변경 이력 (당시 검사 · 현재 통과를 보장하지 않음) '+matches.join(' / '));
 }
 return chunks.join('\n').slice(0,full?5000:1400);
}
