// Files that belong to a record rather than to a printed document: receipts, product images, the company logo.
// They live on the server disk (UPLOAD_DIR or ./uploads), one folder per document type, and are only ever served
// through an endpoint that asks for a login. The type is read from the bytes, never from the request.
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 5 * 1024 * 1024;

// UPLOAD_DIR wins so a deployment can keep files outside the app folder.
const root = () => process.env.UPLOAD_DIR || path.join(process.cwd(), 'uploads');
const folder = (name) => path.join(root(), name);

// Returns { mime, ext } from the first bytes, or null when the bytes are not one of the accepted types.
// `allow` narrows the list per record type: a product image is never a PDF.
function sniff(buf, allow = ['jpeg', 'png', 'webp', 'pdf']) {
  if (!buf || buf.length < 12) return null;
  if (allow.includes('jpeg') && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: '.jpg' };
  if (allow.includes('png') && buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: 'image/png', ext: '.png' };
  if (allow.includes('webp') && buf.slice(0, 4).toString() === 'RIFF' && buf.slice(8, 12).toString() === 'WEBP') return { mime: 'image/webp', ext: '.webp' };
  if (allow.includes('pdf') && buf.slice(0, 5).toString() === '%PDF-') return { mime: 'application/pdf', ext: '.pdf' };
  return null;
}

// Writes the bytes under folder(name) and returns the stored file name.
async function store(name, baseName, buf, ext) {
  const dir = folder(name);
  await fs.promises.mkdir(dir, { recursive: true });
  const storedName = `${baseName}-${Date.now()}${ext}`;
  await fs.promises.writeFile(path.join(dir, storedName), buf);
  return storedName;
}

async function remove(name, storedName) {
  if (!storedName) return;
  await fs.promises.unlink(path.join(folder(name), path.basename(storedName))).catch(() => {});
}

// A name the browser can save the file as. Only the tail is kept, so a path can never come back in.
const shownName = (filename, fallback) => path.basename(String(filename || fallback)).replace(/[^\w.\- ]/g, '_').slice(0, 100);

// Streams a stored file inline. Returns false when the file is no longer on the disk.
function send(res, name, file) {
  const full = path.join(folder(name), path.basename(file.storedName));
  if (!fs.existsSync(full)) return false;
  res.setHeader('Content-Type', file.mimeType || 'application/octet-stream');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Disposition', `inline; filename="${String(file.filename || 'file').replace(/"/g, '')}"`);
  fs.createReadStream(full).pipe(res);
  return true;
}

module.exports = { MAX_BYTES, folder, sniff, store, remove, shownName, send };
