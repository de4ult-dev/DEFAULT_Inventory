const ExcelJS = require('exceljs');
const { t, statusWord } = require('./labels');

// Same spec as the PDF. Money cells stay real numbers (never text), one column per currency, so Excel can sum them
// per currency. Arabic sheets are right-to-left.
async function renderXlsx(spec, lang = 'en') {
  const rtl = lang === 'ar';
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Inventory';
  const ws = wb.addWorksheet(String(spec.title || 'Sheet').replace(/[\\/?*[\]:]/g, ' ').slice(0, 31), { views: [{ rightToLeft: rtl }] });
  const font = { name: 'Arial' };
  const al = (h) => ({ horizontal: h, vertical: 'top', wrapText: true, readingOrder: rtl ? 'rtl' : 'ltr' });
  const start = rtl ? 'right' : 'left';
  const c = spec.company || {};
  const put = (vals, style = {}) => {
    const r = ws.addRow(vals);
    r.eachCell((cell) => { cell.font = { ...font, ...style }; cell.alignment = al(start); });
    return r;
  };
  if (c.name) put([c.name], { bold: true, size: 14 });
  const info = [c.legalName, [c.address, c.city, c.country].filter(Boolean).join(', '), [c.phone, c.email].filter(Boolean).join('  '), c.taxId ? `${t(lang, 'taxId')}: ${c.taxId}` : ''].filter(Boolean);
  for (const s of info) put([s], { color: { argb: 'FF555555' } });
  put([`${spec.title}${spec.number ? ` ${spec.number}` : ''}`], { bold: true, size: 13 });
  if (spec.status) put([statusWord(lang, spec.status)]);
  for (const [k, v] of spec.meta || []) if (v !== '' && v != null) put([k, v]).getCell(1).font = { ...font, bold: true };
  ws.addRow([]);

  let maxCols = 2;
  for (const tb of spec.tables || []) {
    if (tb.heading) put([tb.heading], { bold: true, size: 11 });
    // A money column becomes two numeric columns: USD and Kz.
    const flat = [];
    for (const col of tb.columns) {
      // One currency per row: a single number column, each cell formatted with its own currency.
      if (col.kind === 'amount') {
        flat.push({ key: col.key, label: col.label, get: (r) => Number(((r[col.key] || {}).amount) || 0), num: true, amount: true });
      } else if (col.kind === 'money') {
        flat.push({ label: `${col.label} (USD)`, get: (r) => Number(((r[col.key] || {}).usd) || 0), num: true });
        flat.push({ label: `${col.label} (Kz)`, get: (r) => Number(((r[col.key] || {}).kz) || 0), num: true });
      } else flat.push({ label: col.label, get: (r) => (r[col.key] === undefined || r[col.key] === null ? '' : col.kind === 'number' ? Number(r[col.key]) : r[col.key]), num: col.kind === 'number', align: col.align });
    }
    maxCols = Math.max(maxCols, flat.length);
    const hr = ws.addRow(flat.map((f) => f.label));
    hr.eachCell((cell) => {
      cell.font = { ...font, bold: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEDEDED' } };
      cell.alignment = al(start);
      cell.border = { bottom: { style: 'thin' } };
    });
    for (const row of tb.rows) {
      const r = ws.addRow(flat.map((f) => f.get(row)));
      r.eachCell((cell, i) => {
        cell.font = font;
        cell.alignment = al(flat[i - 1].num ? (rtl ? 'left' : 'right') : start);
        if (flat[i - 1].num && typeof cell.value === 'number') {
          if (flat[i - 1].amount) {
            const cur = ((row[flat[i - 1].key] || {}).currency) || '';
            cell.numFmt = cur === 'USD' || cur === 'Kz' ? `#,##0.00 "${cur}"` : '#,##0.00';
          } else cell.numFmt = flat[i - 1].label.includes('(') ? '#,##0.00' : '#,##0.######';
        }
      });
    }
    ws.addRow([]);
  }
  for (const r of spec.totals || []) {
    const row = ws.addRow([r.label, Number(r.usd || 0), Number(r.kz || 0)]);
    row.getCell(1).font = { ...font, bold: true };
    row.getCell(2).numFmt = '#,##0.00 "USD"';
    row.getCell(3).numFmt = '#,##0.00 "Kz"';
    row.getCell(1).alignment = al(start);
  }
  if (spec.notes) { ws.addRow([]); put([t(lang, 'notes')], { bold: true }); put([spec.notes]); }
  if (spec.footer) put([spec.footer]);
  for (let i = 1; i <= Math.max(maxCols, 3); i += 1) ws.getColumn(i).width = i === 1 ? 26 : 18;
  return Buffer.from(await wb.xlsx.writeBuffer());
}

module.exports = { renderXlsx };
