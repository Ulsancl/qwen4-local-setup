'use strict';
// One local, read-only tool over MCP stdio. Request data is never executed or persisted.
const {exact}=require('./exact.cjs');
const tool={name:'exact_calc',title:'정확한 계산',description:'Exact arithmetic. Input a mathematical expression with + - * / ^ and parentheses. Decimals are exact. Functions: abs, sum, avg, median, min, max, gcd, lcm, choose(n,k), perm(n,k), days(YYYYMMDD,YYYYMMDD) for elapsed days, dateadd(YYYYMMDD,n), subsets(lo,hi,target,minGap) counts distinct subsets with that sum and minimum difference, paths(w,h,x1,y1,...) counts right/up paths from (0,0) to (w,h) excluding blocked coordinates. No code, text or digit separators.',inputSchema:{type:'object',properties:{expression:{type:'string',maxLength:512,description:'For example (157*9+33)/6, or choose(20,4)'}},required:['expression'],additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:false}};
const versions=['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const write=(body)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...body})+'\n');
function handle(line){
 let req;try{req=JSON.parse(line)}catch{return write({id:null,error:{code:-32700,message:'Invalid JSON'}})}
 if(!req||req.jsonrpc!=='2.0'||typeof req.method!=='string')return write({id:null,error:{code:-32600,message:'Invalid request'}});
 const {method,id,params}=req;
 if(id===undefined)return;
 const reply=result=>write({id,result});
 switch(method){
  case 'initialize':return reply({protocolVersion:versions.includes(params?.protocolVersion)?params.protocolVersion:versions[0],capabilities:{tools:{listChanged:false}},serverInfo:{name:'qwen-local-math',version:'1.0.0'}});
  case 'ping':return reply({});
  case 'tools/list':return reply({tools:[tool]});
  case 'tools/call': {
   if(params?.name!==tool.name)return write({id,error:{code:-32602,message:'Unknown tool'}});
   try{
    const args=params?.arguments;
    if(!args||Object.keys(args).length!==1||typeof args.expression!=='string')throw Error();
    return reply({content:[{type:'text',text:exact(args.expression)}],isError:false});
   }catch{return reply({content:[{type:'text',text:'Unsupported calculation. Use a bounded arithmetic expression with valid arguments.'}],isError:true})}
  }
  default:return write({id,error:{code:-32601,message:'Method not found'}});
 }
}
let buf='';process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{
 buf+=chunk;
 if(buf.length>262144){process.exitCode=2;process.stdin.destroy();return}
 let i;
 while((i=buf.indexOf('\n'))!==-1){const msg=buf.slice(0,i);buf=buf.slice(i+1);if(msg.trim())handle(msg)}
});
