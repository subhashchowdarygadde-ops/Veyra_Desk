'use strict';
// The spreadsheet layer: reading and writing .xlsx and .csv files without any library. Uploads are untrusted, so
// these tests also check what is refused: encrypted or DTD-bearing XML, damaged or oversized archives, and cells
// that a spreadsheet program would run as formulas.
//   node --test tests/data/spreadsheet.test.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const S = require('../../server/services/spreadsheet');

const rows = [
  ['Employee Name', 'Email Address', 'Team'],
  ['Bo & "Co"', 'bo@example.com', 'Ops, East'],
  ['Line one\nline two', 'x@example.com', '  spaced  '],
];

// One ZIP holding one entry, written by hand so the tests can control the flags, method, checksum and sizes.
function zipEntry(name, stored, { method = 0, flags = 0, crc, usize } = {}) {
  const nameBuf = Buffer.from(name);
  const data = method === 8 ? zlib.deflateRawSync(stored) : stored;
  const sum = crc === undefined ? S.crc32(stored) : crc;
  const size = usize === undefined ? stored.length : usize;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(flags, 6);
  local.writeUInt16LE(method, 8);
  local.writeUInt32LE(sum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(size, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(flags, 8);
  central.writeUInt16LE(method, 10);
  central.writeUInt32LE(sum, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(size, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  central.writeUInt32LE(0, 42);
  const localBlock = Buffer.concat([local, nameBuf, data]);
  const centralBlock = Buffer.concat([central, nameBuf]);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(centralBlock.length, 12);
  end.writeUInt32LE(localBlock.length, 16);
  return Buffer.concat([localBlock, centralBlock, end]);
}

test('an Excel workbook written by Veyra reads back to the same cells', () => {
  const buf = S.writeXlsx([{ name: 'Employees', rows }]);
  assert.equal(buf.subarray(0, 4).toString('binary'), 'PK\u0003\u0004');
  assert.deepEqual(S.readXlsx(buf), rows);
});

test('a CSV file reads quoted fields, embedded commas and line breaks, and ignores a byte-order mark', () => {
  const text = '\uFEFFName,Team\r\n"Smith, Jo","Ops ""East"""\r\nAnn,Finance\n';
  assert.deepEqual(S.parseCsv(text), [['Name', 'Team'], ['Smith, Jo', 'Ops "East"'], ['Ann', 'Finance']]);
});

test('CSV output neutralises spreadsheet formulas so a cell cannot run when opened', () => {
  const out = S.writeCsv([['=HYPERLINK("http://x")', '+1', '-2', '@sum', 'plain']]);
  assert.match(out, /'=HYPERLINK/);
  assert.match(out, /'\+1/);
  assert.match(out, /'-2/);
  assert.match(out, /'@sum/);
  assert.match(out, /,plain/);
});

test('an upload is recognised by its content as well as its name', () => {
  assert.equal(S.detectKind('people.csv', Buffer.from('a,b\n1,2')), 'csv');
  assert.equal(S.detectKind('people.xlsx', S.writeXlsx([{ name: 'S', rows: [['a']] }])), 'xlsx');
  assert.throws(() => S.detectKind('people.xlsx', Buffer.from('PK-not-really-a-zip-file')), /Only .xlsx and .csv/);
  assert.throws(() => S.detectKind('people.csv', Buffer.from([0x00, 0x01, 0x02])), /readable CSV/);
  assert.throws(() => S.detectKind('people.exe', Buffer.from('MZ')), /Only .xlsx and .csv/);
});

test('a workbook whose sheet declares an entity is refused, so no entities are expanded', () => {
  const good = S.writeXlsx([{ name: 'Employees', rows: [['a', 'b'], ['1', '2']] }]);
  const parts = S.readZip(good, ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels', 'xl/worksheets/sheet1.xml']);
  const hostile = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><worksheet><sheetData><row><c t="inlineStr"><is><t>&a;</t></is></c></row></sheetData></worksheet>';
  parts.set('xl/worksheets/sheet1.xml', Buffer.from(hostile));
  const rebuilt = S.writeZip(parts);
  assert.throws(() => S.readXlsx(rebuilt), /not allowed/);
});

test('a password-protected archive is refused', () => {
  const buf = zipEntry('a.txt', Buffer.from('hello'), { flags: 1 });
  assert.throws(() => S.readZip(buf, ['a.txt']), /Password-protected/);
});

test('a damaged entry (wrong checksum) is refused', () => {
  const buf = zipEntry('a.txt', Buffer.from('hello'), { crc: 0x12345678 });
  assert.throws(() => S.readZip(buf, ['a.txt']), /damaged/);
});

test('a deflated entry is read when its checksum and size are true', () => {
  const body = Buffer.from('<worksheet>hello</worksheet>');
  const buf = zipEntry('sheet.xml', body, { method: 8 });
  assert.equal(S.readZip(buf, ['sheet.xml']).get('sheet.xml').toString(), body.toString());
});

test('an entry that expands far beyond its compressed size is refused before it is inflated', () => {
  const plain = Buffer.alloc(30 * 1024 * 1024, 0x61);
  const buf = zipEntry('bomb.xml', plain, { method: 8 });
  assert.throws(() => S.readZip(buf, ['bomb.xml']), /too large or too compressed/);
});

test('a stored archive round-trips through the reader', () => {
  const buf = S.writeZip([['one.txt', Buffer.from('alpha')], ['two/three.txt', Buffer.from('beta')]]);
  const entries = S.readZip(buf, ['one.txt', 'two/three.txt']);
  assert.equal(entries.get('one.txt').toString(), 'alpha');
  assert.equal(entries.get('two/three.txt').toString(), 'beta');
});

test('column letters follow the spreadsheet convention', () => {
  assert.equal(S.columnLetters(0), 'A');
  assert.equal(S.columnLetters(25), 'Z');
  assert.equal(S.columnLetters(26), 'AA');
  assert.equal(S.columnLetters(701), 'ZZ');
});
