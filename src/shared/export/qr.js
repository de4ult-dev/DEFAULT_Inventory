// A QR code drawn on a printed document. The library is qrcode-generator: no dependencies, and it hands back a
// grid of dark cells, so the PDF draws the code itself instead of embedding an image.
const qrcode = require('qrcode-generator');

// The grid: how many cells on a side, and which are dark.
function qrGrid(text, level = 'M') {
  const qr = qrcode(0, level);
  qr.addData(String(text));
  qr.make();
  const size = qr.getModuleCount();
  return { size, dark: (row, col) => qr.isDark(row, col) };
}

// Draws the code in a square box of `points` points at x,y, with the quiet zone a scanner needs.
function drawQr(doc, text, x, y, points) {
  const { size: modules, dark } = qrGrid(text);
  const quiet = 2;
  const cells = modules + quiet * 2;
  const cell = points / cells;
  doc.save();
  doc.rect(x, y, points, points).fill('#FFFFFF');
  for (let row = 0; row < modules; row += 1) {
    for (let col = 0; col < modules; col += 1) {
      if (!dark(row, col)) continue;
      doc.rect(x + (col + quiet) * cell, y + (row + quiet) * cell, cell + 0.2, cell + 0.2).fill('#000000');
    }
  }
  doc.restore();
}

module.exports = { qrGrid, drawQr };
