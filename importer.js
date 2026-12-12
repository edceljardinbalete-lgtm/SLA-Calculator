/*
 * Report importer — pure logic, no DOM. Turns an Excel/CSV workbook into daily records,
 * classifies them against existing data (duplicates, review, outside month) and builds
 * the consolidated dataset. Works in the browser (window.SLAImporter) and Node (require).
 * The SheetJS library is injected (window.XLSX / require('./vendor/xlsx.full.min.js')).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./calc.js'));
  else root.SLAImporter = factory(root.SLACalc);
})(typeof self !== 'undefined' ? self : this, function (Calc) {
  'use strict';

  /* ---------------------------- workbook I/O --------------------------- */

  /** kind: 'array' (ArrayBuffer), 'buffer' (Node Buffer) or 'string' (CSV text). */
  function readWorkbook(XLSX, input, kind) {
    const isCsv = kind === 'string';
    const wb = XLSX.read(input, { type: kind, cellNF: true, cellText: true, cellDates: false, raw: isCsv });
    return wb.SheetNames.map((name) => ({ name, rows: sheetToCells(XLSX, wb.Sheets[name]) }));
  }

  /** Sheet -> matrix of {v,t,w,z} | null, preserving blanks and positions. */
  function sheetToCells(XLSX, ws) {
    if (!ws || !ws['!ref']) return [];
    const range = XLSX.utils.decode_range(ws['!ref']);
    const rows = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const row = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        row.push(cell ? { v: cell.v, t: cell.t, w: cell.w, z: cell.z } : null);
      }
      rows.push(row);
    }
    return rows;
  }

  /* --------------------------- cell conversion ------------------------- */
  const text = (c) => (c == null || c.v == null ? '' : String(c.w != null ? c.w : c.v).trim());
  const stripFmt = (z) => String(z || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
  const isDateFmt = (z) => !!z && !/^general$/i.test(z) && /[yd]/i.test(stripFmt(z));
  const isTimeFmt = (z) => !!z && !/^general$/i.test(z) && !isDateFmt(z) && /[hs:]/i.test(stripFmt(z));
  const isPctFmt = (z) => !!z && stripFmt(z).includes('%');
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  function ymd(y, m, d) {
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return dt.toISOString().slice(0, 10);
  }
  function parseDateString(s) {
    s = s.trim();
    let m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/))) return ymd(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})(?!\d)/))) {
      let a = +m[1], b = +m[2], y = +m[3];
      if (y < 100) y += 2000;
      return a > 12 && b <= 12 ? ymd(y, b, a) : ymd(y, a, b); // US month/day by default
    }
    if ((m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3,9})\.?,?[ -](\d{2,4})/))) {
      const mi = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
      return mi < 0 ? null : ymd(+m[3] < 100 ? +m[3] + 2000 : +m[3], mi + 1, +m[1]);
    }
    if ((m = s.match(/^([A-Za-z]{3,9})\.? (\d{1,2}),? (\d{4})/))) {
      const mi = MONTHS.indexOf(m[1].slice(0, 3).toLowerCase());
      return mi < 0 ? null : ymd(+m[3], mi + 1, +m[2]);
    }
    return null;
  }
  /** Excel serial day number (any time-of-day ignored) -> YYYY-MM-DD. */
  function serialToDate(v) {
    const dt = new Date(Math.floor(v - 25569) * 86400000);
    return dt.toISOString().slice(0, 10);
  }
  function parseDateCell(c) {
    if (!c || c.v == null || c.v === '') return null;
    if (c.t === 'n') {
      if (isDateFmt(c.z) || (c.v >= 20000 && c.v <= 80000 && Number.isInteger(Math.floor(c.v)))) {
        if (c.v < 1) return null;
        return serialToDate(c.v);
      }
      return null;
    }
    if (c.t === 'd' && c.v instanceof Date) return c.v.toISOString().slice(0, 10);
    const s = text(c);
    if (/^\d{5}(\.\d+)?$/.test(s) && +s >= 20000 && +s <= 80000) return serialToDate(+s);
    return parseDateString(s);
  }
  /** number | null (empty) | NaN (garbage) */
  function parseNum(c) {
    if (!c || c.v == null) return null;
    if (c.t === 'n') return c.v;
    const s = String(c.v).replace(/[,\s]/g, '');
    if (s === '' || s === '-' || /^n\/?a$/i.test(s)) return null;
    return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(s) ? Number(s) : NaN;
  }
  /** Seconds from time-formatted cells, h:mm:ss / m:ss text or plain numbers. null empty, NaN garbage. */
  function parseSeconds(c) {
    if (!c || c.v == null) return null;
    if (c.t === 'n') return isTimeFmt(c.z) ? Math.round(c.v * 86400 * 1000) / 1000 : c.v;
    const s = String(c.v).trim();
    if (s === '' || s === '-' || /^n\/?a$/i.test(s)) return null;
    let m = s.match(/^(\d+):(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
    if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3];
    m = s.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/);
    if (m) return +m[1] * 60 + +m[2];
    const n = Number(s.replace(/[,s]/gi, ''));
    return Number.isFinite(n) ? n : NaN;
  }
  const decimalsOf = (str) => {
    const m = String(str).match(/\.(\d+)/);
    return m ? m[1].length : 0;
  };
  /** Percentage cell -> {pct|null, kind:'explicit'|'plain', dec} ; NaN pct on garbage. */
  function parsePct(c) {
    if (!c || c.v == null) return null;
    const w = text(c);
    if (c.t === 'n') {
      if (isPctFmt(c.z) || w.includes('%')) {
        const pct = c.v * 100;
        const dec = w ? decimalsOf(w) : Math.min(4, decimalsOf(pct.toFixed(6).replace(/0+$/, '')));
        return { pct, kind: 'explicit', dec };
      }
      const dec = w && /^[-\d.,]+$/.test(w) ? decimalsOf(w) : Math.min(4, decimalsOf(String(c.v)));
      return { pct: c.v, kind: 'plain', dec };
    }
    const s = String(c.v).trim();
    if (s === '' || s === '-' || /^n\/?a$/i.test(s)) return null;
    const m = s.match(/^([-+]?(?:\d+\.?\d*|\.\d+))\s*(%?)$/);
    if (!m) return { pct: NaN, kind: 'plain', dec: 0 };
    return { pct: Number(m[1]), kind: m[2] ? 'explicit' : 'plain', dec: decimalsOf(m[1]) };
  }

  /**
   * Infer an integer successful count from calls + a ROUNDED percentage. Returns the list of
   * integer counts whose percentage rounds to the shown value (at the shown precision).
   */
  function successCandidates(calls, pct, dec) {
    const half = 0.5 * Math.pow(10, -dec) + 1e-9;
    const out = [];
    for (let k = 0; k <= calls; k++) if (Math.abs((k / calls) * 100 - pct) <= half) out.push(k);
    return out;
  }

  /* ------------------------------ headers ------------------------------ */
  const norm = (s) => s.toLowerCase().replace(/\s+/g, ' ').replace(/[:*]+$/, '').trim();
  const FIELD_TESTS = [
    ['success', (h) => /^(successful[ _]calls?|calls? within (sla|service level)|sla calls|calls answered within.*|answered within sla|calls_in_sla)$/.test(h)],
    ['date', (h) => /^(date|day|report date|calendar date|interval date)$/.test(h)],
    ['skill', (h) => /^(skill|skill name|skill_name|skillset)$/.test(h)],
    ['calls', (h) => /^(calls|total calls|total_calls|calls offered|offered calls|offered|call count|# calls|# of calls)$/.test(h)],
    ['maxWait', (h) => /max.{0,15}(queue|wait)|longest.{0,10}wait|max_queue_wait/.test(h)],
    ['asa', (h) => /(avg|average).{0,15}speed.{0,10}answer|^asa\b|^asa_|speed of answer/.test(h)],
    ['aht', (h) => /(avg|average).{0,10}handle|^aht\b|^aht_|handle time/.test(h)],
    ['sla', (h) => /service level|^sla\b|^sla_|%\s*rec|^% ?sl/.test(h)],
  ];
  function headerMap(row) {
    const map = {};
    row.forEach((c, i) => {
      const h = norm(text(c));
      if (!h) return;
      for (const [field, test] of FIELD_TESTS) {
        if (map[field] === undefined && test(h)) { map[field] = i; break; }
      }
    });
    return map.date !== undefined && map.calls !== undefined ? map : null;
  }
  function skillFromRow(row) {
    for (let i = 0; i < row.length; i++) {
      const t = text(row[i]);
      if (!t) continue;
      let m = t.match(/^skill(?:\s*name)?\s*[:=]\s*(\S.*)$/i);
      if (m) return m[1].trim();
      if (/^skill(\s*name)?\s*:?$/i.test(t)) {
        for (let j = i + 1; j < row.length; j++) { const n = text(row[j]); if (n) return n; }
      }
    }
    return null;
  }
  const SUMMARY_RE = /\b(sub[\s-]?totals?|grand[\s-]?totals?|totals?|averages?|avg|summary|sum|overall|all skills)\b/i;
  const firstText = (row) => { for (const c of row) { const t = text(c); if (t) return t; } return ''; };

  /* ------------------------------- parser ------------------------------ */

  /**
   * sheets: [{name, rows}] (see readWorkbook). Returns
   * {records, errors, warnings, ignored, skills, period, months, sheets}
   */
  function parseReport(sheets) {
    const records = [], errors = [], warnings = [], sheetInfo = [];
    let ignored = 0;

    sheets.forEach((sheet) => {
      let hdr = null, skill = null, found = 0;
      const loc = (i) => `${sheet.name}!row ${i + 1}`;
      sheet.rows.forEach((row, i) => {
        if (!row.some((c) => c && c.v != null && text(c) !== '')) return; // blank
        const map = headerMap(row);
        if (map) { hdr = map; return; } // header (also repeated headers)
        const sk = skillFromRow(row);
        if (sk && !(hdr && parseDateCell(row[hdr.date]))) { skill = sk; return; }
        if (!hdr) { ignored++; return; } // title/preamble before first header
        const dateCell = row[hdr.date];
        const first = firstText(row);
        if (SUMMARY_RE.test(first) || SUMMARY_RE.test(text(dateCell))) { ignored++; return; }
        const date = parseDateCell(dateCell);
        const callsRaw = parseNum(row[hdr.calls]);
        if (!date) {
          if (text(dateCell) !== '' && callsRaw !== null && !Number.isNaN(callsRaw)) errors.push({ loc: loc(i), message: `Unrecognised date "${text(dateCell)}".` });
          else ignored++;
          return;
        }
        const rowSkill = hdr.skill !== undefined && text(row[hdr.skill]) ? text(row[hdr.skill]) : skill;
        if (!rowSkill) { errors.push({ loc: loc(i), message: `Record ${date} has no skill (no "SKILL:" heading or Skill column above it).` }); return; }
        if (callsRaw === null || Number.isNaN(callsRaw) || !Number.isInteger(callsRaw) || callsRaw < 0) {
          errors.push({ loc: loc(i), message: `Calls must be a whole number ≥ 0 (got "${text(row[hdr.calls])}").` });
          return;
        }
        const rec = { date, skill: rowSkill, total: callsRaw, success: null, asa: null, maxWait: null, aht: null, needsReview: false, inferred: false, loc: loc(i) };
        let bad = null;
        [['asa', 'Average Speed of Answer'], ['maxWait', 'Maximum Queue Wait'], ['aht', 'Average Handle Time']].forEach(([k, label]) => {
          if (hdr[k] === undefined) return;
          const v = parseSeconds(row[hdr[k]]);
          if (v !== null && (Number.isNaN(v) || v < 0)) bad = `${label} "${text(row[hdr[k]])}" is not a valid time.`;
          else rec[k] = v;
        });
        if (hdr.success !== undefined) {
          const s = parseNum(row[hdr.success]);
          if (s !== null && (Number.isNaN(s) || !Number.isInteger(s) || s < 0 || s > callsRaw)) bad = bad || `Successful calls "${text(row[hdr.success])}" is invalid (must be a whole number between 0 and ${callsRaw}).`;
          else if (s !== null) rec.success = s;
        }
        if (bad) { errors.push({ loc: loc(i), message: bad }); return; }
        if (hdr.sla !== undefined) rec._pct = parsePct(row[hdr.sla]);
        records.push(rec);
        found++;
      });
      sheetInfo.push({ name: sheet.name, records: found, columns: hdr ? Object.keys(hdr) : [] });
    });

    /* percentage interpretation: plain numbers are fractions only if EVERYTHING in the file is <= 1 */
    const plain = records.filter((r) => r._pct && r._pct.kind === 'plain' && Number.isFinite(r._pct.pct));
    const plainAreFractions = plain.length > 0 && plain.every((r) => r._pct.pct <= 1) && !records.some((r) => r._pct && r._pct.kind === 'explicit');
    if (plainAreFractions) warnings.push('The service-level column holds plain numbers that are all ≤ 1; they were read as fractions (1 = 100%). Check the review list if this is wrong.');

    const keep = [];
    records.forEach((r) => {
      const p = r._pct;
      delete r._pct;
      if (r.success === null && r.total === 0) { r.success = 0; keep.push(r); return; } // nothing to infer
      if (p && Number.isNaN(p.pct)) { errors.push({ loc: r.loc, message: 'Service level is not a valid percentage.' }); return; }
      let pct = null, dec = 0;
      if (p) {
        pct = plainAreFractions && p.kind === 'plain' ? p.pct * 100 : p.pct;
        dec = plainAreFractions && p.kind === 'plain' ? Math.max(0, p.dec - 2) : p.dec;
        if (pct < -1e-9 || pct > 100 + 1e-9) { errors.push({ loc: r.loc, message: `Service level ${pct}% is outside 0–100%.` }); return; }
        r.pct = pct;
      }
      if (r.success !== null) {
        if (pct !== null && !successCandidates(r.total, pct, dec).includes(r.success)) warnings.push(`${r.loc}: successful calls (${r.success}) do not match the service level shown (${pct}%); the successful-call count was used.`);
      } else if (pct === null) {
        r.needsReview = true; r.candidates = []; r.reviewReason = 'No successful-call count and no service-level percentage.';
      } else {
        const cand = successCandidates(r.total, pct, dec);
        if (cand.length === 1) { r.success = cand[0]; r.inferred = true; }
        else {
          r.needsReview = true; r.candidates = cand;
          r.reviewReason = cand.length === 0
            ? `${pct}% of ${r.total} calls does not correspond to any whole number of calls.`
            : `${pct}% of ${r.total} calls is ambiguous (${cand.length} possible counts: ${cand.slice(0, 5).join(', ')}${cand.length > 5 ? ', …' : ''}).`;
        }
      }
      keep.push(r);
    });

    /* canonical skill spelling + in-file duplicate detection (never summed) */
    const canon = new Map();
    keep.forEach((r) => { const k = r.skill.toLowerCase(); if (!canon.has(k)) canon.set(k, r.skill); r.skill = canon.get(k); });
    const groups = new Map();
    keep.forEach((r) => { const k = keyOf(r); (groups.get(k) || groups.set(k, []).get(k)).push(r); });
    const final = [];
    groups.forEach((g, k) => {
      if (g.length === 1) final.push(g[0]);
      else errors.push({ loc: g.map((r) => r.loc).join(', '), message: `Duplicate ${g[0].date} + ${g[0].skill} appears ${g.length} times in the file; none were imported (records are never added together).` });
    });
    final.sort((a, b) => a.date.localeCompare(b.date) || a.skill.localeCompare(b.skill));

    const dates = final.map((r) => r.date);
    const months = {};
    final.forEach((r) => { const m = r.date.slice(0, 7); months[m] = (months[m] || 0) + 1; });
    if (!final.length && !errors.length) warnings.push('No daily records were recognised. Expected columns: Date, Calls, Service Level (%rec), … with skill sections such as "SKILL: US_TUS_Core_Admin".');
    sheetInfo.forEach((s) => {
      if (s.columns.length && s.records && !s.columns.includes('asa')) warnings.push(`Sheet "${s.name}": no Average Speed of Answer column found.`);
    });
    return {
      records: final, errors, warnings, ignored, sheets: sheetInfo, months,
      skills: [...new Set(final.map((r) => r.skill))].sort(),
      period: final.length ? { start: dates[0], end: dates[dates.length - 1] } : null,
      dominantMonth: Object.keys(months).sort((a, b) => months[b] - months[a])[0] || null,
    };
  }

  /* --------------------------- consolidation --------------------------- */
  function keyOf(r) { return `${r.date}|${String(r.skill).trim().toLowerCase()}`; }

  /** Compare parsed records with the stored dataset for the selected reporting month. */
  function classify(parsed, existing, month) {
    const idx = new Map(existing.filter((r) => r.date.slice(0, 7) === month).map((r) => [keyOf(r), r]));
    const skillCase = new Map(existing.map((r) => [r.skill.toLowerCase(), r.skill]));
    return parsed.records.map((rec) => {
      const skill = skillCase.get(rec.skill.toLowerCase()) || rec.skill; // reuse stored spelling
      const r = { ...rec, skill };
      const key = keyOf(r);
      const ex = idx.get(key) || null;
      return {
        key, rec: r, outside: r.date.slice(0, 7) !== month,
        existing: ex,
        identical: !!ex && r.success !== null && ex.total === r.total && ex.success === r.success,
      };
    });
  }

  let seq = 0;
  const newId = (p) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  /**
   * Build the new dataset. decisions[key] = 'replace' | 'skip' (duplicates; default skip);
   * resolutions[key] = integer successful calls entered by the user for review items.
   * Returns {records, importRecord, summary}. Never sums overlapping records.
   */
  function commit({ existing, items, decisions = {}, resolutions = {}, filename, month, importedAt }) {
    const importId = newId('imp');
    let records = existing.slice();
    const s = { added: 0, replaced: 0, skippedDuplicates: 0, unresolved: 0, outside: 0 };
    const stored = [];
    items.forEach((it) => {
      if (it.outside) { s.outside++; return; }
      const dup = it.existing;
      if (dup && decisions[it.key] !== 'replace') { s.skippedDuplicates++; return; }
      let success = it.rec.success;
      if (success === null) {
        const r = resolutions[it.key];
        if (r === undefined || r === null || r === '' || !Number.isInteger(Number(r)) || Number(r) < 0 || Number(r) > it.rec.total) { s.unresolved++; return; }
        success = Number(r);
      }
      const rec = {
        id: newId('r'), date: it.rec.date, skill: it.rec.skill, total: it.rec.total, success,
        asa: it.rec.asa, maxWait: it.rec.maxWait, aht: it.rec.aht, importId,
      };
      if (dup) { records = records.filter((r) => r.id !== dup.id); s.replaced++; } else s.added++;
      records.push(rec);
      stored.push(rec);
    });
    const dates = stored.map((r) => r.date).sort();
    const importRecord = {
      id: importId, filename, month, importedAt: importedAt || new Date().toISOString(),
      periodStart: dates[0] || null, periodEnd: dates[dates.length - 1] || null,
      records: stored.length, added: s.added, replaced: s.replaced, skipped: s.skippedDuplicates, unresolved: s.unresolved,
      totalCalls: stored.reduce((a, r) => a + r.total, 0),
      successfulCalls: stored.reduce((a, r) => a + r.success, 0),
      skills: [...new Set(stored.map((r) => r.skill))].sort(),
    };
    return { records, importRecord, summary: s };
  }

  /* ------------------------------ backup ------------------------------- */
  function makeBackup({ records, imports, settings }) {
    return { app: 'sla-calculator', version: 1, exportedAt: new Date().toISOString(), settings, imports, records };
  }
  function parseBackup(json) {
    let data;
    try { data = typeof json === 'string' ? JSON.parse(json) : json; } catch (e) { return { error: 'Backup file is not valid JSON.' }; }
    if (!data || data.app !== 'sla-calculator' || !Array.isArray(data.records)) return { error: 'This is not an SLA Calculator backup file.' };
    const records = [], seen = new Set();
    for (const [i, r] of data.records.entries()) {
      const v = Calc.validateRecord(r, null);
      if (!v.ok) return { error: `Backup record ${i + 1} is invalid: ${v.errors[0]}` };
      const k = keyOf(v.record);
      if (seen.has(k)) return { error: `Backup contains a duplicate record (${v.record.date}, ${v.record.skill}).` };
      seen.add(k);
      records.push({ ...v.record, id: r.id || newId('r'), importId: r.importId || 'manual' });
    }
    return { records, imports: Array.isArray(data.imports) ? data.imports : [], settings: data.settings || null };
  }

  return { readWorkbook, sheetToCells, parseReport, successCandidates, classify, commit, keyOf, makeBackup, parseBackup, parseDateString, serialToDate, parseSeconds, parsePct };
});
