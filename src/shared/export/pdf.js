const path = require('path');
const PDFDocument = require('pdfkit');
const { drawLine, wrap, fit, width } = require('./text');
const { t, statusWord } = require('./labels');
const { num, moneyLines, amountText } = require('./format');
const { drawQr } = require('./qr');

const FONT_DIR = path.join(__dirname, '..', '..', '..', 'assets', 'fonts');
const M = 40; // page margin
const INK = '#111111';
const MUTED = '#555555';
const LINE = '#BBBBBB';
const HEAD_BG = '#EDEDED';

function openDoc(info) {
  const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true, info });
  doc.registerFont('Latin', path.join(FONT_DIR, 'NotoSans-Regular.ttf'));
  doc.registerFont('LatinB', path.join(FONT_DIR, 'NotoSans-Bold.ttf'));
  doc.registerFont('Ar', path.join(FONT_DIR, 'NotoSansArabic-Regular.ttf'));
  doc.registerFont('ArB', path.join(FONT_DIR, 'NotoSansArabic-Bold.ttf'));
  return doc;
}

const lineH = (size) => size * 1.45;

/**
 * spec: {
 *   title, number, status, company: {name, legalName, phone, email, address, city, country, taxId},
 *   meta: [[label, value]],
 *   tables: [{ heading?, columns: [{ key, label, align?: 'start'|'end'|'center', weight?, kind?: 'text'|'money'|'amount' }], rows: [{...}] }],
 *     kind 'money' takes { usd, kz } and shows each currency it holds; kind 'amount' takes { amount, currency }
 *     and shows the one currency the row is in.
 *   totals: [{ label, usd, kz }]   // every row shows both currencies, never added together
 *   notes, footer
 * }
 * Returns a Buffer. lang 'ar' = right-to-left page.
 */
function renderPdf(spec, lang = 'en') {
  const rtl = lang === 'ar';
  return new Promise((resolve, reject) => {
    const doc = openDoc({ Title: `${spec.title} ${spec.number || ''}`.trim(), Producer: 'Inventory' });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - M * 2;
    const L = M;
    const bottom = () => doc.page.height - M - 18;
    const start = rtl ? 'right' : 'left';
    const endAlign = rtl ? 'left' : 'right';
    const alignOf = (a) => (a === 'end' ? endAlign : a === 'center' ? 'center' : start);
    let y = M;

    const text = (s, x, yy, w, o = {}) => drawLine(doc, String(s), x, yy, w, { rtl, align: start, ...o });

    function header() {
      const c = spec.company || {};
      const half = W * 0.58;
      const nameX = rtl ? L + W - half : L;
      text(c.name || '', nameX, y, half, { size: 16, bold: true, color: INK });
      let yy = y + lineH(16);
      const info = [c.legalName, [c.address, c.city, c.country].filter(Boolean).join(', '), [c.phone, c.email].filter(Boolean).join('  '), c.taxId ? `${t(lang, 'taxId')}: ${c.taxId}` : '']
        .filter(Boolean);
      for (const s of info) for (const ln of wrap(doc, s, half, 9, false, rtl)) { text(ln, nameX, yy, half, { size: 9, color: MUTED }); yy += lineH(9); }
      const tx = rtl ? L : L + W - (W - half);
      const tw = W - half;
      text(spec.title, tx, y, tw, { size: 16, bold: true, align: endAlign, color: INK });
      let ty = y + lineH(16);
      if (spec.number) { text(spec.number, tx, ty, tw, { size: 12, bold: true, align: endAlign }); ty += lineH(12); }
      if (spec.status) { text(statusWord(lang, spec.status), tx, ty, tw, { size: 10, align: endAlign, color: MUTED }); ty += lineH(10); }
      y = Math.max(yy, ty) + 8;
      doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.8).strokeColor(INK).stroke();
      y += 10;
    }

    function ensure(h, redo) {
      if (y + h <= bottom()) return;
      doc.addPage();
      y = M;
      if (redo) redo();
    }

    function meta() {
      const rows = (spec.meta || []).filter((m) => m[1] !== '' && m[1] != null);
      if (!rows.length) return;
      // the QR takes the right corner, so the facts stay on the other side of it
      const colW = spec.qr ? (W * 0.62) / 2 : W / 2;
      for (let i = 0; i < rows.length; i += 2) {
        const pair = rows.slice(i, i + 2);
        const cells = pair.map(([k, v]) => {
          const vw = colW - 8;
          return { k, lines: wrap(doc, String(v), vw * 0.6, 10, false, rtl) };
        });
        const h = Math.max(...cells.map((c) => c.lines.length)) * lineH(10);
        ensure(h);
        cells.forEach((c, idx) => {
          const x = rtl ? L + W - colW * (idx + 1) : L + colW * idx;
          const lw = colW * 0.38;
          const labelX = rtl ? x + colW - lw : x;
          text(c.k, labelX, y, lw, { size: 9, color: MUTED });
          const vx = rtl ? x : x + lw;
          c.lines.forEach((ln, j) => text(ln, vx, y + j * lineH(10), colW * 0.6, { size: 10, color: INK, align: rtl ? 'right' : 'left' }));
        });
        y += h + 2;
      }
      y += 6;
    }

    function cellLines(col, v, w) {
      if (col.kind === 'money') return moneyLines(v);
      // One currency, the row's own: a zero still shows its currency (0.00 Kz, never a guessed USD).
      if (col.kind === 'amount') return fit(doc, amountText(v && v.amount !== undefined ? v.amount : 0, (v && v.currency) || '').trim(), w - 8, 9, false, rtl);
      const s = v === null || v === undefined ? '' : String(v);
      return fit(doc, s, w - 8, 9, false, rtl);
    }

    function table(tb) {
      const cols = tb.columns;
      const totalWeight = cols.reduce((s, c) => s + (c.weight || 1), 0);
      const ws = cols.map((c) => (W * (c.weight || 1)) / totalWeight);
      const order = rtl ? cols.map((_, i) => i).reverse() : cols.map((_, i) => i);
      const xs = []; // x of each column in visual order
      let cx = L;
      for (const i of order) { xs[i] = cx; cx += ws[i]; }
      if (tb.heading) {
        ensure(lineH(11) + 30);
        text(tb.heading, L, y, W, { size: 11, bold: true });
        y += lineH(11) + 2;
      }
      const head = () => {
        // A long heading wraps inside its column instead of running into the next one.
        const lines = cols.map((c, i) => fit(doc, c.label, ws[i] - 8, 9, true, rtl));
        const h = Math.max(1, ...lines.map((l) => l.length)) * lineH(9) + 6;
        doc.rect(L, y, W, h).fill(HEAD_BG);
        cols.forEach((c, i) => lines[i].forEach((ln, j) => text(ln, xs[i] + 4, y + 3 + j * lineH(9), ws[i] - 8, { size: 9, bold: true, align: alignOf(c.align), color: INK })));
        y += h;
      };
      ensure(60);
      head();
      for (const row of tb.rows) {
        const lines = cols.map((c, i) => cellLines(c, row[c.key], ws[i]));
        const h = Math.max(1, ...lines.map((l) => l.length)) * lineH(9) + 5;
        ensure(h, head);
        cols.forEach((c, i) => lines[i].forEach((ln, j) => text(ln, xs[i] + 4, y + 2 + j * lineH(9), ws[i] - 8, { size: 9, align: alignOf(c.align), color: INK })));
        y += h;
        doc.moveTo(L, y).lineTo(L + W, y).lineWidth(0.3).strokeColor(LINE).stroke();
      }
      if (!tb.rows.length) { text(t(lang, 'none'), L + 4, y + 2, W, { size: 9, color: MUTED }); y += lineH(9) + 4; }
      y += 10;
    }

    function totals() {
      const rows = spec.totals || [];
      if (!rows.length) return;
      const bw = Math.min(W * 0.6, 280);
      const bx = rtl ? L : L + W - bw;
      ensure(rows.length * lineH(10) * 2 + 10);
      for (const r of rows) {
        const lines = moneyLines(r, { both: true });
        const h = lines.length * lineH(10);
        ensure(h + 4);
        // label on the reading-start side, amounts on the other side
        text(r.label, rtl ? bx + bw * 0.6 : bx, y, bw * 0.4, { size: 10, bold: !!r.bold, color: INK });
        lines.forEach((ln, j) => text(ln, rtl ? bx : bx + bw * 0.4, y + j * lineH(10), bw * 0.6, { size: 10, bold: !!r.bold, align: endAlign }));
        y += h + 3;
      }
      y += 6;
    }

    function para(label, body) {
      if (!body) return;
      const lines = wrap(doc, body, W, 9, false, rtl);
      ensure(lineH(9) * (lines.length + 1));
      if (label) { text(label, L, y, W, { size: 9, bold: true, color: MUTED }); y += lineH(9); }
      for (const ln of lines) { text(ln, L, y, W, { size: 9, color: INK }); y += lineH(9); }
      y += 6;
    }

    header();
    let qrBottom = 0;
    if (spec.qr) {
      const qs = 72; // about 25mm on A4: each module stays above half a millimetre, which is what a phone camera needs
      // the code sits in the corner away from the facts, so it never runs under them in either direction
      drawQr(doc, spec.qr, rtl ? L : L + W - qs, y, qs);
      qrBottom = y + qs + 8;
    }
    meta();
    if (y < qrBottom) y = qrBottom;
    for (const tb of spec.tables || []) table(tb);
    totals();
    // The amount in words, one line per currency, and the name of the person who made the document.
    if ((spec.words || []).length) {
      ensure(lineH(9) * (spec.words.length + 1));
      text(t(lang, 'amountInWords'), L, y, W, { size: 9, bold: true, color: MUTED });
      y += lineH(9);
      for (const one of spec.words) {
        for (const ln of wrap(doc, one, W, 9, false, rtl)) {
          ensure(lineH(9));
          text(ln, L, y, W, { size: 9, color: INK });
          y += lineH(9);
        }
      }
      y += 6;
    }
    if (spec.signature) {
      ensure(lineH(10) * 4);
      y += 16;
      doc.moveTo(rtl ? L + W * 0.45 : L + W * 0.55, y).lineTo(L + W, y).lineWidth(0.6).strokeColor(LINE).stroke();
      y += 5;
      // Label and name on their own lines: one mixed string reverses itself in Arabic.
      const sigAlign = rtl ? start : endAlign; // the side the rule ends on, in either direction
      text(t(lang, 'signature'), L, y, W, { size: 9, color: MUTED, align: sigAlign });
      y += lineH(9);
      text(spec.signature, L, y, W, { size: 10, color: INK, align: sigAlign });
      y += lineH(10) + 8;
    }
    para(t(lang, 'notes'), spec.notes);
    para('', spec.footer);

    // page numbers, on every page, after the layout is final
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i += 1) {
      doc.switchToPage(range.start + i);
      const label = `${t(lang, 'page')} ${i + 1} ${t(lang, 'of')} ${range.count}`;
      drawLine(doc, label, L, doc.page.height - M - 4, W, { size: 8, align: 'center', rtl, color: MUTED });
    }
    doc.end();
  });
}

module.exports = { renderPdf };
