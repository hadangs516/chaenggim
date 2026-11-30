// ai.js — 생성형 AI 호출 계층
// 기본 엔진: 무료 공개 엔드포인트(Pollinations, OpenAI 호환 형식)
// 보조 엔진: 사용자가 넣은 OpenAI 키 (브라우저에서만 사용)

const FREE_ENDPOINT = 'https://text.pollinations.ai/openai';
const OPENAI_ENDPOINT = 'https://api.openai.com/v1/chat/completions';

export const PROMPT_VERSION = '2026-12-01.2';

const SYSTEM_PROMPT = `너는 한국의 학교·학원 공지문에서 "학생과 학부모가 실제로 챙겨야 할 것"만 구조화해 뽑는 추출기다.

규칙:
1. 원문에 없는 내용을 만들지 않는다. 추측한 값은 needs_check에 적는다.
2. 모든 항목에 원문 근거 문장을 그대로(한 글자도 바꾸지 않고) evidence에 넣는다.
3. date_text에는 원문 날짜 표현을 그대로 쓴다. 해석한 날짜는 date에 YYYY-MM-DD로 쓴다. 연도가 없으면 기준일 다음에 오는 가장 가까운 날로 본다.
4. 마감이 있는 것(제출·납부·신청·회신)은 deadline에 YYYY-MM-DD로 마감일을 넣는다. 마감이 없으면 null.
5. kind는 반드시 다음 중 하나: "제출", "일정", "준비물", "비용", "안내".
6. 준비물은 하나로 묶지 말고 품목별로 나눠 title에 품목을 쓴다. (예: "도시락", "멀미약")
7. 인사말, 감사 문구, 연락처, 일반 안내는 항목으로 만들지 않는다. 단 제출처·연락처가 행동에 필요하면 where에 넣는다.
8. 공지가 여러 개면 각 항목의 source에 어느 공지에서 나왔는지 첫 줄을 15자 이내로 적는다. 하나면 null.
9. 날짜와 요일이 서로 맞지 않거나(예: 12월 8일(월)인데 실제로는 화요일), 기준이 모호하면 needs_check에 적는다.
10. 출력은 아래 스키마의 JSON 객체 하나만. 설명, 인사말, 코드펜스 금지.

스키마:
{"summary":"공지 전체를 한 문장으로","items":[{"title":"챙길 일(24자 이내)","kind":"제출|일정|준비물|비용|안내","date":"YYYY-MM-DD|null","date_text":"원문 날짜 표현|null","time":"HH:MM|null","deadline":"YYYY-MM-DD|null","where":"제출처·장소|null","amount":"금액 표기|null","evidence":"원문 문장","source":"공지 구분|null"}],"needs_check":["사람이 확인해야 할 점"]}`;

function userPrompt(text, refISO) {
  const weekday = ['일', '월', '화', '수', '목', '금', '토'][new Date(refISO + 'T00:00:00').getDay()];
  return `기준일: ${refISO} (${weekday}) — 이 날짜를 "오늘"로 보고 상대 날짜를 해석해라.

[공지 원문]
${text}`;
}

export function buildMessages(text, refISO) {
  return [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userPrompt(text, refISO) }
  ];
}

export class AIError extends Error {
  constructor(code, message, detail) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

async function postJSON(url, body, headers, signal, timeoutMs = 70000) {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (signal) signal.addEventListener('abort', onAbort);
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    const text = await res.text();
    if (!res.ok) {
      const code = res.status === 429 ? 'BUSY'
        : res.status === 402 ? 'BUSY'
        : res.status === 401 || res.status === 403 ? 'AUTH'
        : 'HTTP';
      throw new AIError(code, `HTTP ${res.status}`, text.slice(0, 300));
    }
    return JSON.parse(text);
  } catch (e) {
    if (e.name === 'AbortError') throw new AIError('TIMEOUT', '요청 시간이 초과되었습니다.');
    if (e instanceof AIError) throw e;
    throw new AIError('NETWORK', '네트워크 오류', String(e));
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function pickContent(data) {
  const c = data?.choices?.[0]?.message?.content;
  if (typeof c === 'string') return c;
  throw new AIError('EMPTY', 'AI가 빈 응답을 보냈습니다.');
}

export function parseJSONLoose(text) {
  if (!text) throw new AIError('EMPTY', 'AI가 빈 응답을 보냈습니다.');
  let s = String(text).trim();
  s = s.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first > -1 && last > first) s = s.slice(first, last + 1);
  try {
    return JSON.parse(s);
  } catch (_) {
    // 흔한 손상 복구: 뒤에 붙은 쉼표, 잘린 괄호
    const repaired = s
      .replace(/,\s*([}\]])/g, '$1')
      .replace(/[\u0000-\u001f]+/g, ' ');
    try { return JSON.parse(repaired); } catch (_e) { /* 아래에서 재시도 */ }
    const closed = repaired + ']}'.slice(0, Math.max(0, 2 - (repaired.match(/[}\]]/g) || []).length));
    try { return JSON.parse(closed); } catch (_e2) {
      throw new AIError('PARSE', 'AI 응답을 JSON으로 읽지 못했습니다.', s.slice(0, 200));
    }
  }
}

/**
 * 공지를 분석한다.
 * @returns {Promise<{data:object, engine:string, model:string, ms:number}>}
 */
export async function analyze(text, { engine = 'auto', apiKey = '', refISO, signal, onStage } = {}) {
  const started = performance.now();
  const messages = buildMessages(text, refISO);

  if (engine === 'openai') {
    if (!apiKey) throw new AIError('AUTH', '설정에서 API 키를 먼저 입력해 주세요.');
    onStage?.(1);
    const data = await postJSON(OPENAI_ENDPOINT, {
      model: 'gpt-4o-mini',
      messages,
      temperature: 0.1,
      response_format: { type: 'json_object' }
    }, { Authorization: `Bearer ${apiKey}` }, signal);
    return { data: parseJSONLoose(pickContent(data)), engine: 'openai', model: 'gpt-4o-mini', ms: Math.round(performance.now() - started) };
  }

  onStage?.(1);
  const data = await postJSON(FREE_ENDPOINT, {
    model: 'openai-fast',
    messages,
    temperature: 0.1,
    response_format: { type: 'json_object' }
  }, {}, signal);
  return {
    data: parseJSONLoose(pickContent(data)),
    engine: 'ai',
    model: data?.model || 'openai-fast',
    ms: Math.round(performance.now() - started)
  };
}
