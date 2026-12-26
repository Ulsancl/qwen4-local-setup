'use strict';

// Renderer only. Qwen Code accepts two lines, including wrapping in the OpenTUI footer.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const {execFile} = require('node:child_process');

const profiles = new Map([
  ['unbound-code-agent-r16-s025.gguf', '1차 저강도'],
  ['unbound-v13-code-agent-v2-r32.gguf', '2차 학습'],
  ['unbound-v13-code-agent-v3-main-r64.gguf', '3차 전체'],
  ['unbound-v13-code-agent-v3-focus-r64.gguf', '3차 집중']
]);
const baseFile = 'qwen4-35b-a3b-unbound-q8_0-00001-of-00002.gguf';
const unknown = '모델 미확인';

// Never read a saved profile as proof of what a running engine is using.
function identify(registry, props) {
  if (!Array.isArray(registry) || registry.some(r => !r || !Number.isFinite(r.scale) ||
      typeof r.path !== 'string')) return unknown;
  const active = registry.filter(r => r.scale !== 0);
  if (active.length > 1) return '혼합 어댑터';
  if (active.length) {
    const item = active[0];
    const label = profiles.get(path.win32.basename(item.path).toLowerCase());
    if (!label) return '기타 어댑터';
    return item.scale === 1 ? label : label + ' ×' + item.scale;
  }
  if (typeof props?.model_path === 'string') {
    return path.win32.basename(props.model_path).toLowerCase() === baseFile ? '원본' : unknown;
  }
  return unknown;
}

// Fixed loopback-only GET. No upstream, redirects, retry, auth or model control.
function query(route, timeout = 210) {
  return new Promise((resolve, reject) => {
    const max = route === '/props' ? 512 * 1024 : 24 * 1024;
    const req = http.get({hostname: '127.0.0.1', family: 4, port: 18086,
      path: route, agent: false}, res => {
      if (res.statusCode !== 200) {
        const error = new Error('unavailable');
        error.code = res.statusCode;
        res.destroy();
        reject(error);
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', chunk => {
        size += chunk.length;
        if (size > max) {
          reject(new Error('oversize'));
          res.destroy();
        } else chunks.push(chunk);
      });
      res.on('aborted', () => reject(new Error('aborted')));
      res.on('error', reject);
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
        catch (err) { reject(err); }
      });
    });
    const timer = setTimeout(() => req.destroy(new Error('timeout')), timeout);
    req.once('error', reject);
    req.once('close', () => clearTimeout(timer));
  });
}
async function liveLabel(get = query) {
  try {
    const registry = await get('/lora-adapters');
    const needBase = Array.isArray(registry) && registry.every(x => x?.scale === 0);
    return identify(registry, needBase ? await get('/props') : null);
  } catch (e) {
    if (e?.code === 'ECONNREFUSED') return '엔진 꺼짐';
    if (e?.code === 503) return '엔진 준비 중';
    return '엔진 미응답';
  }
}

function readProgress(env) {
  try {
    const home = env.Q4H_STORE || path.join(__dirname, 'state');
    const id = env.Q4H_SESSION;
    if (!home || !id || !/^[\w-]{8,80}$/.test(id) || !path.isAbsolute(home) ||
        /^[\\/]{2}/.test(home)) return {};
    const folder = path.join(home, 'sessions');
    const filename = path.join(folder, id + '.json');
    if (!fs.lstatSync(home).isDirectory() || !fs.lstatSync(folder).isDirectory()) return {};
    const st = fs.lstatSync(filename);
    if (!st.isFile() || st.nlink !== 1 || st.size > 200000) return {};
    const data = JSON.parse(fs.readFileSync(filename,'utf8').replace(/^\uFEFF/, ''));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

function originalMetrics(input, env = process.env, launch = execFile) {
  if (!env.LOCALAPPDATA || !path.isAbsolute(env.LOCALAPPDATA) || /^[\\/]{2}/.test(env.LOCALAPPDATA))
    return Promise.resolve('');
  const root = path.join(env.LOCALAPPDATA, 'AtomicChat-Qwen4', 'agent','qwen-code');
  const entry = path.join(root, 'gufo-status.cjs');
  // Don't activate the surrounding Qwen Code preload in this metering child.
  const childEnv = {LOCALAPPDATA: env.LOCALAPPDATA, QWEN_HOME: env.QWEN_HOME || path.join(root, 'state')};
  for (const k of ['SystemRoot','WINDIR','TEMP','TMP']) if (env[k]) childEnv[k] = env[k];
  return new Promise(resolve => {
    try {
      const p = launch(process.execPath, [entry], {cwd:root, windowsHide:true, shell:false,
        timeout:830, maxBuffer:8192, encoding:'utf8', env:childEnv},
        (err, data) => resolve(err ? '' : data));
      p.stdin.on('error', () => {});
      p.stdin.end(JSON.stringify(input));
    } catch { resolve(''); }
  });
}

// Keep the non-ANSI theme supplied by Qwen Code and reserve two cells per Hangul glyph.
function width(s) {
  let n = 0;
  for (const c of s) n += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60\u{1f300}-\u{1faff}]/u.test(c) ? 2 : 1;
  return n;
}
function sanitize(s, max) {
  if (typeof s !== 'string') return '';
  let out = '';
  for (const c of s.replace(/[^a-zA-Z0-9가-힣 ×·…%.,()|/:_+-]/g,' ').replace(/\s+/g,' ').trim()) {
    if (width(out + c) > max) return out.trimEnd() + '…';
    out += c;
  }
  return out;
}
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0;
function short(n) {
  return n >= 1e6 ? +(n/1e6).toFixed(1)+'M' : n >= 1000 ? +(n/1000).toFixed(1)+'k' : String(n);
}
const field = (full, small, priority=10) => ({full,small,priority});
function layout(items, max) {
  const rows = items.filter(Boolean);
  const chosen = rows.map(x=>x.small);
  for (const [keys, gap] of [[rows.map(x=>x.full), ' · '], [chosen,' · '], [chosen,'  ']]) {
    const line = keys.join(gap);
    if (width(line) <= max) return line;
  }
  const order = rows.map((q,i)=>i).sort((a,b)=>rows[a].priority-rows[b].priority || b-a);
  const text = () => chosen.filter(Boolean).join(' ');
  while (width(text()) > max && order.length) chosen[order.shift()] = '';
  return text();
}
const roles = {plan:'설계',code:'구현',review:'검토',verify:'검증',chat:'대화'};
const modes = {plan:'계획 전용',default:'일반 승인',yolo:'자동 승인',autoEdit:'편집 허용','auto-edit':'편집 허용'};
const tests = {none:'미실행',pass:'통과',fail:'실패',static:'정적 검사',skipped:'생략',blocked:'보류',error:'오류'};
const label = (obj, key) => typeof key==='string' && Object.hasOwn(obj,key) ? obj[key] : '';
function progressLine(model, s, max, now, env) {
  const role = label(roles, s.role);
  const phase = sanitize(s.phase,22);
  const stale = s.busy && count(s.updated) > 0 && now-s.updated > 600000;
  const live = stale ? '갱신 지연' : phase || (s.busy ? '진행 중' : '대기');
  const mode = label(modes,s.mode) || label(modes,env.Q4H_MODE);
  const state = label(tests,s.tests);
  const danger = ['fail','blocked','error'].includes(s.tests);
  const b=count(s.budget), t=count(s.toolCalls), r=count(s.repairs), a=count(s.apiRetries);
  const num=count(s.trimmed), delta=count(s.charsSaved);
  const showRole = role && !live.includes(role);
  const phaseText = showRole ? role+' / '+live : live;
  const compactSaved = delta >= 1000 ? Math.floor(delta / 1000)+'k자' : delta+'자';
  return layout([
    field('기본 '+model,model,100),
    env.Q4H_ADAPTER && field('요청 '+sanitize(env.Q4H_ADAPTER,12)+(Number.isInteger(s.adapterId)?' #'+s.adapterId:''),'요청 '+sanitize(env.Q4H_ADAPTER,12),99),
    mode && field(mode,mode==='자동 승인'?'YOLO':mode.replace(' 승인',''),75),
    field(phaseText,showRole ? role+'·'+sanitize(live,12) : sanitize(live,14),80),
    state && field(state==='정적 검사'?state:'테스트 '+state, state==='정적 검사'?'정적':('검사'+state),danger?91:53),
    (r || s.repairs===0) && field('수정 '+r+'회','수정'+r,r?78:12),
    (a || s.apiRetries===0) && field('API 재시도 '+a,'재시도'+a,a?74:11),
    env.Q4H_FIXED_HIGH==='1'||s.budget===null ? field('HIGH · 별도 상한 없음','HIGH',82) : (b || s.budget===0) && field('추론 '+b.toLocaleString('en-US'),'추론'+b,48),
    (t || s.toolCalls===0) && field('도구 '+t+'회','도구'+short(t),30),
    (num || delta) && field('축약 '+num+'건 · '+short(delta)+'자 절약',(delta?'-'+compactSaved:'축약'+num+'건'),27)
  ],max);
}
function metricsLine(raw, input, max, s={}, now=Date.now()) {
  const fields = [];
  const str = typeof raw === 'string' ? raw.trim() : '';
  for (const entry of str.split(/[|\r\n]+/)) {
    const v = sanitize(entry,100);
    if (!v) continue;
    if (/^(?:Last )?TPS /.test(v)) fields.push(field(v,v.replace('Last ','직전 ').replace('... (prefill)','입력 중'),98));
    else if (v.startsWith('R5 ')) fields.push(field(v,v,15));
    else if (v.startsWith('DFlash2 ')) fields.push(field(v,v.replace('DFlash2 ','DF'),26));
    else if (v.startsWith('TTFT ')) fields.push(field(v,v.replace('TTFT ','첫'),75));
    else if (v.startsWith('E2E ')) fields.push(field(v,v,28));
    else if (v.startsWith('Total ')) fields.push(field(v,'총'+(v.includes('--')?'--':short(count(Number(v.slice(6).replaceAll(',',''))))),17));
    else if(v.startsWith('Cache ')){
      const k=s.kv;
      if(k&&k.input>0&&k.cached>=0&&k.cached<=k.input&&k.fresh>=0&&now>=k.at&&now-k.at<900000&&!s.busy&&!s.interrupted){
        const hit=k.cached<k.input&&k.cached/k.input>=.9995?'>99.9%':(k.cached*100/k.input).toFixed(1)+'%';
        fields.push(field('직전 KV '+hit,'KV '+hit,88),field('신규 '+Number(k.fresh).toLocaleString('en-US'),'신규 '+short(k.fresh),69));
      }else fields.push(field(v,v.replace('Cache ','캐시'),61));
    }
    else if (v.startsWith('Ctx ')) fields.push(field(v,'문맥'+(v.match(/\(([^)]+%)\)/)?.[1] || '--'),95));
    else fields.push(field(v,sanitize(v,18),99));
  }
  if (!fields.length) {
    const pct=input?.context_window?.used_percentage;
    const value=Number.isFinite(pct)&&pct>=0?pct.toFixed(1)+'%':'--';
    fields.push(field('TPS --','TPS --',95),field('Cache --','캐시 --'),field('Ctx '+value,'문맥 '+value,90));
  }
  return layout(fields,max);
}
function render(input, s, model, raw, env=process.env, now=Date.now()) {
  const columns = Number(env.Q4H_COLUMNS || env.COLUMNS || process.stdout.columns);
  const max = Number.isInteger(columns) && columns>=28 ? Math.min(columns-6,180) : 74;
  return [progressLine(model,s,max,now,env),metricsLine(raw,input,max,s,now)].join('\n');
}
async function main(env=process.env) {
  const input=JSON.parse(fs.readFileSync(0,'utf8').replace(/^\uFEFF/,''));
  const readMeter=async()=>{
    // Use only the sibling, installed Qwen meter. Never load modules from the project.
    try{
      const home=path.resolve(__dirname,'..');
      const codeRoot=path.resolve(env.LOCALAPPDATA,'AtomicChat-Qwen4','agent','qwen-code');
      if(home.toLowerCase()===codeRoot.toLowerCase())return await require('../gufo-status.cjs').meter(input);
    }catch{}
    return originalMetrics(input,env);
  };
  const [model, raw]=await Promise.all([liveLabel(),readMeter()]);
  console.log(render(input,readProgress(env),model,raw,env));
}
if (require.main===module) main().catch(()=>console.log('모델 미확인 · 상태 대기\nTPS -- · Cache -- · Ctx --'));
module.exports={identify,query,liveLabel,readProgress,originalMetrics,width,render};
