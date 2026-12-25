const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");

const home = process.env.QWEN_HOME || path.join(__dirname, "state");
const logPath = path.resolve(__dirname, "../../gufo/state/server.err.log");

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch { return {}; }
}

function saveState(file, data) {
  const temp = file + "." + process.pid + ".tmp";
  try {
    fs.writeFileSync(temp, JSON.stringify(data), "utf8");
    fs.renameSync(temp, file);
  } catch {
    try { fs.unlinkSync(temp); } catch {}
  }
}

function sessionUsage(input, state) {
  const context = input.context_window || {};
  const models = Object.values(input.metrics?.models || {});
  const fallback = {
    input: context.total_input_tokens || 0,
    output: context.total_output_tokens || 0,
    cached: models.reduce((sum, m) => sum + (m.tokens?.cached || 0), 0),
  };
  const dir = path.join(home, "usage");
  try {
    const names = fs.readdirSync(dir).filter(n => /^token-usage-\d{4}-\d\d\.jsonl$/.test(n)).sort();
    const usage = state.usage?.recent ? state.usage : { input: 0, output: 0, cached: 0, offsets: {}, recent: [] };
    for (const name of names) {
      const file = path.join(dir, name);
      const start = usage.offsets[name] || 0;
      const size = fs.statSync(file).size;
      if (size < start) {
        delete state.usage;
        return sessionUsage(input, state);
      }
      if (size === start) continue;
      const fd = fs.openSync(file, "r");
      let buffer;
      try {
        buffer = Buffer.alloc(size - start);
        buffer = buffer.subarray(0, fs.readSync(fd, buffer, 0, buffer.length, start));
      } finally { fs.closeSync(fd); }
      const end = buffer.lastIndexOf(10) + 1;
      for (const line of buffer.toString("utf8", 0, end).split("\n")) {
        if (!line.includes(input.session_id)) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        if (row.sessionId !== input.session_id) continue;
        usage.input += row.inputTokens || 0;
        usage.output += row.outputTokens || 0;
        usage.cached += row.cachedTokens || 0;
        if (row.source === "main" && row.outputTokens > 0) {
          usage.latest = { input: row.inputTokens, output: row.outputTokens, model: row.model, thinking: row.thoughtsTokens, time: Date.parse(row.timestamp) };
          usage.recent.push(usage.latest);
          if (usage.recent.length > 5) usage.recent.shift();
        }
      }
      usage.offsets[name] = start + end;
    }
    state.usage = usage;
    if (usage.input + usage.output > 0) return usage;
  } catch {}
  return fallback;
}

// Scan newest complete HTTP records first. Keep at most one partial record across reads.
// Health polls and unrelated log messages never enter the returned data.
function* chatEvents(fs,file,limit=Infinity) {
 let fd;
 const mark=Buffer.from('method=POST path=/v1/chat/completions ');
 try{
   fd=fs.openSync(file,'r');
   let offset=fs.fstatSync(fd).size,spill=Buffer.alloc(0);
   const floor=Math.max(0,offset-limit);
   while(offset>floor){
     const n=Math.min(262144,offset-floor);
     offset-=n;
     const part=Buffer.allocUnsafe(n);
     if(fs.readSync(fd,part,0,n,offset)!==n)return;
     const data=spill.length?Buffer.concat([part,spill]):part;
     const first=offset===0?0:data.indexOf(10)+1;
     if(!first&&offset!==0){
       // A record larger than one block cannot be an ordinary completion summary.
       spill=Buffer.alloc(0);continue;
     }
     const last=data.lastIndexOf(10);
     let index=last;
     while(index>first){
       const at=data.lastIndexOf(mark,index-1);
       if(at<first)break;
       const from=data.lastIndexOf(10,at)+1,until=data.indexOf(10,at);
       if(until>=at&&until-from<=65536){
          const l=data.toString('utf8',from,until);
          if(l.includes('event=completed ')||l.includes('event=received '))yield l;
       }
       index=from;
     }
     spill=first<=65536?Buffer.from(data.subarray(0,first)):Buffer.alloc(0);
   }
 }finally{if(fd!==undefined)fs.closeSync(fd)}
}
function gufoLog(backfill,source=logPath) {
  const lines=[];
  try{
   for(const line of chatEvents(fs,source,backfill?134217728:49152)){
     lines.push(line);
     if(lines.length>=(backfill?1200:30))break;
   }
  }catch{}
  return lines;
}

function activeSlot() {
  return new Promise(resolve => {
    const req = http.get("http://127.0.0.1:18086/slots", {agent:false}, response => {
      let data = "";
      response.on("data", part => { data += part; });
      response.on("error", () => resolve(null));
      response.on("end", () => {
        try { resolve(JSON.parse(data).find(s => s.is_processing && s.model === "atomic-qwen4")); }
        catch { resolve(null); }
      });
    });
    req.setTimeout(500, () => req.destroy());
    req.on("error", () => resolve(null));
  });
}

function recentRates(lines, recent, previous) {
  const samples = [];
  const taken = new Set();
  for (const record of recent.slice().reverse()) {
    const saved = previous.find(item => item.time === record.time);
    if (saved && saved.tokens > 0 && saved.ttft >= 0 && saved.elapsed > 0) {
      samples.push(saved);
      taken.add(saved.request);
      continue;
    }
    let closest = 15000;
    let best;
    for (const line of lines) {
      if (!line.includes("event=completed") || !line.includes("status=200 ") ||
          !line.includes("outcome=completed ") || !line.includes(" prompt_tokens=" + record.input + " ") ||
          !line.includes(" generated_tokens=" + record.output + " ")) continue;
      const timestamp = Date.parse(line.slice(0, 19).replace(" ", "T") + "+09:00");
      const delta = Math.abs(timestamp - record.time);
      if (!(delta < closest)) continue;
      const fields = Object.fromEntries([...line.matchAll(/(\w+)=([^\s]+)/g)].map(m => [m[1], m[2]]));
      const request = timestamp + "-" + fields.request;
      if (taken.has(request) || !(Number(fields.decode_tps) > 0)) continue;
      // Gufo's draft counters also include tokens copied from the prompt.
      const proposed = Number(fields.draft_proposed) - Number(fields.lookup_proposed || 0);
      const accepted = Number(fields.draft_accepted) - Number(fields.lookup_accepted || 0);
      const hit = proposed > 0 && accepted >= 0 && accepted <= proposed ? 100 * accepted / proposed : null;
      best = { time: record.time, request, speed: Number(fields.decode_tps), hit,
        tokens: Number(fields.generated_tokens), ttft: Number(fields.ttft_ms),
        elapsed: Number(fields.duration_ms), cached: Number(fields.cached_tokens) };
      closest = delta;
    }
    if (best) {
      samples.push(best);
      taken.add(best.request);
    }
  }
  return samples;
}

function format(input, state, usage, slot, now) {
  const ctx = input.context_window || {};
  const limit = slot?.n_ctx || ctx.context_window_size || 1048576;
  let used = ctx.current_usage || 0;
  let label = state.last ? "Last TPS " + state.last.speed.toFixed(1) : "TPS --";
  const total = usage.input + usage.output;
  if (slot) {
    const decoded = slot.next_token?.[0]?.n_decoded || 0;
    const prev = state.sample;
    const duration = now - (prev?.time || 0);
    const task=slot.task_id??slot.id_task;
    const same = task!=null && prev?.task === task && duration < 5500 && decoded >= prev.count;
    label = decoded ? "TPS ..." : "TPS ... (prefill)";
    if (same && duration >= 350 && prev.count > 0) {
      const speed = (decoded - prev.count) * 1000 / duration;
      label = "TPS " + speed.toFixed(1);
    } else if (same && duration < 350 && prev.label) label = prev.label;
    if (!same || duration >= 350) state.sample = { task, time:now, count:decoded, label };
    if (slot.n_prompt_tokens > 0) used = slot.n_prompt_tokens + decoded;
  } else {
    delete state.sample;
    if (usage.latest) used = usage.latest.input + usage.latest.output;
    // Show a warning only for a completed turn on the configured local model.
    const last = usage.latest;
    if (last?.model === "atomic-qwen4" && Number.isFinite(last.thinking)) {
      const config = readJson(path.join(home,"settings.json"));
      const gen = config.modelProviders?.openai?.find(m => m.id === last.model)?.generationConfig;
      const cap = gen?.extra_body?.reasoning_budget_tokens;
      const max = gen?.samplingParams?.max_tokens;
      if (last.thinking > 0 && last.thinking === last.output) label += " | 최종 답변 없음";
      else if (max > 0 && last.output >= max) label += " | 출력 한도 도달";
      else if (cap > 0 && last.thinking === cap) label += " | 추론 한도 도달 · 검산 권장";
    }
  }
  const cached = usage.input ? (100 * usage.cached / usage.input).toFixed(1) + "%" : "--";
  const number = n => n.toLocaleString("en-US");
  const recent = state.rates || [];
  const valid = recent.filter(x => x.speed > 0 && x.tokens > 0);
  const r5 = valid.length === 5 ? (valid.reduce((n,x)=>n+x.tokens,0) / valid.reduce((n,x)=>n+x.tokens/x.speed,0)).toFixed(1) : "--";
  const first = !slot && Number.isFinite(state.last?.ttft) ? " | TTFT " + (state.last.ttft/1000).toFixed(2) + "s" : "";
  const effective = !slot && state.last?.elapsed > 0 && state.last?.tokens > 0 ?
    " | E2E " + (1000*state.last.tokens/state.last.elapsed).toFixed(1) : "";
  const hit = state.last?.hit == null ? "--" : state.last.hit.toFixed(1) + "%";
  return label + " | R5 " + r5 + " | DFlash2 " + hit + first + effective + "\n" +
    "Total " + number(total) + " | Cache " + cached + " | Ctx " + number(used) + "/" + number(limit) +
    " (" + (used * 100 / limit).toFixed(1) + "%)";
}

async function meter(data) {
  const input = {...data};
  if (!/^[\w-]{1,100}$/.test(input.session_id || "")) input.session_id = "no-session";
  const file = path.join(home,".meter-" + input.session_id + ".json");
  const state = readJson(file);
  const before = JSON.stringify(state);
  const usage = sessionUsage(input,state);
  const lost=(usage.recent||[]).some(item=>!(state.rates||[]).some(r=>r.time===item.time&&r.tokens>0));
  const retry=lost&&(!state.backfill||state.backfill.last!==usage.latest?.time||Date.now()-state.backfill.at>30000);
  const active = activeSlot();
  const lines = lost ? gufoLog(retry) : [];
  if(retry)state.backfill={at:Date.now(),last:usage.latest?.time};
  state.rates = recentRates(lines, usage.recent || [], state.rates || []);
  state.last = state.rates.find(row => row.time === usage.latest?.time) || null;
  const slot = await active;
  const output = format(input,state,usage,slot,Date.now());
  if (before !== JSON.stringify(state)) saveState(file,state);
  return output;
}
async function main(){console.log(await meter(JSON.parse(fs.readFileSync(0,'utf8'))));}
if (require.main === module) main().catch(() => console.log("TPS -- | Total -- | Cache -- | Ctx --"));
module.exports = {meter,format, sessionUsage, recentRates, gufoLog};
