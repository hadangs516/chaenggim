// extract.js — AI 결과 정규화 + 검증 + 규칙 기반 대체 분석
// AI가 뽑은 값을 그대로 보여주지 않고, 날짜 해석·원문 대조·요일 검증을 거친다.

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const KIND_SET = new Set(['제출', '일정', '준비물', '비용', '안내']);

export const pad = (n) => String(n).padStart(2, '0');
export const toISO = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
export const isValidISO = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
export const weekdayOf = (iso) => WEEK[new Date(iso + 'T00:00:00').getDay()];
export const formatKDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${m}월 ${d}일(${weekdayOf(iso)})`;
};
export const todayISO = (d = new Date()) => toISO(d.getFullYear(), d.getMonth() + 1, d.getDate());

export function ddayFrom(iso, refISO) {
  const a = Date.parse(iso + 'T00:00:00');
  const b = Date.parse(refISO + 'T00:00:00');
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((a - b) / 86400000);
}

/** 주어진 연/월/일 중 기준일과 가장 가까운 '다음' 날짜를 고른다 (연도 생략 대응) */
function resolveMonthDay(month, day, refISO) {
  const ref = new Date(refISO + 'T00:00:00');
  const refY = ref.getFullYear();
  const candidates = [refY - 1, refY, refY + 1].map((y) => ({ y, iso: toISO(y, month, day) }))
    .filter((c) => {
      const dt = new Date(c.iso + 'T00:00:00');
      return dt.getMonth() + 1 === month && dt.getDate() === day; // 2월 30일 같은 값 제거
    });
  if (!candidates.length) return null;
  const refTime = ref.getTime();
  const future = candidates.filter((c) => Date.parse(c.iso + 'T00:00:00') >= refTime - 86400000 * 3);
  const pick = future.length ? future[0] : candidates[candidates.length - 1];
  return pick.iso;
}

/** 한국어 날짜 표현 → YYYY-MM-DD (실패 시 null) */
export function parseKoreanDate(text, refISO) {
  if (!text) return null;
  const s = String(text);

  // 2026-12-11 / 2026.12.11 / 2026년 12월 11일
  let m = s.match(/(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  if (m) {
    const iso = toISO(+m[1], +m[2], +m[3]);
    if (isValidISO(iso)) return iso;
  }
  // 12월 11일
  m = s.match(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/);
  if (m) return resolveMonthDay(+m[1], +m[2], refISO);
  // 12/11, 12.11 (요일 표기 있으면 더 신뢰)
  m = s.match(/(?<!\d)(\d{1,2})\s*[\/.]\s*(\d{1,2})(?!\d)/);
  if (m && +m[1] >= 1 && +m[1] <= 12 && +m[2] >= 1 && +m[2] <= 31) return resolveMonthDay(+m[1], +m[2], refISO);

  // 상대 표현
  const ref = new Date(refISO + 'T00:00:00');
  const addDays = (n) => { const d = new Date(ref); d.setDate(d.getDate() + n); return todayISO(d); };
  if (/오늘/.test(s)) return refISO;
  if (/내일/.test(s)) return addDays(1);
  if (/모레/.test(s)) return addDays(2);

  const wdMatch = s.match(/(이번|다음|담|이번\s*주|다음\s*주)\s*주?\s*([일월화수목금토])요일/);
  if (wdMatch) {
    const target = WEEK.indexOf(wdMatch[2]);
    const cur = ref.getDay();
    const base = /다음/.test(wdMatch[1]) ? 7 : 0;
    let diff = (target - cur + 7) % 7;
    if (base === 0 && diff === 0 && /이번/.test(wdMatch[1])) diff = 0;
    return addDays(base + (diff === 0 && base === 0 && /다음/.test(wdMatch[1]) ? 7 : diff));
  }
  const bare = s.match(/([일월화수목금토])요일/);
  if (bare) {
    const target = WEEK.indexOf(bare[1]);
    const diff = (target - ref.getDay() + 7) % 7;
    return addDays(diff);
  };
  return null;
}

const norm = (s) => String(s || '').replace(/[\s\u00a0·•\-–—>▶◾▪◦~`'"“”‘’(),，.。:;!?\[\]{}]/g, '').toLowerCase();

/** 근거 문장이 원문에 실제로 있는지 확인 */
export function verifyEvidence(evidence, source) {
  const ev = norm(evidence);
  const src = norm(source);
  if (!ev) return { level: 'none', label: '근거 없음' };
  if (ev.length < 6) return { level: 'partial', label: '근거 짧음' };
  if (src.includes(ev)) return { level: 'exact', label: '원문 일치' };
  // 어절 단위 겹침
  const tokens = String(evidence).split(/\s+/).filter((t) => t.length > 1);
  if (!tokens.length) return { level: 'none', label: '근거 없음' };
  const hit = tokens.filter((t) => src.includes(norm(t))).length;
  const ratio = hit / tokens.length;
  if (ratio >= 0.6) return { level: 'partial', label: '일부 일치' };
  return { level: 'none', label: '원문에 없음' };
}

/** 문맥상 위험한 추측(존재하지 않는 날짜, 지난 날짜)을 표시 */
function dateWarnings(item, source, refISO) {
  const warn = [];
  const dt = ddayFrom(item.date, refISO);
  if (item.date && dt !== null && dt < -1) warn.push(`이미 지난 날짜로 보입니다 (${item.date})`);
  const dateText = item.dateText || item.date_text;
  if (dateText) {
    const w = dateText.match(/\(([일월화수목금토])\)|([일월화수목금토])요일/);
    const wd = w ? (w[1] || w[2]) : null;
    if (wd && item.date && weekdayOf(item.date) !== wd) {
      warn.push(`원문은 ${wd}요일인데 계산된 날짜(${item.date})는 ${weekdayOf(item.date)}요일입니다`);
    }
  }
  return warn;
}

function pickKind(k) {
  const v = String(k || '').trim();
  if (KIND_SET.has(v)) return v;
  if (/준비|지참|가져/.test(v)) return '준비물';
  if (/제출|서류|신청/.test(v)) return '제출';
  if (/비용|금액|납부/.test(v)) return '비용';
  if (/일정|행사|시험/.test(v)) return '일정';
  return '안내';
}

function cleanTitle(t, fallback) {
  let s = String(t || '').replace(/^[-–·•▶◾\s]+/, '').replace(/\s+/g, ' ').trim();
  if (!s) s = fallback || '확인할 일';
  return s.length > 30 ? s.slice(0, 28).trim() + '…' : s;
}

/** 괄호를 안쪽부터 반복해서 걷어낸다 (중첩 괄호 대응) */
function stripParens(s) {
  let prev;
  let out = s;
  do { prev = out; out = out.replace(/\([^()]*\)/g, ' '); } while (out !== prev);
  return out.replace(/\s+/g, ' ').trim();
}

/** 규칙 모드용 제목: 괄호·불릿·꼬리 조사 정리, '라벨: 내용' 형태를 사람이 읽는 말로 */
function ruleTitle(line) {
  let s = stripParens(String(line).replace(/^[-–·•▶◾\d.\s]+/, ''))
    .replace(/(까지|까지는|부터|이내)\s*$/, '')
    .replace(/[.。]\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const m = s.match(/^(제출|준비물|지참|참가비|수강료|납부|일시|복장|기타|문의|장소|대상|범위)\s*[:：]\s*(.+)$/);
  if (m) {
    const label = m[1];
    const body = m[2].replace(/(까지|이내)\s*$/, '').trim();
    if (/참가비|수강료|납부/.test(label)) s = `${label} 납부`;
    else if (label === '일시' || label === '장소' || label === '대상') s = body;
    else if (label === '제출') s = `${body} 제출`;
    else s = body;
  }
  if (s.length > 26) {
    s = s.slice(0, 24).replace(/[,·\s]\S*$/, '').trim() + '…';
  }
  return s;
}

/** AI 원본 JSON → 표준 결과 */
export function normalizeAI(raw, source, refISO) {
  const items = [];
  const warnings = [];
  const modelChecks = Array.isArray(raw?.needs_check) ? raw.needs_check.filter(Boolean).map(String) : [];
  const list = Array.isArray(raw?.items) ? raw.items : [];

  for (const it of list) {
    const kind = pickKind(it?.kind);
    let date = isValidISO(it?.date) ? it.date : null;
    const dateText = it?.date_text ? String(it.date_text) : null;
    if (!date && dateText) date = parseKoreanDate(dateText, refISO);
    if (!date && it?.evidence) date = parseKoreanDate(it.evidence, refISO);

    let deadline = isValidISO(it?.deadline) ? it.deadline : null;
    if (!deadline && (kind === '제출' || kind === '비용') && date && /까지|마감|제출|납부|신청/.test(`${it?.evidence || ''}${dateText || ''}`)) {
      deadline = date;
    }

    const evidence = String(it?.evidence || '').trim();
    const ver = verifyEvidence(evidence, source);

    const item = {
      title: cleanTitle(it?.title, evidence.slice(0, 24)),
      kind,
      date,
      dateText,
      time: /^\d{2}:\d{2}$/.test(String(it?.time || '')) ? it.time : null,
      deadline,
      where: it?.where ? String(it.where).trim() : null,
      amount: it?.amount ? String(it.amount).trim() : null,
      evidence,
      source: it?.source ? String(it.source).trim() : null,
      verify: ver
    };

    const warns = dateWarnings(item, source, refISO);
    item.warnings = warns;
    warnings.push(...warns);
    if (ver.level === 'none' && evidence) {
      warnings.push(`원문에서 근거 문장을 찾지 못했습니다: "${evidence.slice(0, 20)}…"`);
    }
    items.push(item);
  }

  return finalize({
    summary: String(raw?.summary || '').trim(),
    items,
    // 요일/달력 지적은 이 프로그램이 직접 검증한 결과를 믿는다(모델이 없는 오류를 만들 때가 있다)
    needsCheck: [...new Set([
      ...modelChecks.filter((n) => {
        if (n.length < 3 || n.length > 200) return false;
        if (/요일|달력/.test(n) && warnings.length === 0) return false;
        return true;
      }),
      ...warnings
    ])]
  }, source, refISO, 'ai');
}

const GREETING = /^(안녕하세요|안녕하십니까|반갑습니다|감사합니다|수고하|문의\s*[:：]|붙임|끝\.|이상입니다|학부모님|수강생 여러분)/;

/** 규칙 기반 분석 (AI 불통 시 대체) */
export function ruleExtract(source, refISO) {
  const lines = String(source).split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const items = [];
  const needsCheck = [];
  let summary = '';

  for (const raw of lines) {
    if (GREETING.test(raw)) continue;
    if (raw.length < 4) continue;

    const isItem = /(까지|까지는|월\s*\d{1,2}\s*일|\d{1,2}\s*[\/.]\s*\d{1,2}|요일|\d{1,2}:\d{2}|원\b|제출|준비물|지참|납부|신청|회신|반납|실시|예정|마감)/.test(raw);
    if (!isItem) { if (!summary) summary = raw; continue; }

    let kind = '일정';
    if (/준비물|지참|가져/.test(raw)) kind = '준비물';
    else if (/제출|동의서|신청서|회신|반납|서류/.test(raw)) kind = '제출';
    else if (/\d[\d,]*\s*원/.test(raw) || /납부|입금|수강료|참가비/.test(raw)) kind = '비용';

    const date = parseKoreanDate(raw, refISO);
    const deadline = /까지/.test(raw) ? date : null;
    const amount = (raw.match(/\d[\d,]{2,}\s*원/) || [null])[0];
    const time = (raw.match(/(\d{1,2}:\d{2})/) || [null])[1];

    const strip = raw.replace(/^[-–·•▶◾\d.\s]+/, '');
    if (kind === '준비물' && /준비물|지참/.test(raw)) {
      const body = raw.split(/[:：]/).slice(1).join(':');
      const parts = body.split(/[,·]/).map((s) => s.trim()).filter((s) => s.length > 0 && s.length < 20);
      if (parts.length > 1) {
        parts.forEach((p) => items.push({
          title: cleanTitle(p), kind: '준비물', date, dateText: null, time: null, deadline: null,
          where: null, amount: null, evidence: raw, source: null,
          verify: verifyEvidence(raw, source), warnings: []
        }));
        continue;
      }
    }

    items.push({
      title: cleanTitle(ruleTitle(raw), ruleTitle(raw)),
      kind, date, dateText: null, time, deadline, where: null, amount, evidence: raw, source: null,
      verify: verifyEvidence(raw, source), warnings: []
    });
  }

  const withDate = items.filter((i) => i.date).length;
  if (!withDate) needsCheck.push('날짜를 하나도 찾지 못했습니다. 직접 확인해 주세요.');
  if (!items.length) needsCheck.push('챙길 항목을 찾지 못했습니다. 공지 본문을 조금 더 넣어 주세요.');

  return finalize({
    summary: summary || (items[0]?.title ?? '공지에서 챙길 것을 정리했습니다.'),
    items,
    needsCheck
  }, source, refISO, 'rules');
}

/** 정렬·중복 제거·긴급도 계산 */
function finalize(result, source, refISO, engine) {
  const seen = new Set();
  result.items = result.items.filter((it) => {
    const key = `${it.kind}|${it.title}|${it.date || ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  result.items.forEach((it) => {
    const base = it.deadline || it.date;
    it.dday = base ? ddayFrom(base, refISO) : null;
    it.sortKey = base ? Date.parse(base) : Number.MAX_SAFE_INTEGER;
  });
  result.items.sort((a, b) => (a.sortKey - b.sortKey) || a.title.localeCompare(b.title));

  const urgent = result.items.filter((i) => typeof i.dday === 'number' && i.dday >= 0).sort((a, b) => a.dday - b.dday)[0];
  result.topDday = urgent ? urgent.dday : null;
  result.topItem = urgent || null;
  result.counts = result.items.reduce((acc, it) => { acc[it.kind] = (acc[it.kind] || 0) + 1; return acc; }, {});
  result.engine = engine;
  result.refISO = refISO;
  result.noticeCount = splitNotices(source).length;
  return result;
}

export function splitNotices(source) {
  return String(source).split(/\n\s*\n/).map((s) => s.trim()).filter((s) => s.length > 12);
}

/** 전화번호·주민등록번호 형태를 가린다 */
export function maskPII(text) {
  let count = 0;
  const out = String(text)
    .replace(/\b01[016789][-.\s]?\d{3,4}[-.\s]?\d{4}\b/g, () => { count++; return '010-○○○○-○○○○'; })
    .replace(/\b\d{6}[-\s]?[1-4]\d{6}\b/g, () => { count++; return '○○○○○○-○●●●●●●'; });
  return { text: out, count };
}
