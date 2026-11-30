import { SAMPLES } from './samples.js';
import { analyze, AIError, PROMPT_VERSION } from './ai.js';
import { normalizeAI, ruleExtract, maskPII, todayISO, formatKDate, ddayFrom } from './extract.js';
import { buildICS, googleCalendarLink, summaryText } from './ics.js';

const $ = (sel) => document.querySelector(sel);
const el = {
  input: $('#noticeInput'),
  count: $('#charCount'),
  analyze: $('#analyzeBtn'),
  clear: $('#clearBtn'),
  mask: $('#maskToggle'),
  note: $('#inputNote'),
  empty: $('#emptyState'),
  loading: $('#loadingState'),
  steps: $('#stepList'),
  body: $('#resultBody'),
  toast: $('#toast'),
  dialog: $('#settingsDialog'),
  settingsToggle: $('#settingsToggle'),
  keyField: $('#keyField'),
  apiKey: $('#apiKey'),
  settingsReset: $('#settingsReset')
};

const STORE = {
  checks: 'chaenggim.checks.v1',
  engine: 'chaenggim.engine.v1',
  key: 'chaenggim.key.v1'
};
let current = null; // 마지막 분석 결과
let controller = null;

/* ---------- 공통 ---------- */
function toast(msg, ms = 2600) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.toast.classList.remove('show'), ms);
}

function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveJSON(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 저장 실패는 무시 */ }
}

function itemKey(it) {
  return `${it.kind}|${it.title}|${it.deadline || it.date || ''}`;
}

/** 원문 확인이 필요한 항목인가 (근거 불일치 또는 날짜 경고) */
function isRisky(it) {
  return Boolean((it.warnings && it.warnings.length) || (it.verify && it.verify.level !== 'exact'));
}

function setLoading(on) {
  el.analyze.disabled = on;
  el.analyze.classList.toggle('is-loading', on);
  el.analyze.querySelector('.btn-label').textContent = on ? '정리하는 중' : '챙길 것 뽑기';
}

function markStep(n) {
  [...el.steps.children].forEach((li, i) => {
    li.classList.toggle('done', i < n);
    li.classList.toggle('wait', i > n);
  });
}

/* ---------- 입력 ---------- */
el.input.addEventListener('input', () => {
  const n = el.input.value.length;
  el.count.textContent = `${n.toLocaleString()}자`;
  el.count.style.color = n > 12000 ? 'var(--accent)' : '';
  updatePIIHint();
});

/** 전송 전에 가릴 개인정보가 몇 건인지 미리 보여 준다 */
function updatePIIHint() {
  const hint = document.getElementById('piiHint');
  if (!hint) return;
  if (!el.mask.checked) {
    hint.textContent = '가리기를 꺼 두었습니다. 공지 내용이 그대로 전송됩니다.';
    hint.style.color = 'var(--accent)';
    return;
  }
  const raw = el.input.value;
  if (!raw.trim()) {
    hint.textContent = '휴대폰 번호·주민등록번호를 브라우저에서 ○○로 바꾼 뒤 전송합니다';
    hint.style.color = '';
    return;
  }
  const { count } = maskPII(raw);
  if (count > 0) {
    hint.textContent = `이 공지에서 ${count}건을 가린 뒤 전송합니다 (휴대폰·주민등록번호 형태)`;
    hint.style.color = 'var(--green)';
  } else {
    hint.textContent = '가릴 개인정보를 찾지 못했습니다. 이름·주소는 직접 확인해 주세요';
    hint.style.color = '';
  }
}

document.querySelectorAll('[data-sample]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const s = SAMPLES[Number(btn.dataset.sample)];
    if (!s) return;
    el.input.value = s.text;
    el.input.dispatchEvent(new Event('input'));
    el.input.focus();
  });
});

el.clear.addEventListener('click', () => {
  el.input.value = '';
  el.input.dispatchEvent(new Event('input'));
  el.input.focus();
});

/* ---------- 설정 ---------- */
function readSettings() {
  const engine = localStorage.getItem(STORE.engine) || 'auto';
  const key = sessionStorage.getItem(STORE.key) || '';
  return { engine, key };
}

function applySettingsToUI() {
  const { engine, key } = readSettings();
  document.querySelectorAll('input[name=engine]').forEach((r) => { r.checked = r.value === engine; });
  el.apiKey.value = key;
  el.keyField.hidden = engine !== 'openai';
  updateEngineNote(engine);
}

function updateEngineNote(engine) {
  if (engine === 'rules') el.note.textContent = '규칙 기반 모드입니다. 공지가 AI 서버로 전송되지 않습니다.';
  else if (engine === 'openai') el.note.textContent = '내 OpenAI 키로 분석합니다. 키는 이 탭에만 보관되고 OpenAI로만 전송됩니다(탭을 닫으면 지워집니다).';
  else el.note.textContent = '분석에는 무료 AI가 쓰입니다. 입력한 공지는 분석을 위해 AI 서버로 전송되며, 이 브라우저에는 저장되지 않습니다.';
}

el.settingsToggle.addEventListener('click', () => {
  applySettingsToUI();
  el.dialog.showModal();
});

document.querySelectorAll('input[name=engine]').forEach((r) => {
  r.addEventListener('change', () => {
    localStorage.setItem(STORE.engine, r.value);
    el.keyField.hidden = r.value !== 'openai';
    updateEngineNote(r.value);
  });
});

el.apiKey.addEventListener('input', () => {
  if (el.apiKey.value.trim()) sessionStorage.setItem(STORE.key, el.apiKey.value.trim());
  else sessionStorage.removeItem(STORE.key);
});

el.settingsReset.addEventListener('click', () => {
  localStorage.removeItem(STORE.engine);
  sessionStorage.removeItem(STORE.key);
  applySettingsToUI();
  toast('기본값으로 돌렸습니다');
});

/* ---------- 분석 ---------- */
el.analyze.addEventListener('click', run);

async function run() {
  const raw = el.input.value.trim();
  if (raw.length < 12) {
    toast('공지 내용을 조금 더 넣어 주세요');
    el.input.focus();
    return;
  }
  const { engine, key } = readSettings();
  const refISO = todayISO();

  let payload = raw;
  let masked = 0;
  if (el.mask.checked) {
    const m = maskPII(raw);
    payload = m.text;
    masked = m.count;
  }

  // AI로 보내기 전에 한 번 확인한다 (이 탭에서 한 번만)
  let engineToUse = engine;
  if (engine !== 'rules') {
    const decision = await askSendConfirm(payload);
    if (decision === 'cancel') return;
    if (decision === 'rules') engineToUse = 'rules';
  }

  controller?.abort();
  controller = new AbortController();

  el.empty.hidden = true;
  el.body.hidden = true;
  el.loading.hidden = false;
  markStep(0);
  setLoading(true);

  try {
    let result;
    if (engineToUse === 'rules') {
      markStep(2);
      result = ruleExtract(payload, refISO);
      result.masked = masked;
    } else {
      const stageTimer = [setTimeout(() => markStep(2), 2600), setTimeout(() => markStep(3), 6000)];
      let out;
      try {
        out = await analyze(payload, { engine: engineToUse, apiKey: key, refISO, signal: controller.signal });
      } catch (e) {
        if (e instanceof AIError && e.code === 'BUSY') {
          toast('무료 AI가 붐벼서 8초 뒤 한 번 더 시도합니다', 4000);
          markStep(1);
          await new Promise((r) => setTimeout(r, 8000));
          out = await analyze(payload, { engine: engineToUse, apiKey: key, refISO, signal: controller.signal });
        } else {
          throw e;
        }
      }
      stageTimer.forEach(clearTimeout);
      result = normalizeAI(out.data, payload, refISO);
      result.model = out.model;
      result.ms = out.ms;
      result.masked = masked;
    }
    markStep(4);
    await new Promise((r) => setTimeout(r, 220));
    current = result;
    render(result, raw);
    el.loading.hidden = true;
    el.body.hidden = false;
  } catch (err) {
    el.loading.hidden = true;
    el.empty.hidden = true;
    el.body.hidden = false;
    renderError(err, payload, refISO, masked);
  } finally {
    setLoading(false);
  }
}

const SEND_CONFIRMED = 'chaenggim.sendconfirm.v1';

/** 전송 직전 확인창. 'ok' | 'rules' | 'cancel' */
function askSendConfirm(payload) {
  return new Promise((resolve) => {
    if (sessionStorage.getItem(SEND_CONFIRMED) === '1') { resolve('ok'); return; }
    const dlg = document.getElementById('sendDialog');
    if (!dlg || typeof dlg.showModal !== 'function') { resolve('ok'); return; }
    const preview = document.getElementById('sendPreview');
    const cb = document.getElementById('sendConfirm');
    const go = document.getElementById('sendGo');
    const rules = document.getElementById('sendRules');

    preview.textContent = payload.length > 700 ? payload.slice(0, 700) + '\n…' : payload;
    cb.checked = false;
    go.disabled = true;

    const onCb = () => { go.disabled = !cb.checked; };
    cb.addEventListener('change', onCb);
    const finish = (v) => {
      cb.removeEventListener('change', onCb);
      go.onclick = null;
      rules.onclick = null;
      if (dlg.open) dlg.close();
      resolve(v);
    };
    go.onclick = () => { sessionStorage.setItem(SEND_CONFIRMED, '1'); finish('ok'); };
    rules.onclick = () => finish('rules');
    dlg.addEventListener('cancel', () => finish('cancel'), { once: true });
    dlg.showModal();
  });
}

function renderError(err, payload, refISO, masked) {
  const code = err instanceof AIError ? err.code : 'UNKNOWN';
  const msg = {
    BUSY: '무료 AI가 지금 붐빕니다. 잠시 뒤 다시 시도하거나, 규칙 기반으로 먼저 정리해 보세요.',
    TIMEOUT: 'AI 응답이 늦어 시간이 초과됐습니다. 규칙 기반으로 먼저 정리해 보세요.',
    NETWORK: '네트워크에 연결하지 못했습니다. 연결을 확인해 주세요.',
    AUTH: 'API 키가 필요하거나 올바르지 않습니다. 설정에서 확인해 주세요.',
    PARSE: 'AI 응답 형식이 예상과 달랐습니다. 다시 시도해 주세요.',
    EMPTY: 'AI가 빈 응답을 보냈습니다. 다시 시도해 주세요.'
  }[code] || '분석 중 문제가 생겼습니다.';

  el.body.innerHTML = `
    <div class="result">
      <div class="check-note" style="background:#fbeceb;border-color:#f2d5cf;color:#9c2f22">
        <b>AI 분석을 마치지 못했습니다</b>
        ${escapeHTML(msg)}
        ${code === 'BUSY' ? '<br><small>무료 AI는 같은 네트워크에서 짧은 간격으로 여러 번 부르면 잠시 막힙니다.</small>' : ''}
      </div>
      <div class="actions">
        <button class="action-btn strong" id="retryBtn">다시 시도</button>
        <button class="action-btn" id="rulesBtn">규칙 기반으로 정리</button>
        <button class="action-btn" id="settingsBtn2">설정 열기</button>
      </div>
    </div>`;
  $('#retryBtn')?.addEventListener('click', run);
  $('#settingsBtn2')?.addEventListener('click', () => { applySettingsToUI(); el.dialog.showModal(); });
  $('#rulesBtn')?.addEventListener('click', () => {
    const result = ruleExtract(payload, refISO);
    result.masked = masked;
    result.fallbackReason = msg;
    current = result;
    render(result, el.input.value);
  });
}

/* ---------- 결과 렌더 ---------- */
function escapeHTML(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function ddayPill(it) {
  if (typeof it.dday !== 'number') return '';
  const d = it.dday;
  if (d < 0) return `<span class="pill pill-late">지남</span>`;
  if (d === 0) return `<span class="pill pill-urgent">오늘</span>`;
  if (d <= 3) return `<span class="pill pill-urgent">D-${d}</span>`;
  if (d <= 7) return `<span class="pill pill-soon">D-${d}</span>`;
  return `<span class="pill pill-normal">D-${d}</span>`;
}

function renderItem(it, checked) {
  const when = it.deadline || it.date;
  const src = it.source ? `<span>· ${escapeHTML(it.source)}</span>` : '';
  const risky = isRisky(it);
  const verify = it.verify && it.verify.level !== 'exact'
    ? `<span class="verify verify-warn" title="원문에서 이 문장을 그대로 찾지 못했습니다">${escapeHTML(it.verify.label)}</span>`
    : '';
  const riskBadge = risky ? '<span class="risk-badge">확인 필요</span>' : '';
  return `
    <div class="item ${checked ? 'checked' : ''} ${risky ? 'item-warn' : ''}" data-key="${escapeHTML(itemKey(it))}" title="${risky ? '원문과 대조해 직접 확인해 주세요' : ''}">
      <div class="check-wrap">
        <input type="checkbox" id="chk-${escapeHTML(itemKey(it)).replace(/[^\w가-힣]/g, '')} " ${checked ? 'checked' : ''} aria-label="${escapeHTML(it.title)} 완료">
        <span class="check-box" aria-hidden="true"></span>
      </div>
      <div>
        <div class="item-head">
          <span class="kind kind-${it.kind}">${it.kind}</span>
          <span class="item-title">${escapeHTML(it.title)}</span>
          ${ddayPill(it)}
          ${riskBadge}
        </div>
        <div class="item-sub">
          ${when ? `<span class="date">${formatKDate(when)}${it.time ? ' ' + escapeHTML(it.time) : ''}${it.deadline ? ' 마감' : ''}</span>` : '<span class="date">날짜 미정</span>'}
          ${it.amount ? `<span class="amount">${escapeHTML(it.amount)}</span>` : ''}
          ${it.where ? `<span>${escapeHTML(it.where)}</span>` : ''}
          ${src}
          ${verify}
        </div>
        ${it.evidence ? `<details class="evidence"><summary></summary><blockquote>${escapeHTML(it.evidence)}</blockquote></details>` : ''}
      </div>
    </div>`;
}

function render(result, rawSource) {
  const checks = loadJSON(STORE.checks, {});
  const withDate = result.items.filter((i) => i.deadline || i.date);
  const preps = result.items.filter((i) => i.kind === '준비물');
  const deadlines = withDate.filter((i) => i.deadline && i.kind !== '준비물').sort((a, b) => a.sortKey - b.sortKey);
  const events = withDate.filter((i) => !i.deadline && i.kind !== '준비물' && i.kind !== '안내').sort((a, b) => a.sortKey - b.sortKey);
  const shown = new Set([...deadlines, ...events, ...preps].map(itemKey));
  const notes = result.items.filter((i) => !shown.has(itemKey(i)));

  const exact = result.items.filter((i) => i.verify?.level === 'exact').length;
  const riskyCount = result.items.filter(isRisky).length;
  const engineBadge = result.engine === 'ai'
    ? `<span class="badge badge-ai">AI 추출 · ${escapeHTML(result.model || 'LLM')}</span>`
    : `<span class="badge badge-rules">규칙 기반 정리</span>`;

  const top = result.items.find((i) => typeof i.dday === 'number' && i.dday >= 0);
  const topLabel = top ? (top.title.length > 7 ? top.title.slice(0, 7) + '…' : top.title) : '';
  const hero = top
    ? `<div class="dday-hero"><b>${top.dday === 0 ? 'D-DAY' : 'D-' + top.dday}</b><span>${escapeHTML(topLabel)}</span></div>`
    : '';

  const prepHTML = preps.length ? `
    <div class="prep-box">
      <h4>준비물 · 챙겨야 할 물건</h4>
      <div class="prep-list">
        ${preps.map((p) => {
          const k = itemKey(p);
          return `<label class="prep ${checks[k] ? 'done' : ''}" data-key="${escapeHTML(k)}">
            <input type="checkbox" ${checks[k] ? 'checked' : ''}> ${escapeHTML(p.title)}
          </label>`;
        }).join('')}
      </div>
    </div>` : '';

  const noteHTML = notes.length ? `
    <div class="section-h">참고 <span class="line"></span></div>
    ${notes.map((it) => renderItem(it, checks[itemKey(it)])).join('')}` : '';

  document.body.classList.add('has-result');

  const needsHTML = result.needsCheck?.length ? `
    <div class="check-note">
      <b>확인해 주세요 (${result.needsCheck.length})</b>
      <ul>${result.needsCheck.map((n) => `<li>${escapeHTML(n)}</li>`).join('')}</ul>
    </div>` : '';

  el.body.innerHTML = `
    <div class="result">
      <div class="result-top">
        <div>
          <p class="result-summary">${escapeHTML(result.summary || '공지에서 챙길 것을 정리했습니다.')}</p>
          <div class="result-meta">
            ${engineBadge}
            <span>챙길 것 ${result.items.length}개</span>
            <span>원문 일치 ${exact}/${result.items.length}</span>
            ${riskyCount ? `<span style="color:var(--amber)">확인 필요 ${riskyCount}</span>` : ''}
            ${result.ms ? `<span>${(result.ms / 1000).toFixed(1)}초</span>` : ''}
            ${result.masked ? `<span>개인정보 ${result.masked}건 가림</span>` : ''}
          </div>
        </div>
        ${hero}
      </div>

      ${deadlines.length ? `<div class="section-h">마감 <span class="line"></span></div>${deadlines.map((it) => renderItem(it, checks[itemKey(it)])).join('')}` : ''}
      ${events.length ? `<div class="section-h">일정 <span class="line"></span></div>${events.map((it) => renderItem(it, checks[itemKey(it)])).join('')}` : ''}
      ${prepHTML}
      ${noteHTML}
      ${needsHTML}

      <div class="actions">
        <button class="action-btn strong" id="icsBtn">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M8 3v4M16 3v4M3 11h18M12 15v4M10 17h4"/></svg>
          캘린더 파일 받기
        </button>
        <button class="action-btn" id="copyBtn">요약 복사</button>
        <button class="action-btn" id="printBtn">체크리스트 인쇄</button>
        <button class="action-btn" id="gcalBtn" ${!top ? 'hidden' : ''}>첫 일정 구글 캘린더에 추가</button>
      </div>
      <p class="result-foot">
        캘린더 파일(.ics)을 열면 휴대폰 기본 캘린더에 일정이 들어가고, 마감 항목은 하루 전에 알림이 울립니다.<br>
        항목마다 ‘원문 보기’를 열면 AI가 근거로 삼은 문장을 그대로 확인할 수 있습니다.
      </p>
    </div>`;

  wireResult(result, rawSource);
}

function wireResult(result, rawSource) {
  el.body.querySelectorAll('.item').forEach((node) => {
    const key = node.dataset.key;
    const input = node.querySelector('input[type=checkbox]');
    input.addEventListener('change', () => {
      node.classList.toggle('checked', input.checked);
      const checks = loadJSON(STORE.checks, {});
      if (input.checked) checks[key] = true; else delete checks[key];
      saveJSON(STORE.checks, checks);
    });
  });
  el.body.querySelectorAll('.prep').forEach((node) => {
    const key = node.dataset.key;
    const input = node.querySelector('input');
    input.addEventListener('change', () => {
      node.classList.toggle('done', input.checked);
      const checks = loadJSON(STORE.checks, {});
      if (input.checked) checks[key] = true; else delete checks[key];
      saveJSON(STORE.checks, checks);
    });
  });

  $('#icsBtn')?.addEventListener('click', () => {
    let items = result.items.filter((i) => i.deadline || i.date);
    if (!items.length) { toast('날짜가 있는 항목이 없어 캘린더를 만들 수 없습니다'); return; }
    const risky = items.filter(isRisky);
    if (risky.length) {
      const list = risky.slice(0, 6).map((i) => `· ${i.title}`).join('\n');
      const ok = window.confirm(`원문에서 확인이 필요한 항목이 ${risky.length}개 있습니다.\n${list}\n\n이 항목을 빼고 캘린더를 만들까요?\n(취소를 누르면 전부 넣습니다. 잘못된 날짜가 들어갈 수 있습니다.)`);
      if (ok) items = items.filter((i) => !isRisky(i));
      if (!items.length) { toast('남은 일정이 없습니다. 원문을 확인해 주세요'); return; }
    }
    const ics = buildICS(items);
    const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `챙김_${todayISO().replace(/-/g, '')}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    toast(`${items.length}개 일정을 캘린더 파일로 만들었습니다`);
  });

  $('#copyBtn')?.addEventListener('click', async () => {
    const text = summaryText(result);
    try {
      await navigator.clipboard.writeText(text);
      toast('요약을 복사했습니다');
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      toast('요약을 복사했습니다');
    }
  });

  $('#printBtn')?.addEventListener('click', () => window.print());

  $('#gcalBtn')?.addEventListener('click', () => {
    const first = result.items.find((i) => i.deadline || i.date);
    const link = first && googleCalendarLink(first);
    if (link) window.open(link, '_blank', 'noopener');
  });

  el.body.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------- 시작 ---------- */
applySettingsToUI();
el.input.dispatchEvent(new Event('input'));
el.mask.addEventListener('change', updatePIIHint);
