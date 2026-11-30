// ics.js — 캘린더 파일(.ics) 만들기. 휴대폰 기본 캘린더에 그대로 넣을 수 있다.
import { formatKDate } from './extract.js';

const esc = (s) => String(s || '')
  .replace(/\\/g, '\\\\')
  .replace(/;/g, '\\;')
  .replace(/,/g, '\\,')
  .replace(/\r?\n/g, '\\n');

// RFC 5545: 75 octet 줄바꿈 (TextEncoder가 없는 환경도 고려)
function byteLen(s) {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(s).length;
  let n = 0;
  for (const ch of s) n += ch.codePointAt(0) > 0x7ff ? 3 : ch.codePointAt(0) > 0x7f ? 2 : 1;
  return n;
}

function fold(line) {
  if (byteLen(line) <= 73) return line;
  const out = [];
  let chunk = '';
  for (const ch of line) {
    if (byteLen(chunk + ch) > 73) {
      out.push(chunk);
      chunk = ' ' + ch;
    } else {
      chunk += ch;
    }
  }
  if (chunk) out.push(chunk);
  return out.join('\r\n');
}

const compact = (iso) => iso.replace(/-/g, '');
function stampUTC(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}

const kindEmoji = { 제출: '[제출]', 일정: '[일정]', 준비물: '[준비물]', 비용: '[납부]', 안내: '[안내]' };

export function buildICS(items, { calendarName = '챙김 · 공지 챙길 것' } = {}) {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//chaenggim//AI notice organizer//KO',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(calendarName)}`,
    'X-WR-TIMEZONE:Asia/Seoul'
  ];
  const stamp = stampUTC();
  items.filter((it) => it.deadline || it.date).forEach((it, i) => {
    const day = it.deadline || it.date;
    const desc = [
      it.amount ? `금액: ${it.amount}` : '',
      it.where ? `제출처: ${it.where}` : '',
      it.evidence ? `원문: ${it.evidence}` : ''
    ].filter(Boolean).join('\n');
    lines.push(
      'BEGIN:VEVENT',
      `UID:chaenggim-${day.replace(/-/g, '')}-${i}@chaenggim.app`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${compact(day)}`,
      `DTEND;VALUE=DATE:${compact(addDay(day))}`,
      `SUMMARY:${esc(`${kindEmoji[it.kind] || ''} ${it.title}`.trim())}`,
      `DESCRIPTION:${esc(desc)}`,
      // 마감은 하루 전 저녁에 미리 알린다
      'BEGIN:VALARM',
      `TRIGGER:${it.deadline ? '-PT15H' : '-P1D'}`,
      'ACTION:DISPLAY',
      `DESCRIPTION:${esc(`${it.title} ${it.deadline ? '마감' : '일정'} 안내`)}`,
      'END:VALARM',
      'END:VEVENT'
    );
  });
  lines.push('END:VCALENDAR');
  return lines.map(fold).join('\r\n') + '\r\n';
}

function addDay(iso) {
  const d = new Date(iso + 'T00:00:00');
  d.setDate(d.getDate() + 1);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function googleCalendarLink(item) {
  const day = item.deadline || item.date;
  if (!day) return null;
  const start = compact(day);
  const end = compact(addDay(day));
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${kindEmoji[item.kind] || ''} ${item.title}`.trim(),
    dates: `${start}/${end}`,
    details: [item.amount ? `금액: ${item.amount}` : '', item.where ? `${item.where}` : '', item.evidence ? `원문: ${item.evidence}` : '']
      .filter(Boolean).join('\n')
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function summaryText(result) {
  const head = `${result.summary}`;
  const lines = result.items.map((it) => {
    const when = (it.deadline || it.date) ? formatKDate(it.deadline || it.date) : '날짜 미정';
    const extra = [it.amount, it.where].filter(Boolean).join(' · ');
    return `- [${it.kind}] ${it.title} — ${when}${extra ? ` (${extra})` : ''}`;
  });
  return [head, '', ...lines].join('\n');
}
