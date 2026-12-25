'use strict';
const path = require('node:path');
const readline = require('node:readline');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const run = promisify(execFile);
const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const script = path.join(__dirname, 'desktop.ps1');
const windowId = { type: 'string', minLength: 1, maxLength: 1024, description: 'Opaque windowId from list_windows.' };
const controlId = { type: 'string', minLength: 1, maxLength: 4096, description: 'Opaque controlId returned for this exact window.' };
const tool = (name, description, properties, readOnly, optional = []) => ({
  name, description, inputSchema: { type: 'object', properties, required: Object.keys(properties).filter(key => !optional.includes(key)), additionalProperties: false },
  annotations: { readOnlyHint: readOnly, openWorldHint: false }
});
const tools = [
  tool('list_windows', 'List visible local Windows applications and their opaque window IDs.', {}, true),
  tool('list_controls', 'Inspect accessible controls in a specific visible window. Returns control IDs, available actions and nextOffset for pagination.', { windowId, offset: {type:'integer', minimum:0, maximum:511} }, true, ['offset']),
  tool('launch', 'Open a local interactive Windows application.', { app: { type:'string', enum:['notepad','calculator','explorer'] } }, false),
  tool('focus', 'Bring the specified existing window to the foreground.', { windowId }, false),
  tool('read_text', 'Read the accessible text of the selected control.', { windowId, controlId }, true),
  tool('set_text', 'Set the text of an accessible editable control.', { windowId, controlId, text: { type:'string', maxLength:6000 } }, false),
  tool('invoke', 'Activate the indicated accessible button or command.', { windowId, controlId }, false)
];
const byName = new Map(tools.map(t=>[t.name,t]));
function checkArgs(schema, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Expected an object.');
  if (Object.keys(args).some(key=>!Object.hasOwn(schema.properties,key))) throw Error('Unexpected argument.');
  for (const [key,r] of Object.entries(schema.properties)) {
    const v = args[key];
    if (v === undefined && !schema.required.includes(key)) continue;
    if (r.type === 'integer') {
      if (!Number.isInteger(v) || v < r.minimum || v > r.maximum) throw Error('Invalid field: '+key);
      continue;
    }
    if (typeof v !== 'string' || v.length < (r.minLength ?? 0) || v.length > (r.maxLength ?? 10000) || (r.enum && !r.enum.includes(v))) throw Error('Invalid field: '+key);
  }
}
async function callTool(params) {
  const t = byName.get(params?.name);
  if (!t) throw Error('Unknown desktop action');
  const args = params.arguments || {};
  checkArgs(t.inputSchema, args);
  const encoded = Buffer.from(JSON.stringify({ action: t.name, ...args }), 'utf8').toString('base64');
  if (encoded.length > 30000) throw Error('Text is too large for a single Windows action.');
  let stdout;
  try { ({ stdout } = await run(powershell,['-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script,'-RequestBase64',encoded],{ windowsHide:true,encoding:'utf8',timeout:25000,maxBuffer:1024*1024 })); }
  catch (error) { stdout = error.stdout; if(!stdout?.trim()) throw Error(error.killed?'Desktop operation timed out.': 'Desktop helper failed.'); }
  const result = JSON.parse(stdout.replace(/^\uFEFF/,'').trim());
  return { content:[{ type:'text',text:JSON.stringify(result) }], isError:result.ok!==true };
}
const send = obj => process.stdout.write(JSON.stringify(obj)+'\n');
const versions = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
async function handle(msg) {
  if (!msg || msg.jsonrpc!=='2.0' || msg.id===undefined) return;
  const out={jsonrpc:'2.0',id:msg.id};
  try {
    switch(msg.method) {
      case 'initialize':
        out.result={protocolVersion:versions.includes(msg.params?.protocolVersion)?msg.params.protocolVersion:versions[0],capabilities:{tools:{}},serverInfo:{name:'qwen-local-windows',version:'1.0.0'}}; break;
      case 'ping': out.result={}; break;
      case 'tools/list': out.result={tools}; break;
      case 'tools/call':
        try {out.result=await callTool(msg.params);} catch(error){out.result={content:[{type:'text',text:error.message}],isError:true};} break;
      default: out.error={code:-32601,message:'Method not found'};
    }
  } catch(error){out.error={code:-32603,message:error.message};}
  send(out);
}
const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
let pending=Promise.resolve();
lines.on('line',line=>{
  if(!line.trim())return;
  pending=pending.then(async()=>{let msg;try{msg=JSON.parse(line);}catch{send({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});return;}await handle(msg);}).catch(()=>{});
});