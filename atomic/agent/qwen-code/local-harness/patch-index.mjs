import {hashing} from './core.mjs';

// A mark identifies one complete, unique source line. Never persist source or edit hints.
export function reviewable(row){
 return !!row?.text&&/\.(?:[mc]?[jt]sx?|pyi?|java|cs|go|cpp|rs|rb|kt|c|h)$/i.test(row.file)&&
   !/PRIVATE KEY|(?:api[_-]?key|password|passwd|secret|token|credential|authorization|cookie|인증키|비밀번호)["']?\s*[:=]|\bbearer\s+\S+/i.test(row.text);
}
function unique(lines,at){
 const line=lines[at-1];
 return !!line?.trim()&&lines.indexOf(line)===at-1&&lines.lastIndexOf(line)===at-1;
}
export function verifiedMark(lines,m){
 return Number.isSafeInteger(m?.at)&&m.at>0&&m.at<=lines.length&&
   unique(lines,m.at)&&hashing(lines[m.at-1])===m.digest;
}
function relocate(lines,m){
 if(verifiedMark(lines,m))return m.at;
 // Bound re-indexing work on repetitive generated files. Ambiguity discards the mark.
 let budget=4096;
 for(let i=0;i<lines.length;i++){
  if(lines[i].length!==m?.size)continue;
  if(--budget<0)break;
  if(hashing(lines[i])===m.digest)return unique(lines,i+1)?i+1:0;
 }
 return 0;
}
export function patchRecord(row,hint,previous){
 const record={file:row.file,hash:row.hash,marks:[]};
 if(!reviewable(row))return record;
 const text=row.text.replaceAll('\r\n','\n'),lines=text.split('\n');
 const add=at=>{
  const line=lines[at-1];
  if(at&&!record.marks.some(m=>m.at===at))record.marks.push({at,size:line.length,digest:hashing(line)});
 };
 if(previous?.file===row.file&&Array.isArray(previous.marks)){
  for(const m of previous.marks.slice(-4))add(relocate(lines,m));
 }
 if(typeof hint==='string'&&hint.length<=2*row.text.length){
  const needle=hint.replaceAll('\r\n','\n');
  const first=needle.search(/\S/),pos=first<0?-1:text.indexOf(needle);
  if(pos>=0&&text.lastIndexOf(needle)===pos){
   const at=text.slice(0,pos+first).split('\n').length;
   if(unique(lines,at))add(at);
  }
 }
 if(record.marks.length>4)record.marks.splice(1,1); // first surviving edit and most recent three
 return record;
}
