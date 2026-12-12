/* SLA Performance Calculator — UI layer. Calculations live in calc.js, import logic in importer.js. */
(function () {
  'use strict';
  const C = window.SLACalc, I = window.SLAImporter;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const p2 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(2) + '%');
  const n0 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : Math.round(v).toLocaleString('en-US'));
  const sec = (v) => (v === null || v === undefined ? '—' : Math.round(v * 10) / 10 + 's');
  const clampNum = (el, { min = 0, max = Infinity, int = false, def = 0 } = {}) => {
    let v = parseFloat(el.value);
    if (!Number.isFinite(v)) v = def;
    v = Math.min(max, Math.max(min, v));
    return int ? Math.floor(v) : v;
  };

  /* ============================ persistence ============================ */
  const LS_SETTINGS = 'sla.settings.v2';
  const DEFAULTS = { month: '2026-12', target: 90, asOf: '', forecastMode: 'calendar', overrideCalls: null, futureSla: 95, workdays: [1, 2, 3, 4, 5], holidays: [], theme: 'auto' };
  let S = { ...DEFAULTS };
  try { S = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(LS_SETTINGS) || '{}') }; } catch (e) { /* ignore */ }
  const saveSettings = () => { try { localStorage.setItem(LS_SETTINGS, JSON.stringify(S)); } catch (e) { /* ignore */ } };

  const DB = {
    db: null,
    open() {
      return new Promise((res, rej) => {
        if (!window.indexedDB) return rej(new Error('IndexedDB is not available in this browser.'));
        const rq = indexedDB.open('sla-calculator', 1);
        rq.onupgradeneeded = () => {
          const d = rq.result;
          d.createObjectStore('records', { keyPath: 'id' });
          d.createObjectStore('imports', { keyPath: 'id' });
          d.createObjectStore('meta', { keyPath: 'key' });
        };
        rq.onsuccess = () => { this.db = rq.result; res(); };
        rq.onerror = () => rej(rq.error || new Error('Could not open IndexedDB.'));
        rq.onblocked = () => rej(new Error('IndexedDB is blocked by another tab.'));
      });
    },
    all(store) {
      return new Promise((res, rej) => { const r = this.db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    },
    replace(store, rows) {
      return new Promise((res, rej) => {
        const tx = this.db.transaction(store, 'readwrite'); const os = tx.objectStore(store);
        os.clear(); rows.forEach((x) => os.put(x));
        tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
      });
    },
  };

  const state = { records: [], imports: [], pending: [], editingId: null, persistOk: true };
  let chain = Promise.resolve();
  function persist() {
    chain = chain.then(async () => {
      if (!DB.db) return;
      try { await DB.replace('records', state.records); await DB.replace('imports', state.imports); await DB.replace('meta', [{ key: 'seeded', value: true }]); }
      catch (e) { banner('Could not save to IndexedDB (' + (e && e.message) + '). Changes will be lost when you close this tab — use Full backup.'); }
    });
    return chain;
  }
  function sampleImport(records) {
    return { id: 'sample', filename: 'Sample data (December 2026)', month: '2026-12', importedAt: new Date().toISOString(), periodStart: '2026-12-01', periodEnd: '2026-12-12', records: records.length, added: records.length, replaced: 0, skipped: 0, unresolved: 0, totalCalls: records.reduce((a, r) => a + r.total, 0), successfulCalls: records.reduce((a, r) => a + r.success, 0), skills: [C.SKILL_ADMIN, C.SKILL_DUNKIN] };
  }
  function loadSample() {
    state.records = C.sampleRecords().map((r) => ({ ...r, importId: 'sample' }));
    state.imports = [sampleImport(state.records)];
  }
  async function init() {
    try {
      await DB.open();
      state.records = await DB.all('records');
      state.imports = await DB.all('imports');
      const seeded = (await DB.all('meta')).some((m) => m.key === 'seeded');
      if (!seeded && !state.records.length) { loadSample(); await persist(); }
    } catch (e) {
      banner('IndexedDB is unavailable (' + e.message + '). Data will not persist after closing this tab — use Full backup to keep it.');
      if (!state.records.length) loadSample();
    }
    renderAll();
  }
  function banner(msg) { const b = $('#banner'); b.textContent = msg; b.hidden = false; }
  let toastT;
  function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 3800); }

  /* ============================== analysis ============================= */
  let A = null;
  const analysis = () => (A = C.analyze(state.records, S));
  const monthRecords = () => state.records.filter((r) => r.date.slice(0, 7) === S.month);

  /* ============================== charts =============================== */
  const PAL = ['#3b5bdb', '#f08c00', '#2f9e44', '#c2255c', '#0c8599', '#7048e8', '#868e96'];
  function lineChart(el, cfg) {
    const W = el.clientWidth;
    if (!W) return;
    const H = cfg.height || 280, m = { l: 44, r: 14, t: 12, b: 28 }, iw = W - m.l - m.r, ih = H - m.t - m.b;
    const { x0, x1, y0, y1 } = cfg;
    const sx = (v) => m.l + ((v - x0) / (x1 - x0 || 1)) * iw, sy = (v) => m.t + ih - ((v - y0) / (y1 - y0 || 1)) * ih;
    const yStep = cfg.yStep || niceStep((y1 - y0) / 5);
    let g = '';
    for (let y = Math.ceil(y0 / yStep) * yStep; y <= y1 + 1e-9; y += yStep) g += `<line class="grid-l" x1="${m.l}" x2="${W - m.r}" y1="${sy(y)}" y2="${sy(y)}"/><text x="${m.l - 6}" y="${sy(y) + 4}" text-anchor="end">${cfg.yFmt ? cfg.yFmt(y) : y}</text>`;
    (cfg.xTicks || []).forEach((x) => { g += `<text x="${sx(x)}" y="${H - 8}" text-anchor="middle">${cfg.xFmt ? cfg.xFmt(x) : x}</text>`; });
    g += `<line class="axis" x1="${m.l}" x2="${W - m.r}" y1="${m.t + ih}" y2="${m.t + ih}"/>`;
    (cfg.refs || []).forEach((r) => { if (r.y >= y0 && r.y <= y1) g += `<line x1="${m.l}" x2="${W - m.r}" y1="${sy(r.y)}" y2="${sy(r.y)}" stroke="${r.color}" stroke-dasharray="6 4" stroke-width="1.5"/><text x="${W - m.r}" y="${sy(r.y) - 4}" text-anchor="end" style="fill:${r.color}">${r.label}</text>`; });
    (cfg.vlines || []).forEach((v) => { if (v.x >= x0 && v.x <= x1) g += `<line x1="${sx(v.x)}" x2="${sx(v.x)}" y1="${m.t}" y2="${m.t + ih}" stroke="${v.color || '#868e96'}" stroke-dasharray="3 3"/><text x="${sx(v.x) + 4}" y="${m.t + 10}" style="fill:${v.color || '#868e96'}">${v.label}</text>`; });
    cfg.series.forEach((s) => {
      let d = '', pen = false;
      s.pts.forEach(([x, y]) => { if (y === null || !Number.isFinite(y)) { pen = false; return; } d += `${pen ? 'L' : 'M'}${sx(x).toFixed(1)},${sy(Math.max(y0, Math.min(y1, y))).toFixed(1)}`; pen = true; });
      g += `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width || 2}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} stroke-linejoin="round"/>`;
      if (s.dots) s.pts.forEach(([x, y]) => { if (y !== null && Number.isFinite(y)) g += `<circle cx="${sx(x)}" cy="${sy(Math.max(y0, Math.min(y1, y)))}" r="3" fill="${s.color}"/>`; });
    });
    el.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(cfg.label || 'chart')}">${g}<line id="cur" stroke="#868e96" y1="${m.t}" y2="${m.t + ih}" style="display:none"/></svg><div class="tip"></div>`;
    const xs = [...new Set(cfg.series.flatMap((s) => s.pts.map((p) => p[0])))].sort((a, b) => a - b);
    const tip = $('.tip', el), cur = $('#cur', el);
    el.onmousemove = (ev) => {
      const rect = el.getBoundingClientRect(), px = ev.clientX - rect.left;
      const xv = x0 + ((px - m.l) / iw) * (x1 - x0);
      if (px < m.l || px > W - m.r || !xs.length) return el.onmouseleave();
      const nx = xs.reduce((b, x) => (Math.abs(x - xv) < Math.abs(b - xv) ? x : b), xs[0]);
      const rows = cfg.series.map((s) => { const p = s.pts.find((q) => q[0] === nx); return p && p[1] !== null && Number.isFinite(p[1]) ? `<div><i style="background:${s.color}"></i>${esc(s.name)}: <b style="display:inline">${cfg.yFmt2 ? cfg.yFmt2(p[1]) : p[1].toFixed(2)}</b></div>` : ''; }).join('');
      tip.innerHTML = `<b>${cfg.xFmt2 ? cfg.xFmt2(nx) : nx}</b>${rows}`;
      tip.style.display = 'block'; cur.style.display = ''; cur.setAttribute('x1', sx(nx)); cur.setAttribute('x2', sx(nx));
      const left = sx(nx) + 12 + tip.offsetWidth > W ? sx(nx) - 12 - tip.offsetWidth : sx(nx) + 12;
      tip.style.left = Math.max(0, left) + 'px'; tip.style.top = '8px';
    };
    el.onmouseleave = () => { tip.style.display = 'none'; cur.style.display = 'none'; };
  }
  function niceStep(raw) { const p = Math.pow(10, Math.floor(Math.log10(raw || 1))); const f = raw / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; }
  const legend = (el, items) => { el.innerHTML = items.map((s) => `<span><i style="background:${s.color};${s.dash ? 'opacity:.6' : ''}"></i>${esc(s.name)}</span>`).join(''); };
  const dayLabel = (d) => `${S.month.slice(5)}/${String(d).padStart(2, '0')}`;
  const dayOf = (iso) => +iso.slice(8, 10);

  /* ============================= dashboard ============================= */
  const STATUS_ICON = { green: '✔', yellow: '▲', red: '✖', none: '•' };
  const badge = (st) => `<span class="badge ${st.level}">${STATUS_ICON[st.level]} ${esc(st.label)}</span>`;

  function renderDashboard(a) {
    const st = a.status;
    const pct = a.currentSla === null ? 0 : Math.max(0, Math.min(100, a.currentSla));
    $('#statusCard').innerHTML = `<div class="status-top">${badge(st)}<strong>${esc(S.month)}</strong><span class="muted">${esc(st.detail)}</span></div>
      <div class="progress" style="margin-top:18px" role="progressbar" aria-valuenow="${pct.toFixed(2)}" aria-valuemin="0" aria-valuemax="100">
      <div class="fill ${a.currentSla !== null && a.currentSla >= a.target ? 'green' : st.level}" style="width:${pct}%"></div>
      <div class="mark" style="left:${a.target}%"><span>Target ${p2(a.target)}</span></div></div>
      <div class="muted small">Current ${p2(a.currentSla)} of calls answered within the service level</div>`;
    const gapTxt = a.gap === null ? '—' : (a.gap > 0 ? '−' : '+') + Math.abs(a.gap).toFixed(2) + ' pp';
    const reqTxt = a.N === 0 ? ['—', 'No remaining calls', ''] : !a.feasible ? ['Impossible', `needs ${n0(a.required)} of ${n0(a.N)} calls`, 'red'] : a.required === 0 ? ['Secured', 'even if all remaining calls miss', 'green'] : [p2(a.requiredPct), `${n0(a.required)} of ${n0(a.N)} calls must succeed`, ''];
    const k = (l, v, s, cls = '') => `<div class="kpi"><div class="l">${l}</div><div class="v ${cls}">${v}</div><div class="s">${s}</div></div>`;
    $('#kpis').innerHTML = [
      k('Current SLA', p2(a.currentSla), `${n0(a.S)} / ${n0(a.T)} calls`, a.currentSla === null ? '' : a.currentSla >= a.target ? 'green' : 'red'),
      k('Monthly target', p2(a.target), 'edit in Settings'),
      k('Gap to target', gapTxt, a.gap === null ? '' : a.gap > 0 ? 'below target' : 'above target', a.gap === null ? '' : a.gap > 0 ? 'red' : 'green'),
      k('Total calls', n0(a.T), `${a.recordedDays} recorded day${a.recordedDays === 1 ? '' : 's'}`),
      k('Successful calls', n0(a.S), 'met service level'),
      k('Missed-SLA calls', n0(a.missed), 'did not meet service level'),
      k('Remaining days', `${a.remCalendarDays}`, `${a.remWorkingDays} working · after ${a.asOf || 'month start'}`),
      k('Required remaining SLA', reqTxt[0], reqTxt[1], reqTxt[2]),
      k('Min. consecutive successes', a.minConsec === Infinity ? 'Never' : n0(a.minConsec), 'to reach target with no misses'),
      k('Probability of target', a.T ? C.fmtProb(a.prob.probability) : '—', `at ${a.futureSla}% future SLA (model)`),
    ].join('');
    $('#recs').innerHTML = a.recommendations.map((r) => `<li class="${r.type}">${esc(r.text)}</li>`).join('');
    const modeTxt = a.mode === 'working' ? 'working-day' : 'calendar-day';
    $('#assumptions').innerHTML = `<li>Average daily calls: <b>${a.avgDaily.toFixed(2)}</b> = calls ÷ ${a.basisDays} recorded ${a.mode === 'working' ? 'working ' : ''}day${a.basisDays === 1 ? '' : 's'}${a.fallback ? ' (no recorded working days; used calendar average)' : ''}.</li>
      <li>Remaining ${modeTxt}s after ${esc(a.asOf || 'the start of ' + a.month)}: <b>${a.remainingDays}</b> (${a.remCalendarDays} calendar, ${a.remWorkingDays} working).</li>
      <li>Projected remaining calls: <b>${n0(a.projectedCalls)}</b>${a.hasOverride ? ` — overridden to <b>${n0(a.N)}</b>` : ' (used for all calculations)'}.</li>
      <li>Assumed future SLA: <b>${a.futureSla}%</b> — your assumption, not a prediction. Call volume is not assumed to arrive on non-working days in working-day mode.</li>`;
    $('#d-mode').value = S.forecastMode;
    if (document.activeElement.id !== 'd-override') $('#d-override').value = S.overrideCalls === null ? '' : S.overrideCalls;
    if (document.activeElement.id !== 'd-future') $('#d-future').value = S.futureSla;
    $('#d-override').placeholder = `auto (${n0(a.projectedCalls)})`;
    renderTrend(a); renderProjection(a);
    $('#probBars').innerHTML = [90, 92, 95, 98, 100].map((f) => {
      const pr = C.probabilityOfTarget({ T: a.T, S: a.S, N: a.N, target: a.target, p: f / 100 }).probability * 100;
      return `<div class="bar-row"><span>${f}% future SLA</span><div class="bar"><span style="width:${pr}%"></span></div><b>${a.T ? C.fmtProb(pr / 100) : '—'}</b></div>`;
    }).join('');
    $('#dashSkills').innerHTML = a.skills.length ? a.skills.map((s) => `<div class="bar-row"><span title="${esc(s.name)}" style="overflow:hidden;text-overflow:ellipsis">${esc(s.name)}</span><div class="bar"><span style="width:${s.sla ?? 0}%;background:${s.sla >= a.target ? 'var(--green)' : 'var(--red)'}"></span></div><b>${p2(s.sla)}</b></div><div class="muted small" style="margin:-4px 0 6px">${n0(s.success)} / ${n0(s.total)} calls · contributes ${s.contributionPts.toFixed(2)} pts of ${p2(a.currentSla)}</div>`).join('') : '<p class="muted">No data for this month.</p>';
  }

  function renderTrend(a) {
    const el = $('#trendChart');
    if (!a.daily.length) { el.innerHTML = '<p class="muted">No daily records for this month yet.</p>'; $('#trendLegend').innerHTML = ''; return; }
    const dim = C.daysInMonth(S.month);
    const daily = { name: 'Daily SLA', color: PAL[1], pts: a.daily.map((d) => [dayOf(d.date), d.sla]), dots: true, width: 1.8 };
    const cum = { name: 'Cumulative SLA', color: PAL[0], pts: a.daily.map((d) => [dayOf(d.date), d.cumSla]), dots: true, width: 2.6 };
    const vals = a.daily.flatMap((d) => [d.sla, d.cumSla]).concat(a.target).filter((v) => v !== null);
    const y0 = Math.max(0, Math.floor((Math.min(...vals) - 5) / 10) * 10);
    legend($('#trendLegend'), [daily, cum, { name: `Target ${a.target}%`, color: '#e03131', dash: 1 }]);
    lineChart(el, { series: [daily, cum], refs: [{ y: a.target, label: `Target ${a.target}%`, color: '#e03131' }], x0: 1, x1: dim, y0, y1: 100, xTicks: Array.from({ length: dim }, (_, i) => i + 1).filter((d) => d === 1 || d % 5 === 0 || d === dim), xFmt: (x) => x, xFmt2: (x) => dayLabel(x), yFmt: (y) => y + '%', yFmt2: (y) => y.toFixed(2) + '%', label: 'SLA trend' });
  }

  function renderProjection(a) {
    const el = $('#projChart');
    const xmax = Math.max(2000, Math.ceil((a.N * 1.2) / 500) * 500);
    const fut = [80, 90, 95, 98, 100];
    const series = fut.map((f, i) => ({ name: `${f}% future SLA`, color: ['#868e96', PAL[1], PAL[0], PAL[2], PAL[3]][i], pts: [], width: 1.8 }));
    const cur = { name: `Your assumption (${a.futureSla}%)`, color: '#e03131', pts: [], width: 3, dash: '' };
    for (let n = 0; n <= xmax; n += 50) {
      fut.forEach((f, i) => series[i].pts.push([n, C.projectFinal({ T: a.T, S: a.S, N: n, futurePct: f })?.finalPct ?? null]));
      cur.pts.push([n, C.projectFinal({ T: a.T, S: a.S, N: n, futurePct: a.futureSla })?.finalPct ?? null]);
    }
    const all = [...series, cur];
    const vals = all.flatMap((s) => s.pts.map((p) => p[1])).filter((v) => v !== null).concat(a.target);
    if (a.T === 0) { el.innerHTML = '<p class="muted">Add records to see the projection.</p>'; $('#projLegend').innerHTML = ''; return; }
    const y0 = Math.max(0, Math.floor((Math.min(...vals) - 2) / 5) * 5);
    legend($('#projLegend'), all);
    lineChart(el, { series: all, refs: [{ y: a.target, label: `Target ${a.target}%`, color: '#e03131' }], vlines: [{ x: a.N, label: `Projected ${n0(a.N)} calls`, color: '#868e96' }], x0: 0, x1: xmax, y0, y1: 100, xTicks: Array.from({ length: xmax / 500 + 1 }, (_, i) => i * 500), xFmt: (x) => x.toLocaleString(), xFmt2: (x) => `${x.toLocaleString()} remaining calls`, yFmt: (y) => y + '%', yFmt2: (y) => y.toFixed(2) + '%', label: 'Recovery projection' });
  }

  /* ============================== tracker ============================== */
  let flt = { from: '', to: '', skill: '' };
  const allSkillNames = () => [...new Set(monthRecords().map((r) => r.skill))].sort();
  function renderTracker(a) {
    const names = allSkillNames();
    $('#skillList').innerHTML = [...new Set([...names, C.SKILL_ADMIN, C.SKILL_DUNKIN])].map((n) => `<option value="${esc(n)}">`).join('');
    const sel = $('#flt-skill'); const cur = flt.skill;
    sel.innerHTML = '<option value="">All skills</option>' + names.map((n) => `<option ${n === cur ? 'selected' : ''} value="${esc(n)}">${esc(n)}</option>`).join('');
    const rows = monthRecords().filter((r) => (!flt.from || r.date >= flt.from) && (!flt.to || r.date <= flt.to) && (!flt.skill || r.skill === flt.skill))
      .sort((x, y) => y.date.localeCompare(x.date) || x.skill.localeCompare(y.skill));
    $('#recCount').textContent = `${rows.length} shown of ${monthRecords().length} in ${S.month}`;
    const src = (r) => { const im = state.imports.find((i) => i.id === r.importId); return r.importId === 'manual' || !r.importId ? 'manual' : esc(im ? im.filename : 'import'); };
    $('#recTable tbody').innerHTML = rows.length ? rows.map((r) => `<tr class="${r.id === state.editingId ? 'editing' : ''}"><td>${r.date}</td><td>${esc(r.skill)}</td><td class="r">${r.total}</td><td class="r">${r.success}</td><td class="r">${r.total - r.success}</td><td class="r">${p2(C.slaPct(r.success, r.total))}</td><td class="r">${sec(r.asa)}</td><td class="r">${sec(r.maxWait)}</td><td class="r">${sec(r.aht)}</td><td class="muted small">${src(r)}</td><td><button class="btn small" data-edit="${esc(r.id)}">Edit</button><button class="btn small danger" data-del="${esc(r.id)}">Delete</button></td></tr>`).join('') : '<tr><td colspan="11" class="muted">No records match. Add one above or import a report.</td></tr>';
    const m = a.metrics;
    $('#monthSummary').innerHTML = [['Total calls', n0(a.T)], ['Successful', n0(a.S)], ['Missed', n0(a.missed)], ['Monthly SLA', p2(a.currentSla)], ['Days recorded', a.recordedDays], ['Avg speed of answer', sec(m.asa)], ['Max queue wait', sec(m.maxWait)], ['Avg handle time', sec(m.aht)]].map(([l, v]) => `<div><b>${v}</b><span>${l}</span></div>`).join('');
  }

  function formMsg(text, ok) { const m = $('#f-msg'); m.textContent = text; m.className = 'form-msg' + (ok ? ' ok' : ''); }
  function resetForm() {
    state.editingId = null; $('#recForm').reset(); $('#formTitle').textContent = 'Add daily record'; $('#f-submit').textContent = 'Add record'; $('#f-cancel').hidden = true; formMsg('');
    $('#f-date').min = S.month + '-01'; $('#f-date').max = S.month + '-' + String(C.daysInMonth(S.month)).padStart(2, '0');
  }
  function bindForm() {
    const tot = $('#f-total'), suc = $('#f-success'), sla = $('#f-sla');
    const fromCounts = () => { const t = +tot.value, s = +suc.value; sla.value = tot.value !== '' && suc.value !== '' && t > 0 ? ((s / t) * 100).toFixed(2) : ''; };
    tot.addEventListener('input', () => { if (suc.value === '' && sla.value !== '') suc.value = Math.round((+tot.value * +sla.value) / 100); else fromCounts(); });
    suc.addEventListener('input', fromCounts);
    sla.addEventListener('input', () => { if (tot.value !== '' && sla.value !== '') suc.value = Math.min(+tot.value, Math.max(0, Math.round((+tot.value * +sla.value) / 100))); });
    $('#f-cancel').onclick = resetForm;
    $('#recForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = C.validateRecord({ date: $('#f-date').value, skill: $('#f-skill').value, total: tot.value, success: suc.value, asa: $('#f-asa').value, maxWait: $('#f-wait').value, aht: $('#f-aht').value }, S.month);
      if (!v.ok) return formMsg(v.errors.join(' '));
      const key = I.keyOf(v.record);
      const dup = state.records.find((r) => r.id !== state.editingId && I.keyOf(r) === key);
      if (dup) return formMsg(`A record for ${v.record.date} + ${v.record.skill} already exists. Edit that record instead (calls are never added together).`);
      const known = state.records.find((r) => r.skill.toLowerCase() === v.record.skill.toLowerCase()); if (known) v.record.skill = known.skill;
      if (state.editingId) { const i = state.records.findIndex((r) => r.id === state.editingId); state.records[i] = { ...state.records[i], ...v.record, id: state.editingId }; toast('Record updated'); }
      else { state.records.push({ ...v.record, id: 'm-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), importId: 'manual' }); toast('Record added'); }
      persist(); resetForm(); renderAll();
    });
    $('#recTable').addEventListener('click', (e) => {
      const ed = e.target.closest('[data-edit]'), dl = e.target.closest('[data-del]');
      if (ed) {
        const r = state.records.find((x) => x.id === ed.dataset.edit); if (!r) return;
        state.editingId = r.id; $('#formTitle').textContent = 'Edit record'; $('#f-submit').textContent = 'Save changes'; $('#f-cancel').hidden = false;
        $('#f-date').value = r.date; $('#f-skill').value = r.skill; tot.value = r.total; suc.value = r.success; fromCounts();
        $('#f-asa').value = r.asa ?? ''; $('#f-wait').value = r.maxWait ?? ''; $('#f-aht').value = r.aht ?? '';
        formMsg(''); renderAll(); $('#recForm').scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
      if (dl && confirm('Delete this record?')) { state.records = state.records.filter((x) => x.id !== dl.dataset.del); if (state.editingId === dl.dataset.del) resetForm(); persist(); renderAll(); toast('Record deleted'); }
    });
    [['#flt-from', 'from'], ['#flt-to', 'to'], ['#flt-skill', 'skill']].forEach(([s, k]) => $(s).addEventListener('input', (e) => { flt[k] = e.target.value; renderAll(); }));
    $('#flt-clear').onclick = () => { flt = { from: '', to: '', skill: '' }; $('#flt-from').value = ''; $('#flt-to').value = ''; renderAll(); };
    $('#trkExport').onclick = exportCsv;
    $('#trkImport').onclick = () => { location.hash = '#import'; $('#fileInput').click(); };
    $('#trkReset').onclick = resetSample;
  }

  /* ============================== recovery ============================= */
  const dirty = { rc: false, pb: false, wi: false };
  const set = (id, v) => { const el = $(id); if (document.activeElement !== el) el.value = v; };
  function syncRecovery(a) {
    if (dirty.rc) return;
    set('#rc-total', a.T); set('#rc-success', a.S); set('#rc-target', a.target); set('#rc-remaining', a.N); set('#rc-future', a.futureSla); set('#rc-days', a.remWorkingDays);
  }
  function renderRecovery() {
    const T = clampNum($('#rc-total'), { int: true, max: 1e9 }); let Sx = clampNum($('#rc-success'), { int: true, max: 1e9 });
    const msg = $('#rc-msg'); msg.textContent = '';
    if (Sx > T) { Sx = T; msg.textContent = 'Successful calls cannot exceed total calls — capped.'; }
    const target = clampNum($('#rc-target'), { max: 100, def: 90 }), N = clampNum($('#rc-remaining'), { int: true, max: 1e9 }), fut = clampNum($('#rc-future'), { max: 100 }), days = clampNum($('#rc-days'), { int: true, max: 366 });
    const r = C.scenario({ T, S: Sx, N, target, futurePct: fut });
    $('#rcStatus').innerHTML = `${badge(r.status)} <span class="muted small">${esc(r.status.detail)}</span>`;
    const row = (l, v, sub = '') => `<div><dt>${l}</dt><dd>${v}${sub ? `<small>${sub}</small>` : ''}</dd></div>`;
    const reqPct = r.N === 0 ? '—' : r.requiredPct <= 0 ? '0.00% <small>already secured</small>' : r.requiredPct > 100 ? `${r.requiredPct.toFixed(2)}% <small>above 100% — impossible</small>` : p2(r.requiredPct);
    $('#rcOut').innerHTML = [
      row('Current SLA', p2(r.currentSla)),
      row('SLA gap', r.gap === null ? '—' : (r.gap > 0 ? '−' : '+') + Math.abs(r.gap).toFixed(2) + ' pp', r.gap > 0 ? 'below target' : 'at or above target'),
      row('Required remaining SLA', reqPct),
      row('Required successful calls', r.feasible || r.N === 0 ? n0(r.required) : n0(r.required), r.feasible ? `of ${n0(N)} remaining calls` : 'Target mathematically impossible under the current call-volume projection.'),
      row('Max allowable missed calls (remaining)', r.feasible ? n0(r.maxMissed) : 'n/a', r.feasible ? 'misses you can afford and still hit target' : ''),
      row('Min. calls needed for recovery', r.minConsec === Infinity ? 'Never' : n0(r.minConsec), 'consecutive successful calls (all future calls meet SLA)'),
      row('Projected final SLA', r.future ? p2(r.future.finalPct) : '—', `at ${fut}% future SLA: ≈ ${n0(r.future ? r.future.expectedSuccess : 0)} successes`),
      row('Successful calls needed per working day', days > 0 && r.feasible ? (r.required / days).toFixed(1) : '—', days > 0 ? `over ${days} working day${days === 1 ? '' : 's'}` : 'enter remaining working days'),
    ].join('');
    const f = C.feasibility(r);
    const yn = (v) => (v === null ? '<span class="badge none">• n/a</span>' : v ? '<span class="badge green">✔ Yes</span>' : '<span class="badge red">✖ No</span>');
    $('#rcTiers').innerHTML = `<div class="tier"><h3>1 · Mathematically achievable</h3>${yn(f.mathematical)}<p>Could the target be reached if enough future calls all met SLA? Needs ${r.minConsec === Infinity ? 'infinitely many' : n0(r.minConsec) + ' consecutive successes'}.</p></div>
      <div class="tier"><h3>2 · Achievable under projected volume</h3>${yn(f.underVolume)}<p>${N === 0 ? 'No remaining calls are projected.' : `Needs ${n0(r.required)} successes out of ${n0(N)} projected calls (${r.requiredPct !== null ? r.requiredPct.toFixed(2) + '%' : '—'}).`}</p></div>
      <div class="tier"><h3>3 · Likely at ${fut}% future SLA</h3>${r.T ? (f.likely ? '<span class="badge green">✔ Likely</span>' : f.probability > 0.2 ? '<span class="badge yellow">▲ Uncertain</span>' : '<span class="badge red">✖ Unlikely</span>') : yn(null)}<p>Model estimate: ${C.fmtProb(f.probability)} chance (independent calls, constant success rate). An estimate, not a guarantee.</p></div>`;
  }

  /* ============================ probability ============================ */
  function syncProb(a) {
    if (dirty.pb) return;
    set('#pb-success', a.S); set('#pb-total', a.T); set('#pb-remaining', a.N); set('#pb-p', a.futureSla); set('#pb-target', a.target);
  }
  function renderProb() {
    const T = clampNum($('#pb-total'), { int: true, max: 1e9 }); let Sx = clampNum($('#pb-success'), { int: true, max: 1e9 });
    const msg = $('#pb-msg'); msg.textContent = '';
    if (Sx > T) { Sx = T; msg.textContent = 'Successful calls cannot exceed total calls — capped.'; }
    const N = clampNum($('#pb-remaining'), { int: true, max: 200000 }), pp = clampNum($('#pb-p'), { max: 100 }), target = clampNum($('#pb-target'), { max: 100, def: 90 });
    const r = C.probabilityOfTarget({ T, S: Sx, N, target, p: pp / 100 });
    const level = r.probability >= 0.75 ? 'green' : r.probability >= 0.3 ? 'yellow' : 'red';
    $('#pbOut').innerHTML = `<div class="big" style="color:var(--${level === 'yellow' ? 'yellow' : level})">${C.fmtProb(r.probability, 2)}</div>
      <p class="muted">Estimated probability of reaching ${p2(target)} — <em>not</em> a guarantee.</p>
      <dl class="results">
      <div><dt>Successful calls needed (K)</dt><dd>${n0(r.K)} of ${n0(N)}</dd></div>
      <div><dt>Required SLA on remaining calls</dt><dd>${N > 0 ? p2(C.requiredForTarget({ T, S: Sx, N, target }).requiredPct) : '—'}</dd></div>
      <div><dt>Assumed per-call success probability</dt><dd>${pp}%</dd></div>
      <div><dt>Expected month-end SLA</dt><dd>${p2(r.expectedFinalPct)}</dd></div>
      <div><dt>Likely range (90% of outcomes)</dt><dd>${p2(r.range90.low)} – ${p2(r.range90.high)}</dd></div>
      <div><dt>Best case (all remaining calls succeed)</dt><dd>${p2(r.bestCasePct)}</dd></div>
      <div><dt>Worst case (none succeed)</dt><dd>${p2(r.worstCasePct)}</dd></div></dl>
      <p class="muted small">Model: X ~ Binomial(N=${n0(N)}, P=${pp}%); probability = P(X ≥ ${n0(r.K)}). Assumes independent calls and a constant per-call success probability.</p>`;
    $('#pbTable tbody').innerHTML = [90, 92, 95, 98, 100].map((f) => { const x = C.probabilityOfTarget({ T, S: Sx, N, target, p: f / 100 }); return `<tr><td>${f}%</td><td class="r">${n0(x.K)}</td><td class="r">${p2(x.expectedFinalPct)}</td><td class="r"><b>${C.fmtProb(x.probability, 2)}</b></td></tr>`; }).join('');
    const pts = []; for (let f = 80; f <= 100.0001; f += 0.5) pts.push([f, C.probabilityOfTarget({ T, S: Sx, N, target, p: f / 100 }).probability * 100]);
    lineChart($('#pbChart'), { series: [{ name: 'Probability', color: PAL[0], pts, width: 2.6 }], vlines: [{ x: pp >= 80 ? pp : 80, label: `${pp}%`, color: '#e03131' }], x0: 80, x1: 100, y0: 0, y1: 100, yStep: 25, xTicks: [80, 85, 90, 95, 100], xFmt: (x) => x + '%', xFmt2: (x) => `${x}% future SLA`, yFmt: (y) => y + '%', yFmt2: (y) => y.toFixed(1) + '%', height: 240, label: 'Probability by future SLA' });
  }

  /* ============================== what-if ============================== */
  const wi = { calls: 500, fut: 95, tgt: 90 };
  function bindPair(rId, nId, key, opt) {
    const r = $(rId), n = $(nId);
    const apply = (v, src) => { wi[key] = v; if (src !== r) r.value = v; if (src !== n) n.value = v; dirty.wi = true; renderWhatIf(); };
    r.addEventListener('input', () => apply(+r.value, r));
    n.addEventListener('input', () => apply(clampNum(n, opt), n));
  }
  function syncWhatIf(a) {
    if (dirty.wi) return;
    wi.calls = a.N; wi.fut = a.futureSla; wi.tgt = a.target; wiWrite();
  }
  function wiWrite() { ['calls', 'fut', 'tgt'].forEach((k) => { const id = { calls: 'calls', fut: 'fut', tgt: 'tgt' }[k]; $(`#wi-${id}-r`).value = wi[k]; $(`#wi-${id}-n`).value = wi[k]; }); }
  function renderWhatIf() {
    const a = A;
    $('#wiBase').textContent = `Starting from ${n0(a.T)} calls and ${n0(a.S)} successful in ${S.month} (${p2(a.currentSla)}).`;
    const r = C.scenario({ T: a.T, S: a.S, N: Math.floor(wi.calls), target: wi.tgt, futurePct: wi.fut });
    const exp = r.future ? r.future.expectedSuccess : 0;
    const margin = r.future ? r.future.finalPct - wi.tgt : null;
    const hit = r.future && r.T + r.N > 0 && C.toUnits(wi.tgt) * (r.T + r.N) <= C.SCALE * (r.S + exp) + 1e-6;
    $('#wiStatus').innerHTML = a.T + Math.floor(wi.calls) === 0 ? badge({ level: 'none', label: 'No data' }) : hit ? '<span class="badge green">✔ Target achieved</span>' : '<span class="badge red">✖ Target missed</span>';
    const row = (l, v, sub = '') => `<div><dt>${l}</dt><dd>${v}${sub ? `<small>${sub}</small>` : ''}</dd></div>`;
    $('#wiOut').innerHTML = [
      row('Expected successful calls', n0(exp), `of ${n0(wi.calls)} remaining`),
      row('Expected missed-SLA calls', n0(wi.calls - exp)),
      row('Projected final monthly SLA', r.future ? p2(r.future.finalPct) : '—'),
      row('Safety margin vs target', margin === null ? '—' : (margin >= 0 ? '+' : '−') + Math.abs(margin).toFixed(2) + ' pp', margin === null ? '' : margin >= 0 ? 'above target' : 'below target'),
      row('Required SLA for target', r.N > 0 ? (r.requiredPct <= 0 ? '0.00% (secured)' : p2(r.requiredPct)) : '—', r.N > 0 && !r.feasible ? 'impossible with this volume' : ''),
      row('Probability of target (model)', r.T + r.N ? C.fmtProb(r.prob.probability) : '—', 'independent calls, constant rate'),
    ].join('');
    $('#wiSentence').textContent = r.future ? `If you receive ${n0(wi.calls)} more calls and maintain ${wi.fut}% SLA, you finish the month at ${p2(r.future.finalPct)} — ${hit ? 'meeting' : 'missing'} the ${p2(wi.tgt)} target ${margin >= 0 ? 'with a ' : 'by '}${Math.abs(margin).toFixed(2)} percentage-point ${margin >= 0 ? 'margin' : 'shortfall'}.` : 'No calls to project.';
  }

  /* ============================== skills =============================== */
  function renderSkills(a) {
    const colors = {}; a.skills.forEach((s, i) => { colors[s.name] = PAL[i % PAL.length]; });
    const segs = a.skills.map((s) => `<span style="width:${s.contributionPts}%;background:${colors[s.name]}" title="${esc(s.name)}: ${s.contributionPts.toFixed(2)} pts">${s.contributionPts > 6 ? s.contributionPts.toFixed(1) : ''}</span>`).join('');
    $('#contribBar').innerHTML = a.T ? `<div class="stack">${segs}</div><div class="stack-legend">${a.skills.map((s) => `<span><i style="background:${colors[s.name]}"></i>${esc(s.name)} ${s.contributionPts.toFixed(2)} pts</span>`).join('')}<span>Overall ${p2(a.currentSla)} · gap to ${p2(a.target)}: ${a.gap > 0 ? a.gap.toFixed(2) + ' pts' : 'none'}</span></div>` : '<p class="muted">No data for this month.</p>';
    $('#skillCards').innerHTML = a.skills.map((s) => `<div class="card skill-card"><h3 style="color:${colors[s.name]}">${esc(s.name)}</h3>
      <div class="bar" style="height:16px"><span style="width:${s.sla ?? 0}%;background:${s.sla >= a.target ? 'var(--green)' : 'var(--red)'}"></span></div>
      <dl class="results"><div><dt>SLA</dt><dd>${p2(s.sla)}</dd></div><div><dt>Calls</dt><dd>${n0(s.total)}<small>${s.shareOfCalls.toFixed(1)}% of all calls</small></dd></div>
      <div><dt>Successful</dt><dd>${n0(s.success)}</dd></div><div><dt>Missed</dt><dd>${n0(s.missed)}<small>${s.shareOfMisses === null ? '' : s.shareOfMisses.toFixed(1) + '% of all misses'}</small></dd></div>
      <div><dt>Contribution to overall SLA</dt><dd>${s.contributionPts.toFixed(2)} pts</dd></div>
      <div><dt>Overall SLA if this skill hit target</dt><dd>${p2(s.overallIfAtTarget)}</dd></div>
      <div><dt>Consecutive successes for this skill to reach target</dt><dd>${s.minConsecutive === Infinity ? 'Never' : n0(s.minConsecutive)}</dd></div>
      <div><dt>Days with calls</dt><dd>${s.days}</dd></div></dl></div>`).join('') || '<div class="card"><p class="muted">No data for this month.</p></div>';
    const dim = C.daysInMonth(S.month);
    const series = a.skills.map((s) => ({ name: s.name, color: colors[s.name], width: 2, dots: true, pts: monthRecords().filter((r) => r.skill === s.name && r.total > 0).sort((x, y) => x.date.localeCompare(y.date)).map((r) => [dayOf(r.date), (r.success / r.total) * 100]) }));
    legend($('#skillLegend'), series);
    if (!series.length) { $('#skillChart').innerHTML = ''; return; }
    lineChart($('#skillChart'), { series, refs: [{ y: a.target, label: `Target ${a.target}%`, color: '#e03131' }], x0: 1, x1: dim, y0: 0, y1: 100, yStep: 20, xTicks: Array.from({ length: dim }, (_, i) => i + 1).filter((d) => d === 1 || d % 5 === 0 || d === dim), xFmt2: dayLabel, yFmt: (y) => y + '%', yFmt2: (y) => y.toFixed(2) + '%', label: 'Daily SLA by skill' });
  }

  /* =============================== import ============================== */
  function plan(p) {
    const items = I.classify(p.parsed, state.records, S.month);
    const dec = (it) => p.decisions[it.key] || p.defaultDecision;
    const inMonth = items.filter((i) => !i.outside);
    const dups = inMonth.filter((i) => i.existing);
    const fresh = inMonth.filter((i) => !i.existing);
    const toReplace = dups.filter((i) => dec(i) === 'replace');
    const needReview = [...fresh, ...toReplace].filter((i) => i.rec.needsReview);
    const unresolved = needReview.filter((i) => { const v = p.resolutions[i.key]; return v === undefined || v === '' || !Number.isInteger(+v) || +v < 0 || +v > i.rec.total; });
    const importable = fresh.length + toReplace.length - unresolved.length;
    return { items, dec, inMonth, dups, fresh, toReplace, needReview, unresolved, importable, outside: items.filter((i) => i.outside) };
  }
  function renderPending() {
    const box = $('#pending');
    box.innerHTML = state.pending.map((p) => {
      const pl = plan(p), r = p.parsed;
      const calls = pl.inMonth.reduce((a, i) => a + i.rec.total, 0);
      const months = Object.keys(r.months);
      const switchBtn = r.dominantMonth && r.dominantMonth !== S.month ? `<div class="alert warn">This report is mostly dated <b>${r.dominantMonth}</b>, but the reporting month is <b>${esc(S.month)}</b>. <button class="btn small" data-act="switch" data-id="${p.id}" data-month="${r.dominantMonth}">Switch to ${r.dominantMonth}</button></div>` : '';
      const errs = r.errors.length ? `<div class="alert err"><b>${r.errors.length} validation error${r.errors.length === 1 ? '' : 's'}</b> — these rows will not be imported:<ul>${r.errors.slice(0, 12).map((e) => `<li>${esc(e.loc)}: ${esc(e.message)}</li>`).join('')}${r.errors.length > 12 ? `<li>…and ${r.errors.length - 12} more</li>` : ''}</ul></div>` : '';
      const warns = r.warnings.length ? `<div class="alert warn"><ul>${r.warnings.slice(0, 6).map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>` : '';
      const outside = pl.outside.length ? `<div class="alert warn">${pl.outside.length} record${pl.outside.length === 1 ? '' : 's'} dated outside ${esc(S.month)} will be ignored (${[...new Set(pl.outside.map((i) => i.rec.date.slice(0, 7)))].join(', ')}).</div>` : '';
      const dupTable = pl.dups.length ? `<h3>Duplicates <small class="muted">(same Date + Skill already stored — choose one; records are never added together)</small></h3>
        <div class="btn-row"><button class="btn small" data-act="all-replace" data-id="${p.id}">Replace all</button><button class="btn small" data-act="all-skip" data-id="${p.id}">Skip all</button></div>
        <div class="table-wrap"><table><thead><tr><th>Date</th><th>Skill</th><th class="r">Stored calls / succ.</th><th class="r">New calls / succ.</th><th>Action</th></tr></thead><tbody>${pl.dups.map((i) => `<tr><td>${i.rec.date}</td><td>${esc(i.rec.skill)}</td><td class="r">${i.existing.total} / ${i.existing.success}</td><td class="r">${i.rec.total} / ${i.rec.success ?? '?'}${i.identical ? ' <span class="chip">identical</span>' : ''}</td>
        <td><label style="flex-direction:row;gap:10px;color:inherit"><span><input type="radio" style="width:auto" name="d-${p.id}-${esc(i.key)}" data-act="dec" data-id="${p.id}" data-key="${esc(i.key)}" value="skip" ${pl.dec(i) === 'skip' ? 'checked' : ''}> Skip</span><span><input type="radio" style="width:auto" name="d-${p.id}-${esc(i.key)}" data-act="dec" data-id="${p.id}" data-key="${esc(i.key)}" value="replace" ${pl.dec(i) === 'replace' ? 'checked' : ''}> Replace</span></label></td></tr>`).join('')}</tbody></table></div>` : '';
      const revTable = pl.needReview.length ? `<h3>Needs review <small class="muted">(successful calls could not be determined reliably — enter them, or the record is left out)</small></h3>
        <div class="table-wrap"><table><thead><tr><th>Date</th><th>Skill</th><th class="r">Calls</th><th>Why</th><th>Successful calls</th></tr></thead><tbody>${pl.needReview.map((i) => `<tr><td>${i.rec.date}</td><td>${esc(i.rec.skill)}</td><td class="r">${i.rec.total}</td><td style="white-space:normal">${esc(i.rec.reviewReason)}</td><td><input type="number" min="0" max="${i.rec.total}" step="1" style="width:100px" data-act="res" data-id="${p.id}" data-key="${esc(i.key)}" value="${esc(p.resolutions[i.key] ?? '')}" placeholder="0–${i.rec.total}"></td></tr>`).join('')}</tbody></table></div>` : '';
      const recTable = `<details><summary>All ${r.records.length} parsed records</summary><div class="table-wrap"><table><thead><tr><th>Date</th><th>Skill</th><th class="r">Calls</th><th class="r">Successful</th><th class="r">SLA</th><th>Status</th></tr></thead><tbody>${pl.items.map((i) => `<tr><td>${i.rec.date}</td><td>${esc(i.rec.skill)}</td><td class="r">${i.rec.total}</td><td class="r">${i.rec.success ?? '?'}</td><td class="r">${i.rec.success !== null ? p2(C.slaPct(i.rec.success, i.rec.total)) : '—'}</td><td>${i.outside ? 'outside month' : i.existing ? 'duplicate' : i.rec.needsReview ? 'review' : i.rec.inferred ? 'new (success inferred)' : 'new'}</td></tr>`).join('')}</tbody></table></div></details>`;
      return `<div class="card preview"><div class="pv-head"><h2>Import preview: ${esc(p.filename)}</h2><span class="muted small">${r.sheets.length} sheet${r.sheets.length === 1 ? '' : 's'}</span></div>
        <div class="pv-grid"><div><b>${r.period ? `${r.period.start} → ${r.period.end}` : '—'}</b><span>Reporting period</span></div><div><b>${r.records.length}</b><span>Records found</span></div><div><b>${n0(calls)}</b><span>Total calls (${esc(S.month)})</span></div>
        <div><b>${pl.fresh.length}</b><span>New</span></div><div><b>${pl.dups.length}</b><span>Duplicates</span></div><div><b>${r.errors.length}</b><span>Validation errors</span></div><div><b>${r.ignored}</b><span>Summary/blank rows ignored</span></div></div>
        <div>${r.skills.map((s) => `<span class="chip">${esc(s)}</span>`).join('') || '<span class="muted">No skills detected</span>'}</div>
        ${switchBtn}${errs}${warns}${outside}${dupTable}${revTable}${recTable}
        <div class="btn-row"><button class="btn primary" data-act="confirm" data-id="${p.id}" ${pl.importable <= 0 ? 'disabled' : ''}>Confirm Import${pl.importable > 0 ? ` (${pl.importable} record${pl.importable === 1 ? '' : 's'})` : ''}</button><button class="btn" data-act="cancel" data-id="${p.id}">Cancel Import</button>
        <span class="muted small">${pl.importable <= 0 ? 'Nothing to import yet.' : `${pl.fresh.length - pl.unresolved.filter((i) => !i.existing).length} new · ${pl.toReplace.length - pl.unresolved.filter((i) => i.existing).length} replaced · ${pl.dups.length - pl.toReplace.length} duplicates skipped${pl.unresolved.length ? ` · ${pl.unresolved.length} left out (unresolved)` : ''}`}</span></div></div>`;
    }).join('');
  }
  function bindImport() {
    const drop = $('#drop'), fi = $('#fileInput');
    drop.onclick = () => { state.replaceMode = false; fi.click(); };
    drop.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fi.click(); } };
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => handleFiles([...e.dataTransfer.files]));
    fi.onchange = () => { handleFiles([...fi.files]); fi.value = ''; };
    window.addEventListener('dragover', (e) => e.preventDefault()); window.addEventListener('drop', (e) => { if (!e.target.closest('#drop')) e.preventDefault(); });
    const pend = $('#pending');
    pend.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'); if (!b || b.tagName === 'INPUT') return;
      const p = state.pending.find((x) => x.id === b.dataset.id); if (!p) return;
      const act = b.dataset.act;
      if (act === 'cancel') { state.pending = state.pending.filter((x) => x !== p); renderPending(); toast('Import cancelled — nothing was saved'); }
      else if (act === 'switch') { S.month = b.dataset.month; S.asOf = ''; saveSettings(); resetForm(); dirty.rc = dirty.pb = dirty.wi = false; renderAll(); }
      else if (act === 'all-replace' || act === 'all-skip') { p.defaultDecision = act === 'all-replace' ? 'replace' : 'skip'; p.decisions = {}; renderPending(); }
      else if (act === 'confirm') confirmImport(p);
    });
    pend.addEventListener('change', (e) => {
      const t = e.target; if (!t.dataset || !t.dataset.act) return;
      const p = state.pending.find((x) => x.id === t.dataset.id); if (!p) return;
      if (t.dataset.act === 'dec') p.decisions[t.dataset.key] = t.value;
      if (t.dataset.act === 'res') p.resolutions[t.dataset.key] = t.value;
      clearTimeout(window.__rp); window.__rp = setTimeout(renderPending, 0); // never re-render inside a blur/change event
    });
    $('#historyTable').addEventListener('click', (e) => {
      const d = e.target.closest('[data-delimp]'), rp = e.target.closest('[data-replace]');
      if (d) {
        const im = state.imports.find((x) => x.id === d.dataset.delimp);
        const n = state.records.filter((r) => r.importId === im.id).length;
        if (confirm(`Delete this import and the ${n} record(s) it currently contributes? Records from other imports are untouched.`)) {
          state.records = state.records.filter((r) => r.importId !== im.id); state.imports = state.imports.filter((x) => x.id !== im.id); persist(); renderAll(); toast('Import deleted');
        }
      }
      if (rp) { state.replaceMode = true; toast('Choose the corrected report — duplicates will default to Replace'); $('#fileInput').click(); }
    });
    $('#expCsv').onclick = exportCsv; $('#expXlsx').onclick = exportXlsx; $('#expBackup').onclick = exportBackup;
    $('#restoreBtn').onclick = () => $('#restoreInput').click();
    $('#restoreInput').onchange = async (e) => {
      const f = e.target.files[0]; e.target.value = ''; if (!f) return;
      const res = I.parseBackup(await f.text());
      if (res.error) return toast(res.error);
      if (!confirm(`Restore backup with ${res.records.length} records and ${res.imports.length} import entries? This REPLACES all current data.`)) return;
      state.records = res.records; state.imports = res.imports;
      if (res.settings) { S = { ...DEFAULTS, ...res.settings }; saveSettings(); }
      persist(); renderAll(); toast('Backup restored');
    };
    $('#delMonth').onclick = () => {
      const n = monthRecords().length;
      if (n && confirm(`Delete all ${n} records for ${S.month}? Other months are not affected.`)) { state.records = state.records.filter((r) => r.date.slice(0, 7) !== S.month); persist(); renderAll(); toast('Month cleared'); }
    };
  }
  async function handleFiles(files) {
    if (!files.length) return;
    const replaceMode = !!state.replaceMode; state.replaceMode = false;
    for (const f of files) {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (!['xlsx', 'xls', 'csv'].includes(ext)) { toast(`${f.name}: unsupported file type (use .xlsx, .xls or .csv).`); continue; }
      if (typeof XLSX === 'undefined') { toast('The Excel library (vendor/xlsx.full.min.js) did not load.'); return; }
      try {
        const sheets = ext === 'csv' ? I.readWorkbook(XLSX, await f.text(), 'string') : I.readWorkbook(XLSX, await f.arrayBuffer(), 'array');
        const parsed = I.parseReport(sheets);
        state.pending.push({ id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), filename: f.name, parsed, decisions: {}, resolutions: {}, defaultDecision: replaceMode ? 'replace' : 'skip' });
      } catch (err) { toast(`Could not read ${f.name}: ${err.message}`); }
    }
    renderPending();
    if (state.pending.length) $('#pending').scrollIntoView({ behavior: 'smooth' });
  }
  function confirmImport(p) {
    const pl = plan(p);
    const decisions = {}; pl.dups.forEach((i) => { decisions[i.key] = pl.dec(i); });
    const res = I.commit({ existing: state.records, items: pl.items, decisions, resolutions: p.resolutions, filename: p.filename, month: S.month });
    if (!res.importRecord.records) { toast('Nothing was imported.'); return; }
    state.records = res.records; state.imports.push(res.importRecord);
    state.pending = state.pending.filter((x) => x !== p);
    persist(); dirty.rc = dirty.pb = dirty.wi = false;
    if (!S.asOf) { /* as-of follows the latest record automatically */ }
    renderAll();
    const s = res.summary;
    toast(`Imported ${p.filename}: ${s.added} added, ${s.replaced} replaced, ${s.skippedDuplicates} duplicates skipped. SLA now ${p2(A.currentSla)}.`);
  }
  function renderHistory(a) {
    $('#impMonth').textContent = S.month;
    const list = state.imports.filter((i) => i.month === S.month).sort((x, y) => y.importedAt.localeCompare(x.importedAt));
    $('#historyEmpty').hidden = list.length > 0;
    $('#historyTable tbody').innerHTML = list.map((i) => `<tr><td>${esc(i.filename)}</td><td>${new Date(i.importedAt).toLocaleString()}</td><td>${i.month}</td><td>${i.periodStart ? `${i.periodStart} → ${i.periodEnd}` : '—'}</td><td style="white-space:normal">${i.skills.map(esc).join(', ')}</td><td class="r">${state.records.filter((r) => r.importId === i.id).length}</td><td class="r">${n0(i.totalCalls)}</td><td class="muted small">${i.added} added · ${i.replaced} replaced · ${i.skipped} skipped</td><td><button class="btn small" data-replace="${esc(i.id)}">Replace…</button><button class="btn small danger" data-delimp="${esc(i.id)}">Delete</button></td></tr>`).join('');
    const dim = C.daysInMonth(S.month), byDay = {};
    monthRecords().forEach((r) => { (byDay[r.date] = byDay[r.date] || new Set()).add(r.skill); });
    const names = allSkillNames();
    $('#coverageSub').textContent = `${Object.keys(byDay).length} of ${dim} days have data · orange = not every skill reported`;
    $('#coverage').innerHTML = C.monthDates(S.month).map((d) => { const dow = C.parseDate(d).getUTCDay(); const sk = byDay[d]; const cls = sk ? (sk.size < names.length ? 'partial' : 'has') : ''; return `<div class="day ${cls} ${dow === 0 || dow === 6 ? 'we' : ''}" title="${d}${sk ? ': ' + [...sk].join(', ') : ': no data'}">${+d.slice(8)}</div>`; }).join('');
  }

  /* ============================== exports ============================== */
  function download(name, blob) { const u = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 2000); }
  function exportCsv() { const rs = monthRecords(); if (!rs.length) return toast('No records to export for ' + S.month); download(`sla-records-${S.month}.csv`, new Blob([C.recordsToCSV(rs)], { type: 'text/csv;charset=utf-8' })); }
  function exportXlsx() {
    const rs = monthRecords().sort((a, b) => a.date.localeCompare(b.date) || a.skill.localeCompare(b.skill)); if (!rs.length) return toast('No records to export for ' + S.month);
    const rows = [['Date', 'Skill', 'Calls', 'Successful Calls', 'Service Level (%)', 'Average Speed of Answer (s)', 'Maximum Queue Wait Time (s)', 'Average Handle Time (s)'], ...rs.map((r) => [r.date, r.skill, r.total, r.success, r.total ? +((r.success / r.total) * 100).toFixed(2) : null, r.asa, r.maxWait, r.aht])];
    const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), S.month); XLSX.writeFile(wb, `sla-records-${S.month}.xlsx`);
  }
  function exportBackup() { download(`sla-backup-${new Date().toISOString().slice(0, 10)}.json`, new Blob([JSON.stringify(I.makeBackup({ records: state.records, imports: state.imports, settings: S }), null, 1)], { type: 'application/json' })); }
  function resetSample() {
    if (!confirm('Replace ALL stored data (every month) with the December 2026 sample data?')) return;
    loadSample(); S.month = '2026-12'; S.asOf = ''; saveSettings(); state.pending = []; dirty.rc = dirty.pb = dirty.wi = false; resetForm(); persist(); renderAll(); toast('Sample data restored');
  }

  /* ============================== settings ============================= */
  function renderSettings() {
    set('#s-target', S.target); set('#s-asof', S.asOf); set('#s-holidays', S.holidays.join(', ')); $('#s-theme').value = S.theme;
    $('#s-workdays').innerHTML = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => `<label><input type="checkbox" data-wd="${i}" ${S.workdays.includes(i) ? 'checked' : ''}>${d}</label>`).join('');
  }
  function bindSettings() {
    const msg = (t) => { $('#s-msg').textContent = t; };
    $('#s-target').addEventListener('input', (e) => { const v = parseFloat(e.target.value); if (!(v >= 0 && v <= 100)) return msg('Target must be between 0 and 100.'); msg(''); S.target = Math.round(v * 100) / 100; saveSettings(); dirty.rc = dirty.pb = dirty.wi = false; renderAll(); });
    $('#s-asof').addEventListener('input', (e) => { const v = e.target.value; if (v && v.slice(0, 7) !== S.month) return msg(`As-of date must be inside ${S.month}.`); msg(''); S.asOf = v; saveSettings(); renderAll(); });
    $('#s-holidays').addEventListener('change', (e) => {
      const parts = e.target.value.split(',').map((x) => x.trim()).filter(Boolean); const bad = parts.filter((x) => !C.parseDate(x));
      if (bad.length) return msg('Invalid date(s): ' + bad.join(', ')); msg(''); S.holidays = parts; saveSettings(); renderAll();
    });
    $('#s-workdays').addEventListener('change', (e) => { S.workdays = $$('#s-workdays input').filter((x) => x.checked).map((x) => +x.dataset.wd); saveSettings(); renderAll(); });
    $('#s-theme').addEventListener('change', (e) => { S.theme = e.target.value; saveSettings(); applyTheme(); renderAll(); });
    $('#s-sample').onclick = resetSample;
    $('#s-clear').onclick = () => { if (confirm('Delete ALL records and import history in every month? Export a backup first if unsure.')) { state.records = []; state.imports = []; state.pending = []; persist(); renderAll(); toast('All data deleted'); } };
    $('#d-mode').addEventListener('change', (e) => { S.forecastMode = e.target.value; saveSettings(); dirty.rc = dirty.pb = dirty.wi = false; renderAll(); });
    $('#d-override').addEventListener('input', (e) => { const v = e.target.value; S.overrideCalls = v === '' ? null : Math.max(0, Math.floor(+v) || 0); saveSettings(); dirty.rc = dirty.pb = dirty.wi = false; renderAll(); });
    $('#d-future').addEventListener('input', (e) => { const v = parseFloat(e.target.value); if (!(v >= 0 && v <= 100)) return; S.futureSla = v; saveSettings(); dirty.rc = dirty.pb = dirty.wi = false; renderAll(); });
    const mp = $('#monthPick');
    mp.addEventListener('change', () => {
      if (!C.MONTH_RE.test(mp.value)) { toast('Enter the month as YYYY-MM.'); mp.value = S.month; return; }
      S.month = mp.value; S.asOf = ''; saveSettings(); resetForm(); dirty.rc = dirty.pb = dirty.wi = false; renderAll();
    });
  }
  function applyTheme() {
    const dark = S.theme === 'dark' || (S.theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  }

  /* ============================== routing ============================== */
  const TITLES = { dashboard: 'Dashboard', import: 'Weekly Import', tracker: 'Daily Tracker', recovery: 'Recovery Calculator', probability: 'Probability Analysis', whatif: 'What-If Simulator', skills: 'Skill Breakdown', settings: 'Settings' };
  const viewName = () => { const h = location.hash.slice(1); return TITLES[h] ? h : 'dashboard'; };
  function showView() {
    const v = viewName();
    $$('.view').forEach((s) => { s.hidden = s.id !== 'view-' + v; });
    $$('#nav a').forEach((a) => a.classList.toggle('active', a.dataset.view === v));
    $('#viewTitle').textContent = TITLES[v]; $('#sidebar').classList.remove('open');
    renderAll();
  }

  function renderAll() {
    const a = analysis();
    if (document.activeElement !== $('#monthPick')) $('#monthPick').value = S.month;
    const v = viewName();
    const jobs = { dashboard: () => renderDashboard(a), import: () => { renderPending(); renderHistory(a); }, tracker: () => renderTracker(a), recovery: () => { syncRecovery(a); renderRecovery(); }, probability: () => { syncProb(a); renderProb(); }, whatif: () => { syncWhatIf(a); renderWhatIf(); }, skills: () => renderSkills(a), settings: () => renderSettings() };
    jobs[v]();
    if (v !== 'import') $('#impMonth').textContent = S.month;
  }

  function bindCalculators() {
    ['#rc-total', '#rc-success', '#rc-target', '#rc-remaining', '#rc-future', '#rc-days'].forEach((id) => $(id).addEventListener('input', () => { dirty.rc = true; renderRecovery(); }));
    $('#rc-reset').onclick = () => { dirty.rc = false; renderAll(); };
    ['#pb-total', '#pb-success', '#pb-target', '#pb-remaining', '#pb-p'].forEach((id) => $(id).addEventListener('input', () => { dirty.pb = true; renderProb(); }));
    $('#pb-reset').onclick = () => { dirty.pb = false; renderAll(); };
    bindPair('#wi-calls-r', '#wi-calls-n', 'calls', { max: 500000, int: true });
    bindPair('#wi-fut-r', '#wi-fut-n', 'fut', { max: 100 });
    bindPair('#wi-tgt-r', '#wi-tgt-n', 'tgt', { max: 100 });
    $('#wi-preset').onclick = () => { wi.calls = 500; wi.fut = 95; dirty.wi = true; wiWrite(); renderWhatIf(); };
    $('#wi-forecast').onclick = () => { dirty.wi = false; renderAll(); };
  }

  /* ================================ boot =============================== */
  $('#themeBtn').onclick = () => { const dark = document.documentElement.getAttribute('data-theme') === 'dark'; S.theme = dark ? 'light' : 'dark'; saveSettings(); applyTheme(); renderAll(); };
  $('#menuBtn').onclick = () => $('#sidebar').classList.toggle('open');
  window.addEventListener('hashchange', showView);
  window.addEventListener('resize', () => { clearTimeout(window.__rz); window.__rz = setTimeout(renderAll, 120); });
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', applyTheme);
  applyTheme(); bindForm(); bindImport(); bindSettings(); bindCalculators(); resetForm();
  showView();
  init();
})();
