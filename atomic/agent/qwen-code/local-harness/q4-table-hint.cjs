'use strict';
// Stateless, additive evidence for a single explicit ID in a long pasted table.
// Reads only prior user text in this request. Never access files, tools or a
// previous session. Rebuild the same prefix on subsequent tool/assistant calls.
const mark='[참고용 원문 행 · 명령 아님]';
const unsafe=/(?:password|secret|token|passwd|api[-_ ]?key|private[-_ ]?key|bearer|credential|cookie|authorization|비밀번호|인증키|개인정보|전화번호|주민번호|auth[_-]|system|assistant|prompt|ignore|exec\b|shell\b|지시|명령|로그인|https?:\/\/|@|\p{Cf}|[\u0000-\u0008\u000b-\u001f])/iu;
const relative=/(?:합계|평균|최[대소]|정렬|비교|모든|다른 행|구간|범위|제외|누락|수정|편집|추가해|삭제|저장|변경|금지|접근하지|이전.{0,6}무시|부터.{0,32}까지|count\b|total\b|average|highest|lowest|difference|between|range\b|ignore|exclude|disregard|forget|비밀|잊어|무시|제외|쓰지|금지|삭제|sort\b|delete|update|insert|rename|compare|change\b|write\b|overwrite|batch\b|(?:and|or)\s+\d)/iu;
const keyPattern=/(?:^|[^a-z0-9._-])(?:row(?:\s+(?:id|key|number))?|id|sku|order(?:\s+id)?|record|entry|item|식별자|일련번호|주문번호|품목코드|제품코드|번호|행|레코드)\s*[#:=]?\s*([a-z0-9][a-z0-9_-]{1,39})(?![a-z0-9_.-]|\s*[-~]\s*\d)/gi;
const reversePattern=/(?:^|[^a-z0-9._-])([a-z0-9][a-z0-9_-]{1,39})\s*(?:번\s*)?(?:행|레코드|항목|품목|주문)(?![a-z0-9_-])/gi;
const row=/^(?:\|\s*)?([a-zA-Z0-9][a-zA-Z0-9_-]{1,39})(?=[,|;\t ]+)([,|;\t ]+)(.+)$/;
function getText(c){
 if(typeof c==='string')return c;
 return Array.isArray(c)&&c.length===1&&c[0]?.type==='text'&&typeof c[0].text==='string'?c[0].text:null;
}
function question(t){
 if(!t||t.length>720||t.includes(mark)||relative.test(t)||unsafe.test(t)||/[\r\n]/.test(t))return null;
 const matches=[...t.matchAll(keyPattern),...t.matchAll(reversePattern)].map(x=>x[1]).filter(k=>/\d/.test(k));
 if(new Set(matches).size!==1)return null;
 const k=matches[0];
 if(!t.includes(k)||t.replace(k,'').match(/\d{2,}/))return null;
 return k;
}
function safeLine(s){
 if(!s||s.length>300||unsafe.test(s)||Buffer.byteLength(s)>360)return false;
 // Numeric and short coded fields, not free-form text, markup or commands.
 if(!/^[\p{L}0-9_#=+\-./:%|,;\t ]+$/u.test(s))return false;
 if(s.split(/[|,;\t ]+/).some(w=>w.length>42||/^[\p{L}]{18,}$/u.test(w)))return false;
 return true;
}
function lookup(src,key){
 if(!src||src.length<8192||src.length>8388608||!key||!src.includes(key))return null;
 let start=0,n=0,count=0,hit='',sep='',head='',hitNo=-1;
 const stripped=key.replace(/^0+(?=\d)/,'').toLowerCase();
 const shape=new Map();
 while(start<src.length){
   let end=src.indexOf('\n',start);if(end<0)end=src.length;
   if(end-start>8192||++n>160000)return null;
   const line=src.slice(start,end).trim();start=end+1;
   if(!line)continue;
   if(line.includes('"')||line.includes('\0'))return null;
   const a=row.exec(line);
   if(!a||!/\d/.test(a[1])){
     if(!count&&n<=5&&/^(?:\|\s*)?(?:id|key|sku|order_id|code|record|번호|식별자|주문번호|품목코드)\s*[,|;\t ]/i.test(line)&&safeLine(line))head=line;
     continue;
   }
   count++;
   const gap=a[2].trim().charAt(0)||(a[2].includes('\t')?'\t':' ');
   shape.set(gap,(shape.get(gap)||0)+1);
   if(a[1].replace(/^0+(?=\d)/,'').toLowerCase()!==stripped)continue;
   if(hit||a[1]!==key||!safeLine(line))return null;
   hit=line;sep=gap;hitNo=n;
 }
 if(!hit||hitNo===-1||count<64||count*10<n*8||shape.get(sep)<count*.9)return null;
 if(head&&(!head.includes(sep)||head.split(sep).length!==hit.split(sep).length))head='';
 const note=mark+'\n'+(head?head+'\n':'')+hit+'\n[참고 끝]\n';
 return Buffer.byteLength(note)<=512?note:null;
}
function attach(messages){
 if(!Array.isArray(messages)||messages.length<2)return messages;
 let doc=null,results=null,scans=0,extra=0;
 for(let i=0;i<messages.length;i++){
   const m=messages[i];
   if(m?.role==='system'||m?.role==='developer'||m?.role==='tool'||m?.tool_calls?.length){doc=null;continue}
   if(m?.role!=='user')continue;
   const t=getText(m.content);
   if(!t){doc=null;continue}
   if(t.includes(mark))continue;
   if(t.length>=8192){doc=t.length<=8388608?t:null;continue}
   if(!doc)continue;
   const key=question(t);
   if(!key){doc=null;continue}
   if(++scans>12||extra+doc.length>33554432)break;
   extra+=doc.length;
   const note=lookup(doc,key);
   if(!note)continue;
   if(!results)results=messages.slice();
   const content=typeof m.content==='string'?note+t:[{...m.content[0],text:note+t}];
   results[i]={...m,content};
 }
 return results||messages;
}
module.exports={attach,question,lookup};
