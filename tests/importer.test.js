const test = require('node:test');
const assert = require('node:assert/strict');
const { XLSX, Calc, dateCell, pctCell, timeCell, num, str, HEADER, groupedRows, toWorkbookBuffer } = require('./helpers.js');
const Imp = require('../importer.js');

const sample = Calc.sampleRecords();
const parseBuf = (buf, kind = 'buffer') => Imp.parseReport(Imp.readWorkbook(XLSX, buf, kind));
const totals = (recs) => ({ T: recs.reduce((a, r) => a + r.total, 0), S: recs.reduce((a, r) => a + r.success, 0) });

for (const bookType of ['xlsx', 'xls']) {
  test(`${bookType}: grouped report with percent-only SLA reproduces 584 / 514 / 88.01%`, () => {
    const p = parseBuf(toWorkbookBuffer({ Report: groupedRows(sample) }, bookType));
    assert.deepEqual(p.errors, []);
    assert.equal(p.records.length, 24);
    assert.equal(p.records.filter((r) => r.needsReview).length, 0);
    assert.ok(p.records.filter((r) => r.inferred).length >= 20);
    const { T, S } = totals(p.records);
    assert.equal(T, 584); assert.equal(S, 514);
    assert.equal(Calc.slaPct(S, T).toFixed(2), '88.01');
    assert.deepEqual(p.skills, ['US_TUS_Core_Admin', 'US_TUS_Core_Dunkin']);
    assert.deepEqual(p.period, { start: '2026-12-01', end: '2026-12-12' });
    assert.equal(p.records.find((r) => r.skill === 'US_TUS_Core_Admin' && r.date === '2026-12-09').success, 5);
    assert.ok(p.ignored >= 3); // subtotal, average, grand total rows were ignored, not imported
  });
}

test('time-formatted cells become seconds; date serials become ISO dates', () => {
  const p = parseBuf(toWorkbookBuffer({ R: groupedRows(sample) }));
  const r = p.records.find((x) => x.skill === 'US_TUS_Core_Admin' && x.date === '2026-12-01');
  assert.equal(r.asa, 10); assert.equal(r.maxWait, 60); assert.equal(r.aht, 300);
});

test('ambiguous percentages are flagged for review, not invented', () => {
  // 500 calls shown as "100%" (0 decimals): 498, 499 or 500 all round to 100%
  const rows = [[str('SKILL: X')], HEADER, [dateCell('2026-12-01'), num(500), timeCell(5), pctCell(1, '0%'), timeCell(9), timeCell(100)]];
  const p = parseBuf(toWorkbookBuffer({ R: rows }));
  assert.equal(p.records.length, 1);
  assert.equal(p.records[0].needsReview, true);
  assert.equal(p.records[0].success, null);
  assert.deepEqual(p.records[0].candidates, [498, 499, 500]);
});

test('impossible percentage (no integer maps) is flagged', () => {
  const rows = [[str('SKILL: X')], HEADER, [dateCell('2026-12-01'), num(3), timeCell(5), pctCell(0.5, '0.00%'), timeCell(9), timeCell(100)]];
  const p = parseBuf(toWorkbookBuffer({ R: rows }));
  assert.equal(p.records[0].needsReview, true);
  assert.deepEqual(p.records[0].candidates, []);
});

test('explicit successful-calls column is used as-is', () => {
  const rows = [[str('Date'), str('Skill Name'), str('Calls'), str('Successful Calls')], [dateCell('2026-12-02'), str('A'), num(500), num(497)]];
  const p = parseBuf(toWorkbookBuffer({ R: rows }));
  assert.equal(p.records[0].success, 497);
  assert.equal(p.records[0].needsReview, false);
});

test('validation errors: success > calls, negative calls, bad date, no skill', () => {
  const rows = [
    [str('Date'), str('Skill'), str('Calls'), str('Successful Calls')],
    [dateCell('2026-12-02'), str('A'), num(5), num(9)],
    [dateCell('2026-12-03'), str('A'), num(-1), num(0)],
    [str('not a date'), str('A'), num(4), num(1)],
    [dateCell('2026-12-04'), str(''), num(4), num(1)],
  ];
  const p = parseBuf(toWorkbookBuffer({ R: rows }));
  assert.equal(p.records.length, 0);
  assert.equal(p.errors.length, 4);
});

test('same Date+Skill twice in one file is rejected, never summed', () => {
  const rows = [[str('SKILL: A')], HEADER, [dateCell('2026-12-01'), num(5), null, pctCell(0.2)], [dateCell('2026-12-01'), num(7), null, pctCell(0)]];
  const p = parseBuf(toWorkbookBuffer({ R: rows }));
  assert.equal(p.records.length, 0);
  assert.match(p.errors[0].message, /never added together/);
});

test('CSV (text + percent strings + mm:ss) and the app\'s own CSV export both import', () => {
  const csv = 'SKILL: A\nDate,Calls,Avg Speed of Answer,Service Level (%rec),Max Queue Wait,Average Handle Time\n12/1/2026,15,0:45,20%,1:30,5:00\nTotal,15,,20%,,\n';
  const p = parseBuf(csv, 'string');
  assert.equal(p.records.length, 1);
  assert.equal(p.records[0].date, '2026-12-01');
  assert.equal(p.records[0].success, 3);
  assert.equal(p.records[0].asa, 45); assert.equal(p.records[0].maxWait, 90); assert.equal(p.records[0].aht, 300);
  const exported = Calc.recordsToCSV(sample);
  const q = parseBuf(exported, 'string');
  assert.deepEqual(q.errors, []);
  assert.equal(totals(q.records).S, 514);
});

test('classify + commit: duplicates default to skip, replace swaps, nothing is ever summed', () => {
  const first = parseBuf(toWorkbookBuffer({ R: groupedRows(sample) }));
  const c1 = Imp.commit({ existing: [], items: Imp.classify(first, [], '2026-12'), filename: 'wk1.xlsx', month: '2026-12' });
  assert.equal(c1.summary.added, 24);
  assert.deepEqual(totals(c1.records), { T: 584, S: 514 });

  // Re-upload the same file: every record is a duplicate.
  const items = Imp.classify(first, c1.records, '2026-12');
  assert.equal(items.filter((i) => i.existing).length, 24);
  assert.equal(items.filter((i) => i.identical).length, 24);
  const c2 = Imp.commit({ existing: c1.records, items, filename: 'wk1-again.xlsx', month: '2026-12' });
  assert.equal(c2.summary.skippedDuplicates, 24);
  assert.deepEqual(totals(c2.records), { T: 584, S: 514 });

  // Corrected report: one duplicate replaced, one skipped, one new day added.
  const fix = [[str('SKILL: US_TUS_Core_Admin')], HEADER,
    [dateCell('2026-12-01'), num(15), null, pctCell(0.4), null, null],
    [dateCell('2026-12-02'), num(11), null, pctCell(0.5455), null, null],
    [dateCell('2026-12-13'), num(10), null, pctCell(0.5, '0%'), null, null]];
  const p = parseBuf(toWorkbookBuffer({ R: fix }));
  const it = Imp.classify(p, c2.records, '2026-12');
  const c3 = Imp.commit({ existing: c2.records, items: it, decisions: { [it[0].key]: 'replace' }, filename: 'fix.xlsx', month: '2026-12' });
  assert.deepEqual(c3.summary, { added: 1, replaced: 1, skippedDuplicates: 1, unresolved: 0, outside: 0 });
  const d1 = c3.records.find((r) => r.date === '2026-12-01' && r.skill === 'US_TUS_Core_Admin');
  assert.equal(d1.success, 6); assert.equal(d1.total, 15); // replaced, not 15+15
  assert.equal(c3.records.length, 25);
  assert.equal(c3.importRecord.records, 2);
});

test('records outside the reporting month are never imported; unresolved review rows are excluded', () => {
  const rows = [[str('SKILL: A')], HEADER,
    [dateCell('2027-01-03'), num(10), null, pctCell(0.5, '0%')],
    [dateCell('2026-12-03'), num(500), null, pctCell(1, '0%')]];
  const p = parseBuf(toWorkbookBuffer({ R: rows }));
  const it = Imp.classify(p, [], '2026-12');
  assert.equal(it.filter((i) => i.outside).length, 1);
  const c = Imp.commit({ existing: [], items: it, filename: 'x.xlsx', month: '2026-12' });
  assert.equal(c.records.length, 0);
  assert.equal(c.summary.outside, 1); assert.equal(c.summary.unresolved, 1);
  const key = it.find((i) => !i.outside).key;
  const c2 = Imp.commit({ existing: [], items: it, resolutions: { [key]: 499 }, filename: 'x.xlsx', month: '2026-12' });
  assert.equal(c2.records.length, 1); assert.equal(c2.records[0].success, 499);
  const c3 = Imp.commit({ existing: [], items: it, resolutions: { [key]: 501 }, filename: 'x.xlsx', month: '2026-12' });
  assert.equal(c3.records.length, 0); // resolution above calls is rejected
});

test('multiple sheets and multiple weekly files consolidate by Date+Skill', () => {
  const wk1 = sample.filter((r) => r.date <= '2026-12-07');
  const wk2 = sample.filter((r) => r.date > '2026-12-07');
  let data = [];
  [wk1, wk2].forEach((wk, i) => {
    const p = parseBuf(toWorkbookBuffer({ R: groupedRows(wk) }));
    data = Imp.commit({ existing: data, items: Imp.classify(p, data, '2026-12'), filename: `wk${i}.xlsx`, month: '2026-12' }).records;
  });
  assert.deepEqual(totals(data), { T: 584, S: 514 });
});

test('backup round-trips and rejects malformed files', () => {
  const b = Imp.makeBackup({ records: sample, imports: [], settings: { target: 90 } });
  const r = Imp.parseBackup(JSON.stringify(b));
  assert.equal(r.records.length, 24);
  assert.ok(Imp.parseBackup('nope').error);
  assert.ok(Imp.parseBackup(JSON.stringify({ app: 'sla-calculator', records: [{ date: 'x' }] })).error);
});
