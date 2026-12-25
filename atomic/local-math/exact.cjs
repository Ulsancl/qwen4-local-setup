'use strict';
// Pure bounded arithmetic. No dynamic evaluation, files, network, subprocesses or persistence.
const aliases=new Map(Object.entries({합계:'sum',평균:'avg',중앙값:'median',최소:'min',최대:'max',절댓값:'abs',조합:'choose',순열:'perm',최대공약수:'gcd',최소공배수:'lcm',날짜차:'days',날짜더하기:'dateadd',부분집합:'subsets',격자경로:'paths',백분율:'percent'}));
const LIMIT=2048n, MAX=(1n<<LIMIT)-1n;
function requireValid(ok){if(!ok)throw new RangeError('Input not in the supported arithmetic grammar');}
const abs=n=>n<0n?-n:n;
const gcd=(a,b)=>{let x=abs(a),y=abs(b);while(y)[x,y]=[y,x%y];return x;};
function rat(n,d=1n){
 requireValid(d!==0n && abs(n)<=MAX && abs(d)<=MAX);
 if(d<0n){n=-n;d=-d;}
 const g=gcd(n,d);return {n:n/g,d:d/g};
}
const plus=(a,b)=>rat(a.n*b.d+b.n*a.d,a.d*b.d);
const minus=(a,b)=>rat(a.n*b.d-b.n*a.d,a.d*b.d);
const times=(a,b)=>rat(a.n*b.n,a.d*b.d);
const over=(a,b)=>rat(a.n*b.d,a.d*b.n);
const cmp=(a,b)=>Number((a.n*b.d>b.n*a.d)-(a.n*b.d<b.n*a.d));
function integer(x,lo=0,hi=512){
 requireValid(!!x&&x.d===1n&&x.n>=BigInt(lo)&&x.n<=BigInt(hi));return Number(x.n);
}
function decimal(s) {
 const [whole,dec='']=s.split('.');requireValid(whole.length+dec.length<=128);
 return rat(BigInt(whole+dec),10n**BigInt(dec.length));
}
function display(x) {
 if(x.d===1n)return String(x.n);
 let d=x.d;
 while(d%2n===0n)d/=2n;while(d%5n===0n)d/=5n;
 if(d!==1n)return x.n+'/'+x.d;
 const pos=abs(x.n);let rem=pos%x.d;
 let r=(x.n<0n?'-':'')+(pos/x.d)+'.';
 for(let k=0;rem!==0n;k++){
   if(k>=100)return x.n+'/'+x.d;
   rem*=10n;r+=String(rem/x.d);rem%=x.d;
 }
 return r;
}
function dateFrom(x){
 const digits=String(integer(x,10000101,99991231));
 const y=+digits.slice(0,4),m=+digits.slice(4,6),d=+digits.slice(6);
 const z=new Date(Date.UTC(y,m-1,d));
 requireValid(z.getUTCFullYear()===y&&z.getUTCMonth()===m-1&&z.getUTCDate()===d);
 return z;
}
function fn(name,v,fee) {
 const len=v.length;
 requireValid(len>0&&len<=100);
 if(name==='sum'||name==='avg') {
   const s=v.reduce(plus,rat(0n));return name==='sum'?s:over(s,rat(BigInt(len)));
 }
 if(name==='min'||name==='max'||name==='median'){
   const s=v.slice().sort(cmp),i=Math.floor(len/2);
   return name==='min'?s[0]:name==='max'?s[len-1]:len%2?s[i]:over(plus(s[i-1],s[i]),rat(2n));
 }
 if(name==='percent'&&len===2)return over(times(v[0],v[1]),rat(100n));
 if(name==='abs'&&len===1)return rat(abs(v[0].n),v[0].d);
 if(name==='choose'||name==='perm'){
   requireValid(len===2);
   const n=integer(v[0],0,1024),k=integer(v[1],0,n);
   fee(k);
   let a=1n;
   for(let j=0;j<k;j++){a*=BigInt(n-j);if(name==='choose')a/=BigInt(j+1);requireValid(a<=MAX);}
   return rat(a);
 }
 if(name==='gcd'||name==='lcm'){
   requireValid(len===2&&v.every(a=>a.d===1n));
   const [a,b]=v.map(t=>t.n),g=gcd(a,b);
   return rat(name==='gcd'?g:g===0n?0n:abs(a/g*b));
 }
 if(name==='days'&&len===2){
   return rat(BigInt((dateFrom(v[1])-dateFrom(v[0]))/86400000));
 }
 if(name==='dateadd'&&len===2) {
   const z=dateFrom(v[0]);z.setUTCDate(z.getUTCDate()+integer(v[1],-1000000,1000000));
   requireValid(z.getUTCFullYear()>=1000&&z.getUTCFullYear()<=9999);
   return rat(BigInt(z.toISOString().slice(0,10).replaceAll('-','')));
 }
 if(name==='subsets'&&len===4) {
   // Count subsets of [lo, hi] with a given sum and minimum gap.
   const lo=integer(v[0],1,10000),hi=integer(v[1],lo,lo+249);
   const target=integer(v[2],0,5000),gap=integer(v[3],1,250);
   const size=hi-lo+1;
   fee(size*(1+target));
   const dp=Array.from({length:size+1},()=>[1n]);
   for(let i=1;i<=size;i++){
     const value=lo+i-1;
     for(let t=1;t<=target;t++){
       dp[i][t]=(dp[i-1][t]??0n)+(t>=value?dp[Math.max(i-gap,0)][t-value]??0n:0n);
     }
   }
   return rat(dp[size][target]);
 }
 if(name==='paths'&&len>=2&&len%2===0){
   // Count monotonic grid walks from (0,0) to (w,h), avoiding blocked coordinates.
   const w=integer(v[0],0,500),h=integer(v[1],0,500);
   fee((w+1)*(h+1));
   const avoid=new Set();
   for(let i=2;i<len;i+=2)avoid.add(integer(v[i],0,w)*(h+1)+integer(v[i+1],0,h));
   const dp=Array(h+1).fill(0n);dp[0]=1n;
   for(let x=0;x<=w;x++)for(let y=0;y<=h;y++){
     if(avoid.has(x*(h+1)+y))dp[y]=0n; else if(y)dp[y]+=dp[y-1];
   }
   return rat(dp[h]);
 }
 throw Error('Unsupported function or argument count');
}
function exact(src){
 requireValid(typeof src==='string'&&src.trim().length>0&&src.length<=512);
 const s=src.replace(/[×·]/g,'*').replaceAll('÷','/').replaceAll('−','-').trim().toLowerCase();
 let steps=0,depth=0,budget=250000,k=0;
 function fee(n){budget-=n;requireValid(budget>=0);}
 function space(){while(k<s.length&&/\s/.test(s[k]))k++;}
 function take(t){space();if(s[k]!==t)return false;k++;return true;}
 function atom(){
  requireValid(++steps<=160&&++depth<=24);
  space();const rest=s.slice(k);
  const num=/^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)/.exec(rest);
  const id=/^(?:[a-z]+|[가-힣]+)/.exec(rest);
  let r;
  if(num){k+=num[0].length;r=decimal(num[0]);}
  else if(take('(')){r=expr();requireValid(take(')'));}
  else if(id){
   k+=id[0].length;requireValid(take('('));
   const args=[expr()];while(take(','))args.push(expr());requireValid(take(')'));
   r=fn(aliases.get(id[0])||id[0],args,fee);
  }else throw Error('Expected number or grouping');
  depth--;
  return r;
 }
 function unary(){
  requireValid(++depth<=24);
  let r;
  if(take('-'))r=minus(rat(0n),unary());
  else if(take('+'))r=unary();
  else {
    r=atom();
    if(take('^')){
      const p=integer(unary(),-128,128);
      requireValid(p!==0||r.n!==0n);
      const n=BigInt(Math.abs(p));let a=rat(1n),b=r;
      for(let e=n;e>0n;e>>=1n){if(e&1n)a=times(a,b);if(e>1n)b=times(b,b);}
      r=p<0?over(rat(1n),a):a;
    }
  }
  depth--;return r;
 }
 function term(){let n=unary();for(;;){if(take('*'))n=times(n,unary());else if(take('/'))n=over(n,unary());else break;}return n;}
 function expr(){let n=term();for(;;){if(take('+'))n=plus(n,term());else if(take('-'))n=minus(n,term());else break;}return n;}
 const result=expr();space();requireValid(k===s.length);return display(result);
}
function requested(src){
 if(typeof src!=='string'||src.length>530)return null;
 const m=/^(?:=|계산\s*[:：]|검산\s*[:：])\s*(.+)$/u.exec(src.trim());
 if(!m)return null;
 try{return exact(m[1])}catch{return null}
}
module.exports={exact,requested};
