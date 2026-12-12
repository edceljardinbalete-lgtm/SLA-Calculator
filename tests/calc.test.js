const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../calc.js');

const S0 = { month: '2026-12', target: 90, asOf: '', forecastMode: 'calendar', overrideCalls: null, futureSla: 95, workdays: [1, 2, 3, 4, 5], holidays: [] };
const a0 = C.analyze(C.sampleRecords(), S0);
const f2 = (x) => x.toFixed(2);

test('December sample: 584 calls, 514 successful, 88.01%, 116 consecutive', () => {
  assert.equal(a0.T, 584); assert.equal(a0.S, 514); assert.equal(a0.missed, 70);
  assert.equal(f2(a0.currentSla), '88.01');
  assert.equal(a0.minConsec, 116);
  const admin = a0.skills.find((s) => s.name === C.SKILL_ADMIN), dunkin = a0.skills.find((s) => s.name === C.SKILL_DUNKIN);
  assert.deepEqual([admin.total, admin.success, f2(admin.sla)], [84, 14, '16.67']);
  assert.deepEqual([dunkin.total, dunkin.success, f2(dunkin.sla)], [500, 500, '100.00']);
  assert.equal(116 + 514 >= 0.9 * (584 + 116), true);
  assert.equal((514 + 116) / (584 + 116), 0.9);
});

test('exactly 116 consecutive calls reach 90%, 115 do not', () => {
  assert.ok((514 + 116) / (584 + 116) >= 0.9);
  assert.ok((514 + 115) / (584 + 115) < 0.9);
});

test('forecast: 48.67/day, 19 calendar days left, ~925 calls, required ≈ 91.25%', () => {
  assert.equal(f2(a0.avgDaily), '48.67');
  assert.equal(a0.remCalendarDays, 19);
  assert.equal(a0.N, 925);
  assert.equal(f2(a0.requiredPct), '91.25'); // the brief quotes ~91.26; exact value is 91.2541%
  assert.ok(Math.abs(a0.requiredPct - 91.26) < 0.02);
  assert.equal(a0.required, 845); // ceil(0.9 * 1509 - 514) = ceil(844.1)
  assert.equal(a0.maxMissed, 80);
  assert.equal(a0.feasible, true);
});

test('working-day mode counts Mon–Fri only (Dec 14–31 = 14 days)', () => {
  const a = C.analyze(C.sampleRecords(), { ...S0, forecastMode: 'working' });
  assert.equal(a.remWorkingDays, 14);
  assert.equal(a.remainingDays, 14);
  const h = C.analyze(C.sampleRecords(), { ...S0, forecastMode: 'working', holidays: ['2026-12-25'] });
  assert.equal(h.remWorkingDays, 13);
});

test('uses the reporting month, not the computer clock; no records => whole month remains', () => {
  const a = C.analyze([], { ...S0, month: '2027-02' });
  assert.equal(a.remCalendarDays, 28);
  assert.equal(a.T, 0); assert.equal(a.currentSla, null); assert.equal(a.status.level, 'none');
});

test('override call volume wins over the projection', () => {
  const a = C.analyze(C.sampleRecords(), { ...S0, overrideCalls: 100 });
  assert.equal(a.N, 100);
  assert.equal(a.feasible, false); // needs ceil(0.9*684-514)=102 > 100
  assert.equal(a.required, 102);
  assert.equal(a.status.level, 'red');
  assert.match(a.status.detail, /mathematically impossible/);
});

test('call-weighted, never an average of daily percentages', () => {
  const recs = [
    { id: 1, date: '2026-12-01', skill: 'A', total: 1, success: 0, asa: null, maxWait: null, aht: null },
    { id: 2, date: '2026-12-02', skill: 'A', total: 99, success: 99, asa: null, maxWait: null, aht: null },
  ];
  const a = C.analyze(recs, S0);
  assert.equal(a.currentSla, 99); // simple average of 0% and 100% would be 50%
});

test('edge: zero remaining calls', () => {
  const below = C.analyze(C.sampleRecords(), { ...S0, overrideCalls: 0 });
  assert.equal(below.status.level, 'red'); assert.equal(below.requiredPct, null); assert.equal(below.feasible, false);
  const recs = [{ id: 1, date: '2026-12-01', skill: 'A', total: 100, success: 95 }];
  const above = C.analyze(recs, { ...S0, overrideCalls: 0 });
  assert.equal(above.status.level, 'green');
});

test('edge: already above target, exactly at target, impossible recovery', () => {
  const rec = (t, s) => [{ id: 1, date: '2026-12-01', skill: 'A', total: t, success: s }];
  const above = C.analyze(rec(100, 95), { ...S0, overrideCalls: 50 });
  assert.equal(above.minConsec, 0); assert.equal(above.required, 40); assert.equal(above.status.level, 'green');
  assert.equal(above.maxMissed, 10); // 50 more calls: 40 must succeed to hold 90%
  assert.equal(above.buffer, 5); // 95/105 = 90.47%, 95/106 = 89.6%
  const at = C.analyze(rec(100, 90), { ...S0, overrideCalls: 0 });
  assert.equal(at.status.level, 'green'); assert.equal(at.minConsec, 0); assert.equal(at.buffer, 0);
  const exact = C.analyze(rec(10, 9), { ...S0, overrideCalls: 10 }); // 0.9*20 - 9 = 9 exactly, no float drift
  assert.equal(exact.required, 9);
  const imp = C.analyze(rec(100, 50), { ...S0, overrideCalls: 10 });
  assert.equal(imp.status.level, 'red');
  assert.ok(imp.recommendations.some((r) => /mathematically impossible/.test(r.text)));
});

test('100% target: unreachable after a miss, trivially met without one', () => {
  assert.equal(C.minConsecutiveCalls({ T: 10, S: 9, target: 100 }), Infinity);
  assert.equal(C.minConsecutiveCalls({ T: 10, S: 10, target: 100 }), 0);
  assert.equal(C.minConsecutiveCalls({ T: 584, S: 514, target: 90 }), 116);
});

test('projections at 0% and 100% future SLA', () => {
  const lo = C.projectFinal({ T: 584, S: 514, N: 925, futurePct: 0 });
  assert.equal(f2(lo.finalPct), f2((514 / 1509) * 100));
  const hi = C.projectFinal({ T: 584, S: 514, N: 925, futurePct: 100 });
  assert.equal(f2(hi.finalPct), f2((1439 / 1509) * 100));
  const a = C.analyze(C.sampleRecords(), { ...S0, futureSla: 100 });
  assert.equal(a.status.level, 'green'); assert.equal(a.prob.probability, 1);
  const z = C.analyze(C.sampleRecords(), { ...S0, futureSla: 0 });
  assert.equal(z.prob.probability, 0); assert.equal(z.status.level, 'yellow');
});

test('binomial survival function is exact on small cases and stable on large ones', () => {
  assert.ok(Math.abs(C.binomSF(10, 5, 0.5) - 0.623046875) < 1e-12);
  assert.ok(Math.abs(C.binomSF(3, 1, 0.1) - (1 - 0.729)) < 1e-12);
  assert.equal(C.binomSF(10, 0, 0.3), 1); assert.equal(C.binomSF(10, 11, 0.9), 0);
  assert.equal(C.binomSF(10, 3, 0), 0); assert.equal(C.binomSF(10, 3, 1), 1);
  const big = C.binomSF(50000, 47000, 0.95); // would overflow a naive factorial
  assert.ok(Number.isFinite(big) && big > 0.99 && big <= 1);
  const tail = C.binomSF(2000, 1990, 0.9); assert.ok(tail >= 0 && tail < 1e-50);
});

test('probability scenarios for the sample are monotonic and distinguish probability from required %', () => {
  const p = (f) => C.probabilityOfTarget({ T: 584, S: 514, N: 925, target: 90, p: f / 100 });
  const ps = [90, 92, 95, 98, 100].map((f) => p(f).probability);
  for (let i = 1; i < ps.length; i++) assert.ok(ps[i] >= ps[i - 1]);
  assert.ok(ps[0] > 0.05 && ps[0] < 0.15); assert.ok(ps[2] > 0.99); assert.equal(ps[4], 1);
  const r = p(95);
  assert.equal(r.K, 845);
  assert.equal(f2(r.worstCasePct), f2((514 / 1509) * 100));
  assert.equal(f2(r.bestCasePct), f2((1439 / 1509) * 100));
});

test('validateRecord enforces integer, non-negative, success <= total, month', () => {
  const v = (o) => C.validateRecord({ date: '2026-12-05', skill: 'A', total: 10, success: 5, ...o }, '2026-12');
  assert.ok(v({}).ok);
  assert.ok(!v({ total: -1 }).ok); assert.ok(!v({ success: 11 }).ok); assert.ok(!v({ total: 1.5 }).ok);
  assert.ok(!v({ date: '2026-11-30' }).ok); assert.ok(!v({ date: '2026-02-30' }).ok); assert.ok(!v({ skill: ' ' }).ok);
  assert.ok(!v({ asa: -3 }).ok);
});

test('recommendations are dynamic (not tied to the sample)', () => {
  const texts = a0.recommendations.map((r) => r.text).join('\n');
  assert.match(texts, /88\.01%.*1\.99 percentage points below/);
  assert.match(texts, /at least 116 consecutive successful calls/);
  assert.match(texts, /925 projected remaining calls.*91\.25%/);
  assert.match(texts, /95% future SLA.*above the 90\.00% target/);
  const other = C.analyze([{ id: 1, date: '2026-12-01', skill: 'Z', total: 40, success: 30 }], { ...S0, target: 80 }).recommendations.map((r) => r.text).join('\n');
  assert.match(other, /75\.00%.*5\.00 percentage points below.*80\.00%/);
  assert.doesNotMatch(other, /116/);
});

test('CSV export/import round-trip incl. quotes, and invalid files are rejected', () => {
  const recs = [{ id: 1, date: '2026-12-01', skill: 'Skill, "Q"', total: 5, success: 4, asa: 12, maxWait: null, aht: 300 }];
  const back = C.importCSV(C.recordsToCSV(recs), '2026-12');
  assert.deepEqual(back.errors, []);
  assert.equal(back.records[0].skill, 'Skill, "Q"'); assert.equal(back.records[0].asa, 12);
  assert.ok(C.importCSV('a,b\n1,2', '2026-12').errors.length);
  assert.ok(C.importCSV('date,skill,total_calls,successful_calls\n2026-12-01,A,5,9', '2026-12').errors.length);
  assert.ok(C.importCSV('date,skill,total_calls,successful_calls\n2026-12-01,A,5,4\n2026-12-01,a,5,4', '2026-12').errors.length);
  assert.ok(C.importCSV('', '2026-12').errors.length);
});
