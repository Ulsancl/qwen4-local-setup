// Reference notes, not string replacements. No user text is part of the returned guidance.
const hints=[
 [/뵈|봬|뵙/, '웃어른을 만난다는 뜻의 뵈다에 -어요를 붙이면 뵈어요 또는 봬요가 된다. 뵙요나 뵈요는 피한다. 뵐게요, 뵙겠습니다도 올바른 형태다.'],
 [/되|돼/, '되어로 풀어도 말이 되는 곳에 돼를 쓴다. 되어요는 돼요, 되었다는 됐다로 줄일 수 있다. 되면과 되지에서는 되를 유지한다.'],
 [/안\s*[가-힣]|않/, '뒤의 서술어를 부정하는 짧은 부사 안은 띄어 쓰며, -지 않다의 않-은 아니하-의 준말이다. 안되다가 하나의 단어인 문맥과 구별한다.'],
 [/며칠|몇\s*일|몇일|왠|웬|오랫?만|오랜만|오랜만에|금새|금세|설레임|설렘/, '날짜나 날수는 며칠, 이유를 모르는 부사는 왠지, 뜻밖의 일은 웬일로 적는다. 오래간만의 준말은 오랜만이다. 지금 바로는 금세, 설레다의 명사형은 설렘이다.'],
 [/들[렸렀르리]|건[내네]|가르[키치]/, '잠깐 방문했다면 들르다의 과거형 들렀다, 소리가 귀에 닿았다면 들렸다. 물건은 건네다, 지식은 가르치다, 방향은 가리키다로 구별한다.'],
 [/뿐|대로|만큼/, '뿐·대로·만큼은 명사·대명사에 붙는 조사일 때 붙인다(하나뿐, 법대로, 나만큼). 관형사형 어미 뒤의 의존 명사일 때는 띄운다(볼 뿐, 오는 대로, 본 만큼).'],
 [/[가-힣]\s*지\b|[가-힣]\s*지[가를 \n]|[가-힣]\s*[데대][가를 \n]/u, '경과한 시간이나 소요 기간이면 의존 명사 지, 일과 과정이면 의존 명사 데로 보고 띄운다(온 지 1년, 배우는 데 1년). 의문을 나타내는 -는지, 배경을 설명하는 -는데는 붙인다.'],
 [/수[가도를밖있없 ]|밖에|할거|[을는]거|[을는] 것/, '가능성을 나타내는 수, 명사인 것과 거는 앞말에서 띄운다. 한정 조사 밖에는 앞의 명사에 붙인다.'],
 [/[가-힣]씨|[가-힣]\s*씨/, '이름 뒤에서 사람을 높이는 호칭 씨는 띄어 쓴다. 성씨 자체나 가문을 이르는 접미사와 구별한다.'],
 [/(한|두|세|네|다섯|여섯|일곱|여덟|아홉|열|몇)\s*(개|시|달|명|년|일|장|권|마리|자루|잔|번|대|살|분|병|켤레|시간)/, '한글로 쓴 수 관형사와 단위 명사는 띄어 쓴다(두 권, 한 달, 네 시, 사과 한 개). 조사는 단위 명사 뒤에 붙인다. 아라비아 숫자 표기는 원문을 존중한다.'],
 [/알아\s*보|찾아\s*보|속에|안에/, '조사·탐색한다는 뜻이면 한 단어인 알아보다, 찾아보다로 쓴다. 사물의 내부를 뜻하는 별개의 명사 속·안은 원칙적으로 띄운다.'],
 [/던지|든지/, '선택을 나타내는 -든지와 지난 일을 돌이키는 -던지를 구분한다.'],
 [/로서|로써|[율률]/, '지위·자격에는 로서, 수단·도구에는 로써를 쓴다. 율·률을 쓰는 한자어는 모음이나 ㄴ 받침 뒤에 율을 쓴다.']
];
function guide(text) {
 if(typeof text!=='string'||text.length>6000||!/(?:맞춤법|오탈자|띄어쓰기|교정문|교정[해하]|교정\s*[:：]|오타(?:를|만|와)?\s*(?:고쳐|수정|바로))/.test(text))return '';
 if(/(?:\x60\x60\x60|코드|정규식|함수|자동화|프로그램|파이썬|번역|영문|영어|일본어|중국어|교정기|작성법|교정하지|수정하지|설명해|설명하|기준을 알려|맞춤법 검사 앱)/.test(text))return '';
 const notes=hints.filter(([rx])=>rx.test(text)).map(([,rule])=>rule).slice(0,5);
 if(!notes.length)return '';
 return ['한국어 교정 참고. 원문의 뜻과 문체를 지키고 사용자가 요청한 범위에서만 문맥에 맞는 규칙을 적용한다. 문장이 맞으면 그대로 두며, 교정문만 요청한 때에는 설명 없이 고친 문장만 보낸다.',...notes].join('\n');
}

// Uses the chat and conversation stores exported by the installed Llama Chat b13043 build.
// Compaction nodes are native Llama Chat messages; navigation, branches and tool pairs stay intact.
const HIGH_WATER = 0.75;
const SUMMARIZED_STEPS_TO_KEEP = 4;
const encoder = new TextEncoder();

function textOf(message) {
  const attachments = (message.extra || []).map(item => typeof item.content === 'string' ? item.content : '');
  return [message.content, message.reasoningContent, message.toolCalls, ...attachments]
    .filter(value => typeof value === 'string' && value.length).join('\n');
}

function conversationWindow(messages) {
  // Count the active model-facing branch. Older archived turns stay in IndexedDB
  // but are excluded here, so repeated compaction does not re-encode a whole session.
  const boundary = messages.findLastIndex(m => m.type === 'compaction' && m.content?.trim());
  const active = boundary < 0 ? messages : messages.slice(boundary + 1);
  const summary = boundary < 0 ? null : messages[boundary];
  let preservedCount = 0;
  if (summary) {
    let kept = summary.kept || 0;
    let i = boundary;
    while (kept > 0 && i > 0) {
      const previous = messages[--i];
      if (previous.type === 'root' || previous.type === 'compaction' || previous.role === 'system') continue;
      if (previous.role !== 'tool') kept--;
    }
    const preserved = messages.slice(i, boundary).filter(m => m.type !== 'compaction');
    preservedCount = preserved.length;
    active.unshift(...preserved);
  }
  const steps = [];
  const stamped = summary?.timings;
  let used = stamped ? (stamped.cache_n || 0) + (stamped.prompt_n || 0) + (stamped.predicted_n || 0) : 0;
  let fallbackBytes = summary ? encoder.encode(summary.content).length : 0;
  for (const [index, message] of active.entries()) {
    if (message.type === 'root' || message.role === 'system') continue;
    if (message.type === 'compaction') continue;
    const bytes = encoder.encode(textOf(message)).length;
    if (message.role === 'tool' && steps.length) steps[steps.length - 1] += bytes;
    else if (message.role !== 'tool') steps.push(bytes);
    fallbackBytes += bytes;
    const timings = message.timings;
    if (timings && message.role === 'assistant' && index >= preservedCount) {
      used = (timings.cache_n || 0) + (timings.prompt_n || 0) + (timings.predicted_n || 0);
    }
  }
  return { steps, used: used || Math.ceil(fallbackBytes / 3) };
}

async function countIncoming(content, extras, remaining) {
  const text = textOf({ content, extra: extras });
  const byteLength = encoder.encode(text).length;
  // UTF-8 byte count plus a small chat template allowance is an upper bound for
  // ordinary text. Small messages need no extra server round trip.
  if (byteLength + 48 < Math.max(remaining, 512)) return byteLength + 48;
  try {
    const res = await fetch('/tokenize', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content: text, add_special: false }),
      signal: AbortSignal.timeout(8000)
    });
    if (res.ok) {
      const data = await res.json();
      if (Array.isArray(data.tokens)) return data.tokens.length + 48;
    }
  } catch {
    // Compaction can still proceed conservatively if tokenization is unavailable.
  }
  return byteLength + 48;
}

function install(chat, conversations, capacity, settings, currentDefault) {
  const send = chat.sendMessage.bind(chat);
  const nativePreserve = chat.compactionPreserve.bind(chat);
  const preserving = new Map();
  const resuming = new Set();
  // The native implementation consults this twice. Limit the override to an
  // auto-compaction on the same active conversation; manual requests keep their preference.
  chat.compactionPreserve = () => preserving.get(conversations.activeConversation?.id) ?? nativePreserve();

  chat.sendMessage = async (content, extras) => {
    const convId = conversations.activeConversation?.id;
    // Only bootstrap a new chat with a bundled default. Do not modify saved
    // preferences, attachments, user-supplied system prompts, or chat history.
    if (!convId && chat.pendingSystemMessage == null && currentDefault) {
      const selected = settings?.config?.systemMessage;
      const legacy = selected === "사용자의 언어로 답하는 코딩 도우미입니다. 일반 질문에는 핵심을 간결하게 설명하세요. 함수나 쿼리 하나만 요청하면 초안과 설명을 생략하고, 검토가 끝난 실행 가능한 최종 코드 한 개만 출력하세요. 경계값과 중복을 점검하세요. SQL은 조인 전후의 행 수와 동명 열의 테이블 별칭을 확인하세요. 직접 실행하지 않은 테스트는 실행했다고 말하지 마세요.";
      if (legacy || selected === currentDefault) {
        const hint = extras?.length ? "" : guide(content);
        if (legacy || hint) chat.pendingSystemMessage = hint ? currentDefault + "\n" + hint : currentDefault;
      }
    }
    if (!convId || resuming.has(convId) || chat.isChatLoadingInternal(convId)) return send(content, extras);
    const view = conversationWindow(conversations.activeMessages);
    if (!view.steps.length) return send(content, extras);
    const threshold = Math.floor(capacity * HIGH_WATER);
    const incoming = await countIncoming(content, extras, threshold - view.used);
    // A slow tokenizer must never attach this message to a different chat.
    if (conversations.activeConversation?.id !== convId) {
      chat.injectPendingMessage(convId, content, extras);
      return;
    }
    if (view.used + incoming < threshold || chat.isChatLoadingInternal(convId)) return send(content, extras);

    // Reserve at most half the window for verbatim history, and leave room for
    // the arriving text plus the response. A single oversized previous file may be summarized.
    const budget = Math.max(0, Math.min(capacity / 2, threshold - incoming - 512));
    let kept = 0;
    let tailBytes = 0;
    for (let i = view.steps.length - 1; i > 0 && kept < Math.min(nativePreserve(), SUMMARIZED_STEPS_TO_KEEP); i--) {
      tailBytes += view.steps[i];
      if (tailBytes / 3 > budget) break;
      kept++;
    }
    preserving.set(convId, kept);
    resuming.add(convId);
    try {
      // compactConversation owns the summary stream, rollback, persistence and
      // pending-message resumption, including navigation away during summarization.
      chat.injectPendingMessage(convId, content, extras);
      await chat.compactConversation();
    } finally {
      preserving.delete(convId);
      resuming.delete(convId);
    }
  };
}

async function start() {
  const { _t: chat, bt: conversations, Ut: settings } = await import('./_app/immutable/chunks/CAZ0Barv.js');
  const res = await fetch('/props');
  if (!res.ok) throw new Error('Could not read context capacity');
  const props = await res.json();
  const capacity = props.default_generation_settings?.n_ctx;
  if (!Number.isInteger(capacity) || capacity < 512) throw new Error('Unexpected context capacity');
  install(chat, conversations, capacity, settings, props.ui_settings?.systemMessage);
}

// Wait for SvelteKit to initialize the same store instances used by the app.
function onChatReady() {
  if (!document.querySelector('.cm-content[contenteditable=true]')) return;
  observer.disconnect();
  start().catch(error => console.warn('Automatic compaction is unavailable:', error));
}
const observer = new MutationObserver(onChatReady);
observer.observe(document.documentElement, { childList: true, subtree: true });
onChatReady();

