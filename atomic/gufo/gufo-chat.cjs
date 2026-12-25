'use strict';

const http = require('node:http');
const documentLookup = require('./qwen-document-lookup.cjs');
const rowHints = require('../agent/qwen-code/local-harness/q4-table-hint.cjs');
const { parseLocalMath, serveCalc } = require('../local-math/web-exact.cjs');
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream');

const chatPort = 18082;
const backendPort = 18086;
const host = '127.0.0.1';
const root = path.resolve(__dirname, '..', 'ui');
const settingsPath = path.resolve(__dirname, '..', 'ui-settings.json');
const origins = new Set(['http://127.0.0.1:' + chatPort, 'http://localhost:' + chatPort]);
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.wasm': 'application/wasm',
};
const hopHeaders = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'transfer-encoding', 'upgrade']);
function headersOf(headers) {
  const drop = new Set([...hopHeaders, ...(headers.connection || '').toLowerCase().split(/\s*,\s*/)]);
  return Object.fromEntries(Object.entries(headers).filter(([key]) => !drop.has(key)));
}
function reply(res, status, body, type = 'text/plain; charset=utf-8') {
  if (res.destroyed) return;
  if (res.headersSent) { res.destroy(); return; }
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(body);
}
async function staticFile(req, res, filename) {
  let info;
  try { info = await fs.promises.stat(filename); }
  catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }
  if (!info.isFile()) return false;
  res.writeHead(200, {
    'content-type': mime[path.extname(filename).toLowerCase()] || 'application/octet-stream',
    'content-length': info.size, 'cache-control': filename.includes(path.sep + 'immutable' + path.sep)
      ? 'public, max-age=31536000, immutable' : 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  if (req.method === 'HEAD') res.end();
  else pipeline(fs.createReadStream(filename), res, () => {});
  return true;
}
// Gufo counts input, reasoning, tool calls and the visible answer in a single native window.
// Preserve zero-length token-count probes. Strip SDK fallbacks only on Qwen model generation.
function fullWindow(body){
 if(!body||typeof body!=='object'||Array.isArray(body)||body.n_predict===0||body.max_tokens===0||body.max_completion_tokens===0)return;
 const limits=['max_tokens','max_new_tokens','max_output_tokens','max_completion_tokens','n_predict','reasoning_budget_tokens','reasoning_budget','thinking_budget','thinking_budget_tokens','max_reasoning_tokens','max_thinking_tokens'];
 for(const k of limits)delete body[k];
 body.reasoning_effort='high';
 if(body.enable_thinking===false)body.enable_thinking=true;
 for(const name of ['chat_template_kwargs','extra_body']){
   if(!body[name]||typeof body[name]!=='object'||Array.isArray(body[name]))continue;
   const obj={...body[name]};
   for(const k of limits)delete obj[k];
   if('reasoning_effort' in obj)obj.reasoning_effort='high';
   if(obj.enable_thinking===false)obj.enable_thinking=true;
   body[name]=obj;
 }
}
async function forward(req, res, url) {
  const headers = headersOf(req.headers);
  headers.host = host + ':' + backendPort;
  let body;
  // Llama Chat omits the model name when its server advertises a single model.
  if (req.method === 'POST' && url.pathname === '/v1/chat/completions' &&
      (!headers['content-encoding'] || headers['content-encoding'] === 'identity')) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    body = Buffer.concat(chunks);
    try {
      const json = JSON.parse(body.toString('utf8'));
      // This loopback chat is the Qwen4 Center's fixed HIGH profile.
      if(json && typeof json==='object' && !Array.isArray(json) && (!json.model||json.model==='atomic-qwen4')){
        json.model='atomic-qwen4';
        fullWindow(json);
        if(json.n_predict!==0&&json.max_tokens!==0&&json.max_completion_tokens!==0&&!json.continue_final_message){
          const annotated=rowHints.attach(json.messages);
          if(annotated!==json.messages)json.messages=annotated;
        }
        body=Buffer.from(JSON.stringify(json));
      }
      // Only explicit formula requests from the browser are eligible. All other messages follow Gufo.
      if (req.headers.origin && origins.has(req.headers.origin)) {
        const value = parseLocalMath(json);
        if (value !== null) return serveCalc(res, json, value);
        // Opt-in paste-only lookup. No access to paths, other chats, web sites or shell commands.
        const selection = documentLookup.prepare(json);
        // The optional single-choice shortcut forces low effort. Keep the full HIGH request.
        if (selection && selection.kind!=='choice') {
          selection.body.model ??= "atomic-qwen4";
          fullWindow(selection.body);
          body = Buffer.from(JSON.stringify(selection.body));
          res.setHeader("X-Qwen-Lookup", selection.kind + "; lines=" + selection.selected + "/" + selection.total);
        }
      }
    } catch { /* The backend returns its own bad-request response for invalid JSON. */ }
    headers['content-length'] = body.length;
  }
  const props = url.pathname === '/props' && req.method === 'GET';
  if (props) headers['accept-encoding'] = 'identity';
  const upstream = http.request({
    hostname: host, port: backendPort, path: url.pathname + url.search, method: req.method, headers,
  }, async source => {
    try {
      if (props && source.statusCode === 200) {
        const parts = [];
        for await (const part of source) parts.push(part);
        const info = JSON.parse(Buffer.concat(parts).toString('utf8'));
        info.ui_settings = JSON.parse(await fs.promises.readFile(settingsPath, 'utf8'));
        reply(res, 200, JSON.stringify(info), 'application/json; charset=utf-8');
        return;
      }
      const responseHeaders = headersOf(source.headers);
      res.writeHead(source.statusCode, responseHeaders);
      if (/text\/event-stream/i.test(responseHeaders['content-type'] || '')) res.flushHeaders();
      pipeline(source, res, () => {});
    } catch { reply(res, 502, 'Could not read the local Gufo response or chat settings.'); }
  });
  upstream.on('error', () => reply(res, 502, 'The local Gufo server is unavailable.'));
  req.on('aborted', () => upstream.destroy());
  res.on('close', () => { if (!res.writableEnded) upstream.destroy(); });
  if (body) upstream.end(body);
  else req.pipe(upstream);
}

const server = http.createServer(async (req, res) => {
  try {
    if (!origins.has('http://' + req.headers.host) ||
        (req.headers.origin && !origins.has(req.headers.origin))) {
      reply(res, 403, 'Loopback chat origin required.'); return;
    }
    if (!req.url.startsWith('/') || req.url.startsWith('//')) { reply(res, 400, 'Invalid request path.'); return; }
    const url = new URL(req.url, 'http://' + host);
    const pathname = decodeURIComponent(url.pathname);
    if (/[\\:\x00]/.test(pathname) || pathname.split('/').includes('..')) {
      reply(res, 400, 'Invalid request path.'); return;
    }
    if (pathname === '/__gufo_chat__/status' && req.method === 'GET') {
      reply(res, 200, JSON.stringify({ name: 'atomic-qwen-gufo-chat', pid: process.pid, backendPort }), 'application/json');
      return;
    }
    if (pathname === '/tools' && req.method === 'GET') {
      // Gufo supplies inference. This chat profile has no native llama-server tools.
      reply(res, 200, '[]', 'application/json'); return;
    }
    const reading = req.method === 'GET' || req.method === 'HEAD';
    const navigation = reading && (req.headers.accept || '').includes('text/html');
    if (pathname === '/models' && navigation) {
      await staticFile(req, res, path.join(root, 'index.html')); return;
    }
    if (/^\/(?:v1|health|props|slots|models|tokenize|detokenize|apply-template|completion|completions|chat|embeddings|metrics)(?:\/|$)/.test(pathname)
        && !(navigation && pathname.startsWith('/chat/'))) {
      await forward(req, res, url); return;
    }
    const filename = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!reading || !filename.startsWith(root + path.sep)) { reply(res, 404, 'Not found.'); return; }
    if (await staticFile(req, res, filename)) return;
    if (navigation && /^\/(?:chat\/[^/]+|search|settings)\/?$/.test(pathname)) {
      // This static build uses relative bootstrap URLs. Restore its root before the client router starts.
      res.writeHead(302, { location: '/#' + pathname, 'cache-control': 'no-store' }); res.end(); return;
    }
    reply(res, 404, 'Not found.');
  } catch (error) {
    reply(res, error instanceof URIError ? 400 : 500, 'Could not handle this local chat request.');
  }
});
server.listen(chatPort, host);
