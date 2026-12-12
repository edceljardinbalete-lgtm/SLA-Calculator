/* SLA calculation engine — pure functions, no DOM. Works in the browser (window.SLACalc) and Node (require). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SLACalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Exact integer arithmetic for the target.
   * The target percentage is rounded to 0.01% and kept as an integer
   * number of "basis points" (90% -> 9000, scale 10000). Required call
   * counts are then computed with integers only, so 116.0000001 can never
   * appear because of binary floating point (0.9 * 584 is inexact).
   * ------------------------------------------------------------------ */
  const SCALE = 10000;
  const toUnits = (targetPct) => Math.round(Number(targetPct) * 100);
  const ceilDiv = (n, d) => Math.ceil(n / d) + 0; // "+ 0" turns -0 into 0

  const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  /* ----------------------------- basics ----------------------------- */

  /** A. Current SLA % = successful / total * 100 (null when no calls). */
  function slaPct(success, total) {
    return total > 0 ? (success / total) * 100 : null;
  }

  /**
   * B/C. Required remaining SLA and minimum additional successful calls.
   * T = current calls, S = current successful, N = remaining calls.
   */
  function requiredForTarget({ T, S, N, target }) {
    const tp = toUnits(target);
    const num = tp * (T + N) - SCALE * S; // (target*(T+N) - S) scaled by SCALE
    const rawRequired = ceilDiv(num, SCALE); // may be <= 0 when already safe
    const required = Math.max(0, rawRequired);
    const requiredPct = N > 0 ? (num / (SCALE * N)) * 100 : null; // unrounded, may be <0 or >100
    const feasible = N > 0 ? required <= N : required === 0;
    const maxMissed = feasible ? N - required : null; // allowed misses among the N remaining calls
    return { required, rawRequired, requiredPct, feasible, maxMissed };
  }

  /**
   * E. Minimum consecutive successful calls needed to reach the target
   * (all future calls meet SLA). 0 if already at/above; Infinity for a 100% target.
   */
  function minConsecutiveCalls({ T, S, target }) {
    const tp = toUnits(target);
    const num = tp * T - SCALE * S;
    if (num <= 0) return 0;
    const den = SCALE - tp;
    if (den <= 0) return Infinity;
    return ceilDiv(num, den);
  }

  /** How many extra missed calls (no further successes) can be absorbed while staying >= target. */
  function missBuffer({ T, S, target }) {
    const tp = toUnits(target);
    const num = SCALE * S - tp * T;
    if (num < 0) return 0;
    if (tp <= 0) return Infinity;
    return Math.floor(num / tp);
  }

  /** D. Projected final SLA % (expected successes may be fractional; not rounded). */
  function projectFinal({ T, S, N, futurePct }) {
    const total = T + N;
    if (total <= 0) return null;
    const expectedSuccess = (N * futurePct) / 100;
    return { expectedSuccess, finalPct: ((S + expectedSuccess) / total) * 100, total };
  }

  /* ------------------------ binomial probability --------------------- */
  // Log-factorial table built by cumulative summation of logs: stable, no big factorials.
  const logFact = [0];
  function ensureLogFact(n) {
    for (let i = logFact.length; i <= n; i++) logFact.push(logFact[i - 1] + Math.log(i));
  }
  function logPmf(n, k, p) {
    ensureLogFact(n);
    return logFact[n] - logFact[k] - logFact[n - k] + k * Math.log(p) + (n - k) * Math.log1p(-p);
  }

  /** P(X >= k) for X ~ Binomial(n, p). Sums whichever tail is smaller to avoid cancellation. */
  function binomSF(n, k, p) {
    if (k <= 0) return 1;
    if (k > n) return 0;
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    let sum = 0;
    if (k > n * p) {
      for (let i = k; i <= n; i++) sum += Math.exp(logPmf(n, i, p));
      return Math.min(1, sum);
    }
    for (let i = 0; i < k; i++) sum += Math.exp(logPmf(n, i, p));
    return Math.max(0, 1 - sum);
  }

  /** Smallest x such that P(X <= x) >= q. */
  function binomQuantile(n, p, q) {
    if (n <= 0 || p <= 0) return 0;
    if (p >= 1) return n;
    let cum = 0;
    for (let i = 0; i <= n; i++) {
      cum += Math.exp(logPmf(n, i, p));
      if (cum >= q - 1e-12) return i;
    }
    return n;
  }

  /** Probability of reaching the target given N remaining calls with per-call success prob. P. */
  function probabilityOfTarget({ T, S, N, target, p }) {
    const req = requiredForTarget({ T, S, N, target });
    let probability;
    if (req.required === 0) probability = 1; // target already secured whatever happens
    else if (N <= 0) probability = 0;
    else probability = binomSF(N, req.required, p);
    const total = T + N;
    const fin = (x) => (total > 0 ? ((S + x) / total) * 100 : null);
    const lo = N > 0 ? binomQuantile(N, p, 0.05) : 0;
    const hi = N > 0 ? binomQuantile(N, p, 0.95) : 0;
    return {
      probability,
      K: req.required,
      N,
      expectedFinalPct: fin(N * p),
      bestCasePct: fin(N), // every remaining call meets SLA
      worstCasePct: fin(0), // no remaining call meets SLA
      range90: { low: fin(lo), high: fin(hi) }, // central 90% interval of the model
    };
  }

  /* ------------------------------ dates ------------------------------ */
  const parseDate = (s) => {
    if (!DATE_RE.test(s)) return null;
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? dt : null;
  };
  const fmtDate = (dt) => dt.toISOString().slice(0, 10);
  const daysInMonth = (ym) => {
    const [y, m] = ym.split('-').map(Number);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  };
  const monthDates = (ym) => Array.from({ length: daysInMonth(ym) }, (_, i) => `${ym}-${String(i + 1).padStart(2, '0')}`);
  const isWorkday = (dateStr, workdays, holidays) =>
    workdays.includes(parseDate(dateStr).getUTCDay()) && !(holidays || []).includes(dateStr);

  /** Dates of the REPORTING month strictly after asOf (never the computer's clock). */
  function remainingDates(month, asOf) {
    return monthDates(month).filter((d) => !asOf || d > asOf);
  }

  /* ----------------------------- records ----------------------------- */
  const isInt = (v) => typeof v === 'number' && Number.isInteger(v);
  const optNum = (v) => (v === '' || v === null || v === undefined ? null : Number(v));

  /** Validate one record. Returns {ok, errors, record}. */
  function validateRecord(raw, month) {
    const errors = [];
    const date = String(raw.date || '').trim();
    const skill = String(raw.skill || '').trim();
    if (!parseDate(date)) errors.push('Date must be a valid YYYY-MM-DD date.');
    else if (month && date.slice(0, 7) !== month) errors.push(`Date ${date} is outside the reporting month ${month}.`);
    if (!skill) errors.push('Skill is required.');
    else if (skill.length > 80) errors.push('Skill name is too long (max 80 characters).');
    const total = raw.total === '' || raw.total == null ? NaN : Number(raw.total);
    const success = raw.success === '' || raw.success == null ? NaN : Number(raw.success);
    if (!isInt(total) || total < 0) errors.push('Total calls must be a whole number ≥ 0.');
    if (!isInt(success) || success < 0) errors.push('Successful calls must be a whole number ≥ 0.');
    if (isInt(total) && isInt(success) && success > total) errors.push('Successful calls cannot exceed total calls.');
    const metrics = {};
    [['asa', 'Average Speed of Answer'], ['maxWait', 'Max Queue Wait'], ['aht', 'Average Handle Time']].forEach(([k, label]) => {
      const v = optNum(raw[k]);
      if (v !== null && (!Number.isFinite(v) || v < 0)) errors.push(`${label} must be a number ≥ 0 (seconds).`);
      metrics[k] = v;
    });
    return {
      ok: errors.length === 0,
      errors,
      record: { id: raw.id, date, skill, total, success, ...metrics },
    };
  }

  /* ------------------------------- CSV -------------------------------- */
  const CSV_HEADER = ['date', 'skill', 'total_calls', 'successful_calls', 'sla_percent', 'asa_seconds', 'max_queue_wait_seconds', 'aht_seconds'];

  function parseCSV(text) {
    const rows = [];
    let row = [], field = '', inQ = false;
    text = String(text).replace(/^﻿/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inQ) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
        } else field += c;
      } else if (c === '"') inQ = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); field = '';
        if (row.some((x) => x.trim() !== '')) rows.push(row);
        row = [];
      } else field += c;
    }
    if (inQ) throw new Error('Unterminated quoted field.');
    row.push(field);
    if (row.some((x) => x.trim() !== '')) rows.push(row);
    return rows;
  }

  const csvEscape = (v) => {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s) && Number.isNaN(Number(s))) s = "'" + s; // neutralise spreadsheet formulas
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };

  function recordsToCSV(records) {
    const lines = [CSV_HEADER.join(',')];
    [...records]
      .sort((a, b) => a.date.localeCompare(b.date) || a.skill.localeCompare(b.skill))
      .forEach((r) => {
        const pct = r.total > 0 ? ((r.success / r.total) * 100).toFixed(2) : '';
        lines.push([r.date, r.skill, r.total, r.success, pct, r.asa, r.maxWait, r.aht].map(csvEscape).join(','));
      });
    return lines.join('\r\n') + '\r\n';
  }

  /**
   * Parse + validate a CSV. All-or-nothing: if any row is invalid nothing is returned
   * for import, so a bad file can never half-load or double count.
   */
  function importCSV(text, month) {
    let rows;
    try { rows = parseCSV(text); } catch (e) { return { records: [], errors: [e.message] }; }
    if (rows.length < 2) return { records: [], errors: ['File has no data rows.'] };
    const header = rows[0].map((h) => h.trim().toLowerCase());
    const col = (...names) => header.findIndex((h) => names.includes(h));
    const idx = {
      date: col('date'), skill: col('skill'),
      total: col('total_calls', 'total', 'calls'),
      success: col('successful_calls', 'successful', 'success'),
      sla: col('sla_percent', 'sla'),
      asa: col('asa_seconds', 'asa'), maxWait: col('max_queue_wait_seconds', 'max_wait', 'maxwait'),
      aht: col('aht_seconds', 'aht'),
    };
    const missing = [];
    if (idx.date < 0) missing.push('date');
    if (idx.skill < 0) missing.push('skill');
    if (idx.total < 0) missing.push('total_calls');
    if (idx.success < 0 && idx.sla < 0) missing.push('successful_calls (or sla_percent)');
    if (missing.length) return { records: [], errors: [`Missing required column(s): ${missing.join(', ')}.`] };

    const errors = [], records = [], seen = new Set();
    const get = (r, i) => (i >= 0 && i < r.length ? r[i].trim() : '');
    rows.slice(1).forEach((r, n) => {
      const line = n + 2;
      const total = get(r, idx.total);
      let success = get(r, idx.success);
      if (success === '' && idx.sla >= 0 && get(r, idx.sla) !== '') {
        const pct = Number(get(r, idx.sla).replace('%', ''));
        success = Number.isFinite(pct) && Number(total) >= 0 ? String(Math.round((Number(total) * pct) / 100)) : '';
      }
      const v = validateRecord({
        date: get(r, idx.date), skill: get(r, idx.skill), total, success,
        asa: get(r, idx.asa), maxWait: get(r, idx.maxWait), aht: get(r, idx.aht),
      }, month);
      if (!v.ok) { v.errors.forEach((e) => errors.push(`Line ${line}: ${e}`)); return; }
      const key = v.record.date + '|' + v.record.skill.toLowerCase();
      if (seen.has(key)) { errors.push(`Line ${line}: duplicate date + skill (${v.record.date}, ${v.record.skill}).`); return; }
      seen.add(key);
      records.push(v.record);
    });
    return errors.length ? { records: [], errors } : { records, errors: [] };
  }

  /* ----------------------------- sample data ------------------------- */
  const DAYS = Array.from({ length: 12 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`);
  const ADMIN = [[15, 3], [11, 0], [6, 1], [11, 1], [6, 2], [4, 1], [2, 0], [4, 0], [11, 5], [2, 0], [10, 1], [2, 0]];
  const DUNKIN = [46, 55, 60, 53, 28, 25, 38, 50, 47, 54, 38, 6];
  const SKILL_ADMIN = 'US_TUS_Core_Admin';
  const SKILL_DUNKIN = 'US_TUS_Core_Dunkin';
  function sampleRecords() {
    const out = [];
    DAYS.forEach((date, i) => {
      out.push({ id: `s-a-${i}`, date, skill: SKILL_ADMIN, total: ADMIN[i][0], success: ADMIN[i][1], asa: null, maxWait: null, aht: null });
      out.push({ id: `s-d-${i}`, date, skill: SKILL_DUNKIN, total: DUNKIN[i], success: DUNKIN[i], asa: null, maxWait: null, aht: null });
    });
    return out;
  }

  /* ---------------------------- analysis ----------------------------- */
  const sum = (arr, f) => arr.reduce((a, x) => a + f(x), 0);

  /**
   * Compute every metric from records + settings. Pure; call again whenever data changes.
   * settings: {month, target, asOf, forecastMode, overrideCalls, futureSla, workdays, holidays}
   */
  function analyze(allRecords, s) {
    const recs = allRecords.filter((r) => r.date.slice(0, 7) === s.month);
    const T = sum(recs, (r) => r.total);
    const S = sum(recs, (r) => r.success);
    const missed = T - S;

    // daily (all skills combined, call-weighted)
    const byDate = new Map();
    recs.forEach((r) => {
      const d = byDate.get(r.date) || { date: r.date, total: 0, success: 0 };
      d.total += r.total; d.success += r.success; byDate.set(r.date, d);
    });
    const daily = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    let cT = 0, cS = 0;
    daily.forEach((d) => {
      d.sla = slaPct(d.success, d.total);
      cT += d.total; cS += d.success;
      d.cumTotal = cT; d.cumSuccess = cS; d.cumSla = slaPct(cS, cT);
    });

    // forecast
    const lastDate = daily.length ? daily[daily.length - 1].date : null;
    const asOf = s.asOf || lastDate; // null => nothing recorded yet, whole month remains
    const remDates = remainingDates(s.month, asOf);
    const remCalendarDays = remDates.length;
    const remWorkingDays = remDates.filter((d) => isWorkday(d, s.workdays, s.holidays)).length;
    const recordedDays = daily.length;
    const calendarAvg = recordedDays ? T / recordedDays : 0;
    const workedDays = daily.filter((d) => isWorkday(d.date, s.workdays, s.holidays));
    let avgDaily, basisDays, fallback = false;
    if (s.forecastMode === 'working') {
      if (workedDays.length) { avgDaily = sum(workedDays, (d) => d.total) / workedDays.length; basisDays = workedDays.length; }
      else { avgDaily = calendarAvg; basisDays = recordedDays; fallback = true; }
    } else { avgDaily = calendarAvg; basisDays = recordedDays; }
    const remainingDays = s.forecastMode === 'working' ? remWorkingDays : remCalendarDays;
    const projectedCalls = Math.round(avgDaily * remainingDays);
    const hasOverride = s.overrideCalls !== null && s.overrideCalls !== undefined && s.overrideCalls !== '';
    const N = hasOverride ? Math.max(0, Math.floor(Number(s.overrideCalls))) : projectedCalls;

    const target = s.target;
    const req = requiredForTarget({ T, S, N, target });
    const minConsec = minConsecutiveCalls({ T, S, target });
    const currentSla = slaPct(S, T);
    const future = projectFinal({ T, S, N, futurePct: s.futureSla });
    const prob = probabilityOfTarget({ T, S, N, target, p: s.futureSla / 100 });

    // skills
    const names = [...new Set(recs.map((r) => r.skill))].sort();
    const skills = names.map((name) => {
      const rs = recs.filter((r) => r.skill === name);
      const t = sum(rs, (r) => r.total), sc = sum(rs, (r) => r.success);
      return {
        name, total: t, success: sc, missed: t - sc, sla: slaPct(sc, t), days: new Set(rs.map((r) => r.date)).size,
        shareOfCalls: T ? (t / T) * 100 : null,
        contributionPts: T ? (sc / T) * 100 : null, // points of the overall SLA supplied by this skill
        shareOfMisses: missed ? ((t - sc) / missed) * 100 : null,
        overallIfAtTarget: T ? ((S - sc + (t * target) / 100) / T) * 100 : null,
        minConsecutive: minConsecutiveCalls({ T: t, S: sc, target }),
      };
    });

    // metrics (call-weighted where it makes sense)
    const wavg = (key) => {
      const w = recs.filter((r) => r[key] !== null && r[key] !== undefined && r.total > 0);
      const tw = sum(w, (r) => r.total);
      return tw ? sum(w, (r) => r[key] * r.total) / tw : null;
    };
    const waits = recs.filter((r) => r.maxWait !== null && r.maxWait !== undefined);

    const a = {
      month: s.month, target, T, S, missed, currentSla, gap: currentSla === null ? null : target - currentSla,
      daily, recordedDays, lastDate, asOf,
      remCalendarDays, remWorkingDays, remainingDays, mode: s.forecastMode, avgDaily, basisDays, fallback,
      projectedCalls, hasOverride, N,
      required: req.required, rawRequired: req.rawRequired, requiredPct: req.requiredPct,
      feasible: req.feasible, maxMissed: req.maxMissed, minConsec,
      buffer: currentSla !== null && currentSla >= target ? missBuffer({ T, S, target }) : null,
      futureSla: s.futureSla, future, prob, skills,
      metrics: { asa: wavg('asa'), aht: wavg('aht'), maxWait: waits.length ? Math.max(...waits.map((r) => r.maxWait)) : null },
    };
    a.status = statusOf(a);
    a.recommendations = recommend(a);
    return a;
  }

  /** Compute one what-if scenario from explicit inputs (used by the calculators). */
  function scenario({ T, S, N, target, futurePct }) {
    const req = requiredForTarget({ T, S, N, target });
    const a = {
      T, S, N, target, missed: T - S, currentSla: slaPct(S, T), futureSla: futurePct,
      required: req.required, rawRequired: req.rawRequired, requiredPct: req.requiredPct,
      feasible: req.feasible, maxMissed: req.maxMissed,
      minConsec: minConsecutiveCalls({ T, S, target }),
      future: projectFinal({ T, S, N, futurePct }),
      prob: probabilityOfTarget({ T, S, N, target, p: futurePct / 100 }),
    };
    a.gap = a.currentSla === null ? null : target - a.currentSla;
    a.status = statusOf(a);
    return a;
  }

  /** green / yellow / red / none with a plain-language label. */
  function statusOf(a) {
    if (a.T === 0) return { level: 'none', label: 'No data', detail: 'Add daily records to see your status.' };
    const met = a.currentSla !== null && toUnits(a.target) * a.T <= SCALE * a.S;
    if (a.N === 0) {
      return met
        ? { level: 'green', label: 'On track', detail: 'Target met and no remaining calls are projected.' }
        : { level: 'red', label: 'Target impossible', detail: 'No remaining calls are projected, so the SLA cannot change.' };
    }
    if (!a.feasible) return { level: 'red', label: 'Target impossible', detail: 'Target mathematically impossible under the current call-volume projection.' };
    if (a.required === 0) return { level: 'green', label: 'On track', detail: 'Target is secured even if every remaining call missed SLA.' };
    if (a.future && a.future.finalPct >= a.target - 1e-9) return { level: 'green', label: 'On track', detail: 'At the assumed future SLA the month ends at or above target.' };
    return { level: 'yellow', label: 'At risk', detail: 'Reachable, but the assumed future SLA falls short of what is required.' };
  }

  /** Three-tier feasibility, deliberately kept separate from probability. */
  function feasibility(a) {
    return {
      mathematical: a.T === 0 ? null : a.minConsec !== Infinity,
      underVolume: a.T === 0 ? null : a.feasible,
      likely: a.T === 0 || !a.feasible ? false : a.prob.probability >= 0.5,
      probability: a.prob.probability,
    };
  }

  /* -------------------------- recommendations ------------------------ */
  const pct2 = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(2) + '%');
  /** Probability as text that never claims certainty: 100% only when truly certain. */
  const fmtProb = (p, d = 1) => (p >= 1 ? '100%' : p <= 0 ? '0%' : p > 1 - 0.5 * Math.pow(10, -d) ? `>${(100 - Math.pow(10, -d)).toFixed(d)}%` : p < 0.5 * Math.pow(10, -d) / 100 * 100 ? `<${Math.pow(10, -d).toFixed(d)}%` : (p * 100).toFixed(d) + '%');
  const int = (v) => Math.round(v).toLocaleString('en-US');

  function recommend(a) {
    const out = [];
    const push = (type, text) => out.push({ type, text });
    if (a.T === 0) {
      push('info', `No calls are recorded for ${a.month}. Add daily records in the Daily Tracker to see calculations.`);
      return out;
    }
    const t = pct2(a.target);
    const gap = Math.abs(a.gap);
    if (a.gap > 1e-9 && a.required >= 0 && toUnits(a.target) * a.T > SCALE * a.S) {
      push('bad', `Your current SLA is ${pct2(a.currentSla)}, which is ${gap.toFixed(2)} percentage points below your monthly target of ${t}.`);
    } else if (toUnits(a.target) * a.T === SCALE * a.S) {
      push('good', `Your current SLA is exactly at the ${t} target. Any missed call will drop you below it until it is offset by successes.`);
    } else {
      push('good', `Your current SLA is ${pct2(a.currentSla)}, which is ${gap.toFixed(2)} percentage points above your monthly target of ${t}.`);
    }
    if (a.minConsec === Infinity) {
      push('bad', `A ${t} target cannot be reached again once a call has missed SLA.`);
    } else if (a.minConsec > 0) {
      push('info', `You need at least ${int(a.minConsec)} consecutive successful calls to reach ${t}.`);
    } else if (a.buffer !== null && Number.isFinite(a.buffer)) {
      push('good', `You can absorb up to ${int(a.buffer)} additional missed call${a.buffer === 1 ? '' : 's'} (with no further successes) before dropping below ${t}.`);
    }
    if (a.N === 0) {
      push('info', `No remaining calls are projected (${a.hasOverride ? 'manual override' : `${a.remainingDays} remaining ${a.mode} day${a.remainingDays === 1 ? '' : 's'}`}), so the month would finish at ${pct2(a.currentSla)}.`);
    } else if (!a.feasible) {
      push('bad', `Target mathematically impossible under the current call-volume projection: ${int(a.required)} more successful calls are needed but only ${int(a.N)} calls are projected. Even 100% on every remaining call finishes at ${pct2(a.prob.bestCasePct)}.`);
    } else if (a.required === 0) {
      push('good', `With ${int(a.N)} projected remaining calls, ${t} is already secured even if all of them missed SLA (worst case ${pct2(a.prob.worstCasePct)}).`);
    } else {
      push(a.future.finalPct >= a.target ? 'info' : 'warn',
        `Based on ${int(a.N)} projected remaining calls, you need approximately ${pct2(a.requiredPct)} SLA for the rest of the month (at least ${int(a.required)} successful calls; at most ${int(a.maxMissed)} misses).`);
    }
    if (a.N > 0) {
      const diff = a.future.finalPct - a.target;
      if (diff >= -1e-9) push('good', `Maintaining ${a.futureSla}% future SLA would put your projected monthly SLA at ${pct2(a.future.finalPct)}, ${Math.abs(diff).toFixed(2)} points above the ${t} target.`);
      else push('warn', `Maintaining only ${a.futureSla}% future SLA would leave your projected monthly SLA at ${pct2(a.future.finalPct)}, ${Math.abs(diff).toFixed(2)} points below the ${t} target.`);
      if (a.feasible && a.required > 0) {
        push('info', `Estimated chance of reaching ${t} at ${a.futureSla}% per-call success: ${fmtProb(a.prob.probability)}. This is a model estimate (independent calls, constant success rate), not a guarantee.`);
      }
    }
    const worst = [...a.skills].sort((x, y) => y.missed - x.missed)[0];
    if (worst && a.missed > 0 && a.skills.length > 1 && worst.missed > 0) {
      push('info', `${worst.name} accounts for ${worst.shareOfMisses.toFixed(1)}% of all missed-SLA calls (${int(worst.missed)} of ${int(a.missed)}) on ${worst.shareOfCalls.toFixed(1)}% of call volume. Lifting it to target would move the overall SLA to ${pct2(worst.overallIfAtTarget)}.`);
    }
    return out;
  }

  return {
    SCALE, toUnits, slaPct, requiredForTarget, minConsecutiveCalls, missBuffer, projectFinal,
    binomSF, binomQuantile, probabilityOfTarget,
    parseDate, daysInMonth, monthDates, remainingDates, isWorkday, MONTH_RE, DATE_RE,
    validateRecord, parseCSV, recordsToCSV, importCSV, CSV_HEADER,
    sampleRecords, SKILL_ADMIN, SKILL_DUNKIN, fmtProb,
    analyze, scenario, statusOf, feasibility, recommend,
  };
});
