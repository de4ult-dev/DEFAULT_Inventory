// Mixed Arabic / Latin text for PDFs, without a layout engine.
// Arabic needs two things pdfkit does not do alone: pick a font that has the glyphs (the Arabic font has no Latin
// letters, the Latin font has no Arabic) and put right-to-left and left-to-right pieces in the right visual order.
// pdfkit + fontkit already join and reverse the letters inside ONE Arabic run; this file splits a line into runs,
// picks the font per run and orders the runs for the paragraph direction. Numbers always stay left-to-right.

const AR = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;
const LTR = /[A-Za-z0-9\u00C0-\u024F]/;
const isAr = (c) => AR.test(c);
const isLtr = (c) => LTR.test(c);

// -> [{ text, rtl }] in logical order. Neutral characters (space, punctuation) join the run around them,
// or follow the paragraph direction when the neighbours disagree.
function runs(text, baseRtl) {
  const chars = Array.from(String(text));
  const dir = chars.map((c) => (isAr(c) ? 'R' : isLtr(c) ? 'L' : 'N'));
  // Punctuation that touches a Latin letter or digit (+244, A-1, 5%) belongs to it: the Arabic font has no glyph for it.
  chars.forEach((c, i) => {
    if (dir[i] === 'N' && /[\x21-\x2F\x3A-\x40\x5B-\x60\x7B-\x7E]/.test(c)) {
      if (dir[i - 1] === 'L' || (i + 1 < chars.length && isLtr(chars[i + 1]))) dir[i] = 'L';
    }
  });
  for (let i = 0; i < chars.length; i += 1) {
    if (dir[i] !== 'N') continue;
    let j = i;
    while (j < chars.length && dir[j] === 'N') j += 1;
    const prev = i > 0 ? dir[i - 1] : null;
    const next = j < chars.length ? dir[j] : null;
    // A "." or "," between digits belongs to the number.
    const fill = prev && next && prev === next ? prev : baseRtl ? 'R' : 'L';
    const numberGlue = prev === 'L' && next === 'L';
    for (let k = i; k < j; k += 1) dir[k] = numberGlue ? 'L' : fill;
    i = j - 1;
  }
  const out = [];
  chars.forEach((c, i) => {
    const rtl = dir[i] === 'R';
    const last = out[out.length - 1];
    if (last && last.rtl === rtl) last.text += c;
    else out.push({ text: c, rtl });
  });
  return out;
}

// Visual order, left to right on the page.
function visual(text, baseRtl) {
  const r = runs(text, baseRtl);
  return baseRtl ? r.reverse() : r;
}

// Fonts are registered by the pdf module under these names.
const fontFor = (run, bold) => (run.rtl ? (bold ? 'ArB' : 'Ar') : bold ? 'LatinB' : 'Latin');

// The Arabic font has no glyph for some punctuation, "(" and ")" and "/" among them, and pdfkit draws a missing
// glyph as an empty box. A piece the Arabic font cannot draw is set in the Latin font instead, so an Arabic label
// with brackets or a slash prints cleanly. Coverage is asked of the font itself, once per piece.
const coverage = new Map();
function arCovers(doc, word, bold) {
  const name = bold ? 'ArB' : 'Ar';
  const key = `${name}\u0000${word}`;
  if (coverage.has(key)) return coverage.get(key);
  const prev = doc._font;
  doc.font(name);
  const f = doc._font && doc._font.font;
  const ok = !(f && typeof f.hasGlyphForCodePoint === 'function')
    ? true
    : Array.from(word).every((c) => f.hasGlyphForCodePoint(c.codePointAt(0)));
  if (prev) doc._font = prev;
  coverage.set(key, ok);
  return ok;
}

// One right-to-left word as pieces in visual order. An Arabic word is one piece; a word mixing Arabic letters
// with punctuation the Arabic font lacks is cut into an Arabic piece and a Latin piece, so the letters keep their
// font and the punctuation is drawn by a font that has it.
function rtlPieces(doc, word, bold) {
  const arFont = fontFor({ rtl: true }, bold);
  if (arCovers(doc, word, bold)) return [{ text: word, font: arFont }];
  const out = [];
  for (const c of Array.from(word)) {
    const font = isAr(c) ? arFont : bold ? 'LatinB' : 'Latin';
    const last = out[out.length - 1];
    if (last && last.font === font) last.text += c;
    else out.push({ text: c, font });
  }
  return out.reverse();
}

// Arabic words are drawn one at a time with a space gap measured from the Latin font. In pdfkit the space glyph
// inside an Arabic run came out with no width, which glued words together.
const gapOf = (doc, size) => doc.font('Latin').fontSize(size).widthOfString(' ');

// Pieces to draw, left to right: { text, font, gapAfter }
function atoms(doc, text, size, bold, baseRtl) {
  const out = [];
  for (const r of visual(text, baseRtl)) {
    const font = fontFor(r, bold);
    if (!r.rtl) { out.push({ text: r.text, font, gap: 0 }); continue; }
    const lead = /^\s/.test(r.text);
    const trail = /\s$/.test(r.text);
    const words = r.text.split(/\s+/).filter(Boolean).reverse(); // visual order inside a right-to-left run
    // right-to-left: a space at the logical end sits on the visual left, one at the start on the visual right
    if (trail) out.push({ text: '', font, gap: 1 });
    words.forEach((w, i) => {
      const gap = i < words.length - 1 ? 1 : 0;
      const pieces = rtlPieces(doc, w, bold);
      pieces.forEach((pc, j) => out.push({ text: pc.text, font: pc.font, gap: j === pieces.length - 1 ? gap : 0 }));
    });
    if (lead) out.push({ text: '', font, gap: 1 });
  }
  return out;
}

function width(doc, text, size, bold, baseRtl) {
  const g = gapOf(doc, size);
  let w = 0;
  for (const a of atoms(doc, text, size, bold, baseRtl)) w += (a.text ? doc.font(a.font).fontSize(size).widthOfString(a.text) : 0) + a.gap * g;
  return w;
}

// Greedy word wrap on the logical text. Returns lines (strings in logical order).
function wrap(doc, text, maxWidth, size, bold, baseRtl) {
  const out = [];
  for (const para of String(text).split(/\r?\n/)) {
    const words = para.split(/\s+/).filter(Boolean);
    let line = '';
    for (const w of words) {
      const t = line ? `${line} ${w}` : w;
      if (!line || width(doc, t, size, bold, baseRtl) <= maxWidth) line = t;
      else { out.push(line); line = w; }
    }
    out.push(line);
  }
  return out;
}

// Like wrap, but a word wider than the line on its own (a barcode, a long code) is cut into pieces that fit
// instead of running over the next column.
function fit(doc, text, maxWidth, size, bold, baseRtl) {
  const out = [];
  for (const ln of wrap(doc, text, maxWidth, size, bold, baseRtl)) {
    if (width(doc, ln, size, bold, baseRtl) <= maxWidth) { out.push(ln); continue; }
    let buf = '';
    for (const ch of Array.from(ln)) {
      const t = buf + ch;
      if (buf && width(doc, t, size, bold, baseRtl) > maxWidth) { out.push(buf); buf = ch; } else buf = t;
    }
    if (buf) out.push(buf);
  }
  return out;
}

// Draw one line inside [x, x + w]. align: 'left' | 'right' | 'center'.
function drawLine(doc, text, x, y, w, { size = 10, bold = false, align = 'left', rtl = false, color = '#000' } = {}) {
  const parts = atoms(doc, text, size, bold, rtl);
  const g = gapOf(doc, size);
  const total = width(doc, text, size, bold, rtl);
  let cx = align === 'right' ? x + w - total : align === 'center' ? x + (w - total) / 2 : x;
  doc.fillColor(color);
  for (const a of parts) {
    if (a.text) {
      doc.font(a.font).fontSize(size);
      doc.text(a.text, cx, y, { lineBreak: false });
      cx += doc.widthOfString(a.text);
    }
    cx += a.gap * g;
  }
}

module.exports = { runs, visual, width, wrap, fit, drawLine, isAr };
