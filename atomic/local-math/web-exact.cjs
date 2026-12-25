'use strict';
// Explicit local formula command. No external service, files, dynamic code or history access.
const {requested}=require('./exact.cjs');
const {randomUUID}=require('node:crypto');
function parseLocalMath(q) {
 if(!q || !Array.isArray(q.messages) || (q.model && q.model!=='atomic-qwen4') ||
   (q.tools && (!Array.isArray(q.tools)||q.tools.length)) ||
   (q.tool_choice&&q.tool_choice!=='none'&&q.tool_choice!=='auto') ||
   q.response_format || q.functions || q.logprobs || q.grammar || q.continue_final_message || q.n>1 ||
   q.stop || q.json_schema || q.prediction) return null;
 const last=q.messages.at(-1);
 if(last?.role!=='user')return null;
 let src=last.content;
 if(Array.isArray(src)) {
   if(src.length!==1||src[0]?.type!=='text')return null;
   src=src[0].text;
 }
 return requested(src);
}
function serveCalc(res,q,answer) {
 const id='calc-'+randomUUID();
 const text=answer+'\n\n_로컬 계산기_';
 const common={id,model:'local-exact',created:Math.floor(Date.now()/1000)};
 const usage={prompt_tokens:0,completion_tokens:0,total_tokens:0};
 const headers={'Cache-Control':'no-store','X-Qwen-Local-Tool':'exact-calculator'};
 if(q.stream===true){
   res.writeHead(200,{...headers,'Content-Type':'text/event-stream; charset=utf-8'});
   const packet=(delta,finish=null)=>'data: '+JSON.stringify({...common,object:'chat.completion.chunk',choices:[{index:0,delta,finish_reason:finish}]})+'\n\n';
   let output=packet({role:'assistant',content:''})+packet({content:text})+packet({},'stop');
   if(q.stream_options?.include_usage)output+='data: '+JSON.stringify({...common,object:'chat.completion.chunk',choices:[],usage})+'\n\n';
   res.end(output+'data: [DONE]\n\n');
 }else{
   res.writeHead(200,{...headers,'Content-Type':'application/json; charset=utf-8'});
   res.end(JSON.stringify({...common,object:'chat.completion',choices:[{index:0,message:{role:'assistant',content:text},finish_reason:'stop'}],usage}));
 }
}
module.exports={parseLocalMath,serveCalc};
