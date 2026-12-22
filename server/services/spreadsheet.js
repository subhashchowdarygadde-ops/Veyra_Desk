'use strict';
// Spreadsheet files for bulk onboarding, with no dependencies: CSV, and XLSX read and write.
// Safety: the file is treated as data only. Macros, embedded objects and external references are ignored, XML
// with a DTD or entity declarations is refused (no entity expansion), zip entries are read only from the central
// directory with size limits (no zip bombs), and nothing is written to disk. Formula cells yield their cached value.
const zlib = require('node:zlib');
const { HttpError } = require('../lib/http');

const MAX_UNPACKED = 20 * 1024 * 1024;
const MAX_ENTRIES = 200;
const MAX_ROWS = 5000;
const MAX_COLS = 60;

// ---------- zip ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// Reads the named entries of a zip archive. Anything not listed is ignored.
function readZip(buf, wanted) {
  const eocd = (() => {
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i -= 1) {
      if (buf.readUInt32LE(i) === 0x06054b50) return i;
    }
    return -1;
  })();
  if (eocd < 0) throw new HttpError(400, 'That file is not a valid Excel workbook.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw new HttpError(400, 'That workbook has too many parts.');
  const found = new Map();
  let unpacked = 0;
  for (let i = 0; i < count; i += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new HttpError(400, 'That file is not a valid Excel workbook.');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const crc = buf.readUInt32LE(p + 16);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!wanted.includes(name)) continue;
    if (flags & 0x1) throw new HttpError(400, 'Password-protected workbooks are not supported. Save a copy without a password.');
    if (method !== 0 && method !== 8) throw new HttpError(400, 'That workbook uses a compression method that is not supported.');
    unpacked += usize;
    if (unpacked > MAX_UNPACKED || (method === 8 && usize > csize * 200 + 1024)) throw new HttpError(400, 'That workbook is too large or too compressed to read safely.');
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new HttpError(400, 'That file is not a valid Excel workbook.');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + csize);
    let out;
    try {
      out = method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data, { maxOutputLength: MAX_UNPACKED });
    } catch {
      throw new HttpError(400, 'That workbook is too large or too compressed to read safely.');
    }
    if (out.length !== usize || crc32(out) !== crc) throw new HttpError(400, 'That workbook is damaged.');
    found.set(name, out);
  }
  return found;
}

// Writes a zip archive with stored (uncompressed) entries. Used for the downloadable template only.
function writeZip(input) {
  const entries = input instanceof Map ? [...input] : input;
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0x21, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(0x21, 14); central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data);
    centrals.push(central, nameBuf);
    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, end]);
}

// ---------- xml helpers (only what the workbook needs) ----------
function unescapeXml(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, code) => {
    if (code[0] === '#') return String.fromCodePoint(code[1] === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10));
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[code];
  });
}
const escapeXml = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function refuseDtd(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new HttpError(400, 'That workbook contains markup that is not allowed.');
}

function columnIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
const columnLetters = (index) => {
  let s = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

// ---------- xlsx read ----------
function parseSharedStrings(xml) {
  if (!xml) return [];
  refuseDtd(xml);
  const out = [];
  for (const si of xml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)) {
    const text = [...si[1].matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1])).join('');
    out.push(text);
  }
  return out;
}

function firstSheetPath(workbookXml, relsXml) {
  refuseDtd(workbookXml);
  const sheet = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbookXml);
  if (!sheet || !relsXml) throw new HttpError(400, 'That workbook has no worksheet.');
  const rel = new RegExp(`<Relationship\\b[^>]*\\bId="${sheet[1]}"[^>]*>`).exec(relsXml);
  const target = rel && /\bTarget="([^"]+)"/.exec(rel[0]);
  if (!target) throw new HttpError(400, 'That workbook has no worksheet.');
  const t = target[1].replace(/^\//, '');
  return t.startsWith('xl/') ? t : `xl/${t}`;
}

// Returns the rows of the first worksheet as arrays of strings.
function readXlsx(buf) {
  const files = readZip(buf, ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/sharedStrings.xml']);
  const workbook = files.get('xl/workbook.xml');
  if (!workbook) throw new HttpError(400, 'That file is not a valid Excel workbook.');
  const sheetPath = firstSheetPath(workbook.toString('utf8'), (files.get('xl/_rels/workbook.xml.rels') || Buffer.alloc(0)).toString('utf8'));
  const sheetFiles = readZip(buf, [sheetPath]);
  const sheet = sheetFiles.get(sheetPath);
  if (!sheet) throw new HttpError(400, 'That workbook has no readable worksheet.');
  const shared = parseSharedStrings((files.get('xl/sharedStrings.xml') || Buffer.alloc(0)).toString('utf8'));
  const xml = sheet.toString('utf8');
  refuseDtd(xml);
  const rows = [];
  for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= MAX_ROWS + 1) throw new HttpError(400, `A file can hold at most ${MAX_ROWS} rows.`);
    const values = [];
    for (const cell of row[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cell[1];
      const ref = /\br="([A-Z]+)\d+"/.exec(attrs);
      if (!ref) continue;
      const col = columnIndex(ref[1]);
      if (col >= MAX_COLS) throw new HttpError(400, `A file can hold at most ${MAX_COLS} columns.`);
      const type = /\bt="([^"]+)"/.exec(attrs);
      const body = cell[2] || '';
      let value = '';
      if (type && type[1] === 'inlineStr') {
        value = [...body.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((t) => unescapeXml(t[1])).join('');
      } else {
        const v = /<v>([\s\S]*?)<\/v>/.exec(body);
        if (v) {
          const raw = unescapeXml(v[1]);
          if (type && type[1] === 's') value = shared[Number(raw)] ?? '';
          else if (type && type[1] === 'e') value = '';
          else value = raw;
        }
      }
      while (values.length < col) values.push('');
      values[col] = value;
    }
    rows.push(Array.from(values, (v) => (v == null ? '' : v)));
  }
  return rows;
}

// Writes a workbook with the given sheets (name and rows). Text is written inline, so no shared strings are needed.
function writeXlsx(sheets) {
  const sheetXml = (rows) => {
    const body = rows.map((cells, r) => `<row r="${r + 1}">${cells.map((text, c) => (text === '' || text == null ? ''
      : `<c r="${columnLetters(c)}${r + 1}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(text)}</t></is></c>`)).join('')}</row>`).join('');
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${body}</sheetData></worksheet>`;
  };
  const entries = new Map();
  entries.set('[Content_Types].xml', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
    + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
    + sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')
    + '</Types>'));
  entries.set('_rels/.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'));
  entries.set('xl/workbook.xml', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'
    + sheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>'));
  entries.set('xl/_rels/workbook.xml.rels', Buffer.from('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    + sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + '</Relationships>'));
  sheets.forEach((s, i) => entries.set(`xl/worksheets/sheet${i + 1}.xml`, Buffer.from(sheetXml(s.rows), 'utf8')));
  return writeZip(entries);
}

// ---------- csv ----------
// RFC 4180 with a leading byte-order mark allowed. Commas separate, double quotes quote, CRLF or LF end lines.
function parseCsv(text) {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      rows.push(row); row = [];
      if (rows.length > MAX_ROWS + 1) throw new HttpError(400, `A file can hold at most ${MAX_ROWS} rows.`);
    } else field += ch;
  }
  if (quoted) throw new HttpError(400, 'A quoted value in the file is not closed.');
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

// Cells that a spreadsheet would run as formulas are prefixed so they stay text (CSV and XLSX output both).
const safeCell = (value) => {
  const text = value == null ? '' : String(value);
  return /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
};

function writeCsv(rows) {
  return rows.map((cells) => cells.map((c) => {
    const text = safeCell(c);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }).join(',')).join('\r\n') + '\r\n';
}

// Decides the kind of an uploaded file from its name and its bytes. Anything else is refused.
function detectKind(name, buf) {
  const lower = String(name || '').toLowerCase();
  if (buf.length >= 4 && buf.readUInt32LE(0) === 0x04034b50) {
    if (!lower.endsWith('.xlsx')) throw new HttpError(400, 'Only .xlsx and .csv files can be imported.');
    return 'xlsx';
  }
  if (lower.endsWith('.csv')) {
    if (buf.includes(0)) throw new HttpError(400, 'That file is not a readable CSV file.');
    return 'csv';
  }
  throw new HttpError(400, 'Only .xlsx and .csv files can be imported.');
}

// Parses an uploaded file into rows of text. The caller has already checked the size.
function parseUpload(name, buf) {
  const kind = detectKind(name, buf);
  if (kind === 'xlsx') return { kind, rows: readXlsx(buf) };
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { throw new HttpError(400, 'That CSV file must be saved as UTF-8.'); }
  return { kind, rows: parseCsv(text) };
}

module.exports = { parseUpload, detectKind, readXlsx, writeXlsx, parseCsv, writeCsv, safeCell, columnLetters, crc32, readZip, writeZip, MAX_ROWS };
