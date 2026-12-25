// Pure projection for the Qwen Code OpenAI wire format. No reads, persisted file cache or tokenization requests.
// Costs are approximate, with additional weight for non-Latin characters. Changes are confined to tool messages.
import fast from './fast.cjs'
import {createHash} from 'node:crypto'
// Only a short already-emitted excerpt is memoized. Never retain the original text or persist it.
// Reuse deterministic previews inside one CLI session, including exact replay of an earlier turn. Include query terms, exact UTF-16 input and tool arguments.
const examples=new Map()
const TTL_MS=300000, MAX_ENTRIES=64, MAX_PREVIEW=8192, ENTRY_UNITS=96
// UTF-16 code units, including an allowance for the digest and metadata per entry.
// Retain no more than the original 24 full-length previews plus their allowances.
const CACHE_UNITS=24*(MAX_PREVIEW+ENTRY_UNITS)
let scope='',ttl=0,expiry
function clearMemo(){
  examples.clear()
  clearTimeout(expiry)
  expiry=undefined
  scope=''
  ttl=0
}
function memo(turn){
  const stamp=Date.now()
  if(!turn||turn!==scope||stamp>=ttl){
    clearMemo()
    if(!turn)return null
    scope=turn
    ttl=stamp+TTL_MS
    // Also drop idle turns. Hits never extend the expiry or keep the CLI alive.
    expiry=setTimeout(clearMemo,TTL_MS)
    expiry.unref()
  }
  return examples
}
function cacheKey(desc,terms,text){
 return createHash('sha256').update(JSON.stringify([desc.name,desc.key,terms]),'utf16le').update('\\0').update(text,'utf16le').digest('hex')
}
// Whole medium sources reduce round trips during edits. Keep grants as opaque
// call fingerprints, never the source. Replaying an older turn must not expand
// old previews, or shrink its previously complete reads when switching to review.
const FULL_FILE=16*1024, FULL_EXTRA=48*1024, grants=new Set()
let grantOwner
const codePath=/\.(?:[cm]?[jt]sx?|pyi?|go|rs|java|kt|kts|c|cc|cpp|cxx|h|hpp|cs|swift|rb|php|lua|sql|vue|svelte|css|scss|html?|ps1|sh|dart|scala|exs?|r)$/i
function allowSource(owner,id,desc,text,editing,remaining){
  if(text.length>FULL_FILE||text.length*3<=BUDGET)return 0
  const size=cost(text)
  if(size<=BUDGET||size>FULL_FILE)return 0
  const extra=size-BUDGET
  if(extra>remaining)return 0
  if(!owner)return editing?extra:0
  const key=createHash('sha256').update(JSON.stringify([id,desc.key]),'utf16le').update('\0').update(text,'utf16le').digest('hex')
  if(grants.has(key))return extra
  if(!editing)return 0
  if(grants.size>=512)grants.delete(grants.values().next().value)
  grants.add(key)
  return extra
}
const BUDGET = 4400
const MAX_CHARS = 1024 * 1024
const detailed = /(?:다시\s*(?:한\s*번\s*)?(?:읽|확인|보여|검색|조회|출력)|빠짐없이|전부\s*(?:읽|확인|보여|검색|조회|출력)|재(?:확인|조회|검색)|원문|전문을|생략\s*(?:없이|하지)|전체\s*(?:내용|파일|코드|출력|결과|본문|원본)|통째로|그대로\s*(?:출력|보여)|\b(?:verbatim|re-?read|read .{0,55}again|read again|read (?:it )?in full|full (?:source|file|text|output|contents?|results?)|entire (?:file|text|source|output)|all (?:lines|matches)|untruncated|without (?:truncation|omissions?))\b)/iu
const errors = /(?:^|\n)[\t ]*(?:\[(?:error|fail(?:ed|ure)?)\]|(?:err(?:or)?|eacces|enoent|eperm|eisdir|enotdir|\w{1,42}(?:Error|Exception)|failed|warning|fatal|exception|traceback|permission denied|access denied|not found|unable to|cannot read|could not|timed out|no such file|오류|경고|실패|권한 거부|접근 거부)(?:[ :(\[]|$))|Search did not complete:|<tool_use_error>|<system-reminder>|<system_reminder>|<tool_error>|\[(?:media attached|image attached)/im
const structured = /^\s*(?:[\[{]|data:|<\?xml|<!DOCTYPE|<svg\b)/i
const media = /\.(?:json[cl5]?|ndjson|jsonlines|pdf|jpg|jpeg|gif|png|bmp|webp|avif|svg|mp[34]|wav|m4a|zip|bin|exe|dll)$/i
const declaration = /^\s*(?:(?:export|default|async|pub|public|private|protected|static|abstract|final)\s+)*(?:function|class|interface|enum|def|fn|struct|impl|const|type|trait|namespace|let|var|module|record|func|async)\s+/u
const stop = new Set('the and for with this that here from find please read file files tool code show check fix edit function return search 함수 코드 파일 확인 부탁 오류 수정 내용 부분 파일을 해줘 주세요 문제 찾아 보여 구현'.split(' '))

function cost(text) {
  if(text.length>=512){
    try{const out=fast.current()?.cost(text);if(Number.isSafeInteger(out))return out}catch{}
  }
  let size = 0
  for (const ch of text) size += ch.charCodeAt(0) <= 127 ? 1 : 3
  return size
}
function userText(content) {
  if (typeof content === 'string') return content.length <= 4096 ? content : content.slice(0,2048)+'\n'+content.slice(-2048)
  if (Array.isArray(content)) return userText(content.filter(x => x?.type === 'text' && typeof x.text === 'string').map(x => userText(x.text)).join('\n'))
  return ''
}
function concepts(text) {
  const words = text.toLowerCase().match(/[a-z_][a-z\d_]{1,63}|[\p{L}]{2,64}/gu) || []
  return [...new Set(words.filter(x => !stop.has(x)))].slice(-20)
}
function priority(line, terms) {
  const text = line.toLowerCase()
  let score = declaration.test(line) ? 4 : 0
  for (const term of terms) if (text.includes(term)) score += term.length >= 4 ? 20 : 7
  return score
}
// Clip exceptionally long individual lines, never splitting surrogate pairs or suggesting a clipped line is complete.
function snippet(line, terms, budget = 690) {
  if (line.length <= budget / 3 || cost(line) <= budget) return line
  const lower = line.toLowerCase()
  const index = terms.map(t => lower.indexOf(t)).find(i => i >= 0) ?? 0
  let pos = Math.max(0, index - 75)
  if (pos && /[\uDC00-\uDFFF]/.test(line[pos])) pos--
  let result = pos ? '… ' : ''
  let used = cost(result)
  for (const ch of line.slice(pos)) {
    used += ch.charCodeAt(0) <= 127 ? 1 : 3
    if (used > budget - 32) return result + ' … [일부 생략]'
    result += ch
  }
  return result + ' [일부 생략]'
}

// The AST and declaration grammar stay in JavaScript. Matching and stable score ordering
// use the exact same weights as priority(). Any unsupported shape keeps the JS implementation.
function nativeRanks(lines, terms, source, additions) {
  if(lines.length<112||lines.length>50000)return null
  try{
    const core=fast.current()
    if(!core)return null
    const scores=core.score(source.toLowerCase(),terms)
    if(scores?.length!==lines.length)return null
    for(let i=0;i<lines.length;i++)scores[i]+=(declaration.test(lines[i])?4:0)+(additions?additions[i].score+1:0)
    return core.order(scores)
  }catch{return null}
}
// Prefer the contiguous body of one explicitly named symbol, in already-authorized
// tool output only. Never open another file or claim this heuristic is a parser.
function namedBlock(lines,terms,source) {
  if(!source||!terms.length)return []
  const wanted=new Set(terms.filter(t=>t.length>=3))
  const start=/^([ \t]*)(?:(?:export|default|async|pub|public|private|protected|static|abstract|final)\s+)*(?:def|class|function|func|fn|interface|struct|enum)\s+([a-zA-Z_][a-zA-Z_0-9]*)\b/
  let at=-1,indent
  for(let i=0;i<lines.length;i++){
    const m=start.exec(lines[i])
    if(!m||!wanted.has(m[2].toLowerCase()))continue
    if(at>=0)return [] // shadowed, overloaded or multiple targets
    at=i;indent=m[1]
  }
  if(at<0)return []
  const hits=[]
  if(at>0&&lines[at-1].startsWith(indent+'@'))hits.push(at-1)
  let units=0
  for(let i=at;i<lines.length&&i<at+42;i++){
    const line=lines[i]
    if(i>at&&line.trim()&&!line.startsWith(indent+' ')&&!line.startsWith(indent+'\t')){
      if(line.startsWith(indent+'}'))hits.push(i)
      break
    }
    units+=line.length+3
    if(units>1600)break
    hits.push(i)
  }
  return hits
}
function readPreview(text, terms, source) {
  const header = text.match(/^Showing lines (\d+)-(\d+) of (?:at least )?\d+ total lines\.\r?\n(?:\r?\n)?---\r?\n(?:\r?\n)?/i)
  if (!header && /^\s*Showing lines /i.test(text)) return
  const start = header ? Number(header[1]) : 1
  const body = text.slice(header?.[0].length ?? 0)
  if (structured.test(body) || !Number.isSafeInteger(start) || start < 1) return
  const lines = body.split(/\r?\n/)
  if (lines.length > 50000 || !Number.isSafeInteger(start + lines.length)) return
  if (header && !lines.at(-1) && Number(header[2]) === start + lines.length - 2) lines.pop()
  if (header && Number(header[2]) !== start + lines.length - 1) return

  const picked = new Map()
  const omitted = new Set()
  // Allow for the caption, navigation hint, grouping labels and eventual gaps.
  let left = BUDGET - 610 - cost(header?.[0] || '')
  function add(i) {
    if (i < 0 || i >= lines.length || picked.has(i) || left < 50 || picked.size >= 116) return
    const line = snippet(lines[i], terms)
    const need = cost(line) + 3 + (picked.has(i - 1) || picked.has(i + 1) ? 0 : 32)
    if (need > left) return
    left -= need
    if (line !== lines[i]) omitted.add(i)
    picked.set(i, line)
  }
  const scores = nativeRanks(lines,terms,body) ?? lines.map((s, i) => [i, priority(s, terms)]).filter(r => r[1])
    .sort((a,b) => b[1] - a[1] || a[0] - b[0]).map(x=>x[0])
  if (scores.length) add(scores[0])
  add(0)
  add(lines.length - 1)
  for (let i = 0; i < Math.min(6, scores.length); i++) {
    const center = scores[i]
    add(center); add(center + 1); add(center - 1)
  }
  for (const i of namedBlock(lines,terms,source))add(i)
  for (let n = 1; n < 10; n++) { add(n); add(lines.length - 1 - n) }
  for (const i of scores) { add(i); if (left < 50) break }
  for (let n = 1; n < Math.min(lines.length, 160) && left >= 50; n++) add(n)
  if (!picked.size || (picked.size === lines.length && !omitted.size)) return
  let first = 0
  while (picked.has(first) && !omitted.has(first)) first++
  const parts = []
  let end = -2
  for (const [i, line] of [...picked].sort((a,b) => a[0] - b[0])) {
    if (i !== end + 1) parts.push({from:start + i, lines:[]})
    parts.at(-1).lines.push(line)
    end = i
  }
  const groups = parts.map(g => '[L' + g.from + '–L' + (g.from + g.lines.length - 1) + ']\n' + g.lines.join('\n'))
  const requested = '[일부 발췌] 편집 전 필요한 범위는 같은 파일의 read_file로 다시 확인하세요. offset은 시작 줄 번호에서 1을 뺀 값입니다. 첫 생략 지점은 offset=' +
    (start + first - 1) + ', limit=' + (omitted.has(first) ? 1 : Math.min(60, lines.length-first)) + '.'
  const tail = body.endsWith('[truncated]') ? '\n[원 도구의 출력도 일부 잘렸습니다.]' : ''
  return (header?.[0] || '') + requested + '\n' + groups.join('\n…\n') + tail
}

function grepPreview(text, terms) {
  // Preserve reported count, paths and original line numbers, including Windows drive letters.
  const header = text.match(/^Found \d+ match(?:es)? for pattern [^\n]{0,500}:\r?\n---\r?\n/)
  const footer = text.match(/\r?\n---\r?\n\[\d+ lines? truncated\] \.\.\.\s*$/)
  const lines = text.slice(header?.[0].length || 0, text.length - (footer?.[0].length || 0)).split(/\r?\n/)
  if (lines.length > 50000) return
  const files = new Set()
  const ranked = []
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue
    const found = lines[i].match(/^(.{1,512}?):([1-9]\d{0,8}):(.*)$/)
    if (!found) return // Unknown warning, source format, partial line or result wrapper.
    const [,file,no,body] = found
    const first = !files.has(file)
    files.add(file)
    ranked.push({i, body, score:(first ? 12 : 0), line:file + ':' + no + ':' + snippet(body,terms,480)})
  }
  if (!ranked.length) return
  ranked[0].score += 6
  ranked.at(-1).score += 6
  let indices=null
  if(ranked.length>=160){
    const bodies=ranked.map(x=>x.body)
    indices=nativeRanks(bodies,terms,bodies.join('\n'),ranked)
  }
  if(!indices){
    for(const item of ranked)item.score+=priority(item.body,terms)
    ranked.sort((a,b) => b.score - a.score || a.i - b.i)
  }
  let left = BUDGET - 510 - cost(header?.[0] || '') - cost(footer?.[0] || '')
  const snippets = []
  for (let idx=0;idx<ranked.length;idx++) {
    const item=ranked[indices?indices[idx]:idx]
    const n = cost(item.line) + 1
    if (n <= left) { snippets.push(item); left -= n }
    if (left <= 0 || snippets.length >= 72) break
  }
  if (!snippets.length) return
  const intro = '[검색 결과 일부 · ' + snippets.length + '/' + ranked.length +
    '행] grep_search의 path 또는 glob을 좁히세요. 해당 줄은 read_file에서 offset=줄번호-1, limit=1로 확인할 수 있습니다.'
  return (header?.[0] || '') + intro + '\n' + snippets.sort((a,b) => a.i - b.i).map(x => x.line).join('\n') + (footer?.[0] || '')
}

function toolDescriptor(call) {
  if (call?.type != null && call.type !== 'function') return
  const name=call?.function?.name
  if (name !== 'read_file' && name !== 'grep_search') return
  let args = call.function.arguments
  if (typeof args === 'string') {
    if (args.length > 32768) return
    try { args = JSON.parse(args) } catch { return }
  }
  if (!args || typeof args !== 'object' || Array.isArray(args)) return
  const required = name === 'read_file' ? 'file_path' : 'pattern'
  if (typeof args[required] !== 'string' || !args[required].trim()) return
  if (name === 'read_file' && media.test(args.file_path)) return
  // Even requests explicitly selecting one very long line must be able to recover all text.
  if (args.limit != null || args.offset != null || args.pages != null) return
  const keys=Object.keys(args).sort()
  if (keys.some(k => !['file_path','path','pattern','glob','limit','offset','pages'].includes(k) ||
    (args[k]!=null && typeof args[k] !== 'string'))) return
  return {name, source:name==='read_file' && codePath.test(args.file_path)&&!/(?:^|[\\/])(?:dist|generated|vendor|node_modules|build)[\\/]|[.](?:min|bundle|generated|g|gen|pb)[.]/i.test(args.file_path), key:JSON.stringify([name, keys.map(k => [k,args[k]])])}
}
function getText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content) && content.length === 1 && content[0]?.type === 'text' && typeof content[0].text === 'string')
    return content[0].text
}
function applyText(m,text) {
  return {...m, content:typeof m.content === 'string' ? text : [{...m.content[0],text}]}
}
function mayTrim(m, text) {
  if (typeof text !== 'string' || text.length < 512 || text.length > MAX_CHARS) return false
  if (m.error || m.error_type || m.is_error || m.isError || (m.status && m.status !== 'success')) return false
  if (text.length > 65536 && /^\s*[A-Za-z0-9+/=]+\s*$/.test(text)) return false
  if (structured.test(text) || /^Showing lines [^\n]+\n(?:\r?\n)?---\r?\n\s*[[{]/.test(text) || errors.test(text) || /[\x00-\x08\x0b\x0c\x0e-\x1f]|\x1b\[|data:[\w/+.-]+;base64,/.test(text)) return false
  if (/^\s*"/.test(text)) {
    try { JSON.parse(text); return false } catch {}
  }
  return true
}

export function reduceContext({messages,turn,session,editing=false} = {}) {
  if(grantOwner!==session){grants.clear();grantOwner=session}
  const active=memo(session&&turn?session:turn)
  const stats={trimmed:0, charsSaved:0, duplicates:0}
  if (!Array.isArray(messages)) return {messages,stats}
  // Lookups see the entire previous pass. A new leading miss must not evict the
  // next hit before it is visited. Re-select from the current history on every pass.
  const planned=active ? new Map() : null
  let remaining=CACHE_UNITS
  function stage(key,value){
    const units=value.length+ENTRY_UNITS
    if(value.length>MAX_PREVIEW||units>remaining||planned.size>=MAX_ENTRIES||planned.has(key))return
    planned.set(key,value)
    remaining-=units
  }
  const recent = new Map()
  const pending = new Map()
  let terms=[], literal=false, epoch=0, extra=FULL_EXTRA
  const current=editing?messages.findLastIndex(m=>m?.role==='user'):-1
  let allow=false
  const projected=messages.map((m,index) => {
    if (m?.role === 'user' || m?.role === 'system' || m?.role === 'developer') {
      pending.clear(); recent.clear(); epoch++
      if (m.role === 'user') {
        allow=index===current
        extra=FULL_EXTRA
        const task = userText(m.content)
        terms = concepts(task)
        literal = detailed.test(task)
      }
      return m
    }
    if (m?.role === 'assistant') {
      pending.clear()
      const calls=m.tool_calls
      if (!Array.isArray(calls) || !calls.length) { epoch++; return m }
      const barrier = calls.some(call => !['read_file','grep_search','glob'].includes(call?.function?.name))
      if (barrier || literal || detailed.test(userText(m.content))) { epoch++; return m }
      for (const call of calls) {
        if (typeof call?.id !== 'string' || !call.id) continue
        pending.set(call.id,pending.has(call.id) ? undefined : toolDescriptor(call))
      }
      return m
    }
    if (m?.role !== 'tool' || typeof m.tool_call_id !== 'string') return m
    const desc=pending.get(m.tool_call_id)
    pending.delete(m.tool_call_id)
    if (!desc || (m.name && m.name !== desc.name)) return m
    const text=getText(m.content)
    const previous=recent.get(desc.key)
    let key;
    if(active&&!previous&&typeof text==='string'&&text.length>=24576&&text.length<=MAX_CHARS&&!m.error&&!m.error_type&&!m.is_error&&!m.isError&&(!m.status||m.status==='success')){
      key=cacheKey(desc,terms,text)
      const saved=active.get(key)
      if(saved){
        stage(key,saved)
        recent.set(desc.key,{epoch,text})
        stats.charsSaved+=text.length-saved.length
        stats.trimmed++
        return applyText(m,saved)
      }
    }
    if (!mayTrim(m,text)) { recent.set(desc.key,{epoch,text:null});return m }
    recent.set(desc.key,{epoch,text})
    if (previous && (previous.epoch !== epoch || previous.text !== text)) return m
    if(!previous&&desc.source&&(allow||grants.size)){
      const delta=allowSource(session,m.tool_call_id,desc,text,allow,extra)
      if(delta){ extra-=delta;return m }
    }
    let replacement
    if (previous) {
      if (desc.name === 'grep_search' && !grepPreview(text,terms)) return m
      const recover=desc.name === 'read_file' ? '동일한 파일을 read_file의 offset과 limit으로 범위를 지정해 읽을 수 있습니다.' : 'grep_search에서 path 또는 glob을 좁히거나 limit을 지정해 다시 요청할 수 있습니다.'
      replacement='[중복 생략] 같은 인수의 앞선 도구 결과와 내용이 일치합니다. '+recover
    } else if (text.length>BUDGET||cost(text)>BUDGET) {
      replacement = desc.name==='read_file' ? readPreview(text,terms,desc.source) : grepPreview(text,terms)
    }
    if (replacement && replacement.length < text.length) {
      if(key)stage(key,replacement)
      stats.charsSaved += text.length-replacement.length
      if (previous) stats.duplicates++
      else stats.trimmed++
      return applyText(m,replacement)
    }
    return m
  })
  if(active){
    // Discard stale entries before allocating any new copies. Existing hits are
    // already detached from the source. Preserve lone UTF-16 surrogates on misses.
    for(const key of active.keys())if(!planned.has(key))active.delete(key)
    for(const [key,value] of planned)if(!active.has(key)){
      active.set(key,Buffer.from(value,'utf16le').toString('utf16le'))
    }
  }
  return {messages:stats.charsSaved ? projected : messages,stats}
}
