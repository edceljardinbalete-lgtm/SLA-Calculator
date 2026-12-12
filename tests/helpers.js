// Builds realistic weekly report workbooks for the importer tests.
const XLSX = require('../vendor/xlsx.full.min.js');
const Calc = require('../calc.js');

const serial = (iso) => (Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - Date.UTC(1899, 11, 30)) / 86400000;
const dateCell = (iso) => ({ t: 'n', v: serial(iso), z: 'yyyy-mm-dd' });
const pctCell = (frac, z = '0.00%') => ({ t: 'n', v: frac, z });
const timeCell = (sec) => ({ t: 'n', v: sec / 86400, z: '[h]:mm:ss' });
const num = (v) => ({ t: 'n', v });
const str = (v) => ({ t: 's', v });
const HEADER = ['Date', 'Calls', 'Average Speed of Answer', 'Service Level (%rec)', 'Maximum Queue Wait Time', 'Average Handle Time'].map(str);

/** Grouped-by-skill report built from the sample dataset (percent only, no successful counts). */
function groupedRows(records, { dunkinPctFmt = '0%' } = {}) {
  const rows = [[str('Service Level Report — December 2026')], [], [str('Generated'), str('2026-12-13')], []];
  const skills = [...new Set(records.map((r) => r.skill))];
  skills.forEach((skill, si) => {
    const rs = records.filter((r) => r.skill === skill);
    rows.push([str('SKILL: ' + skill)]);
    rows.push(HEADER);
    rs.forEach((r, i) => {
      rows.push([dateCell(r.date), num(r.total), timeCell(10 + i), pctCell(r.total ? r.success / r.total : 0, si ? dunkinPctFmt : '0.00%'), timeCell(60 + i), timeCell(300 + i)]);
      if (i === 6) rows.push([]); // blank row in the middle of a block
      if (i === 8) rows.push(HEADER); // repeated header
    });
    const tot = rs.reduce((a, r) => a + r.total, 0);
    rows.push([str('Subtotal'), num(tot)]);
    rows.push([str('Average'), num(tot / rs.length)]);
    rows.push([]);
  });
  const all = records.reduce((a, r) => a + r.total, 0);
  rows.push([str('Grand Total'), num(all)]);
  return rows;
}

function toWorkbookBuffer(rowsBySheet, bookType = 'xlsx') {
  const wb = XLSX.utils.book_new();
  Object.entries(rowsBySheet).forEach(([name, rows]) => {
    const ws = XLSX.utils.aoa_to_sheet(rows.map((r) => r.map((c) => (c && c.t ? c : c))), { cellDates: false });
    XLSX.utils.book_append_sheet(wb, ws, name);
  });
  return XLSX.write(wb, { type: 'buffer', bookType });
}

module.exports = { XLSX, Calc, serial, dateCell, pctCell, timeCell, num, str, HEADER, groupedRows, toWorkbookBuffer };
