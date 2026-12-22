'use strict';
// Dependency-free PDF export for one issue. It writes a plain, text-only PDF using the
// standard Helvetica fonts (no font files to embed) and uncompressed content streams.
// The input is the same view `issueDetail` builds for the requesting user, so a client copy
// can never contain internal notes, internal attachments or staff-only history.

const PAGE_W = 595; // A4, in PostScript points
const PAGE_H = 842;
const MARGIN = 50;
const BOTTOM = 56;
const CONTENT_W = PAGE_W - MARGIN * 2;
const CHAR_RATIO = 0.52; // average Helvetica glyph width as a share of the font size

const INK = '0.12 0.14 0.18';
const MUTED = '0.40 0.44 0.50';
const ACCENT = '0.15 0.37 0.70';
const WARN = '0.60 0.38 0.00';
const RULE = '0.82 0.85 0.89';

const KIND_LABEL = { message: 'Message', finding: 'Finding', decision: 'Decision', action: 'Action item' };

// Convert text to characters Helvetica/WinAnsi can show. Anything else becomes "?".
function toPdfText(value) {
  const s = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[–—]/g, '-')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/ /g, ' ')
    .replace(/\t/g, ' ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '');
  return s.replace(/[^\n -~¡-ÿ]/g, '?');
}

// Escape a string for a PDF literal. Content is written as latin1 bytes, which match WinAnsi for 0xA0-0xFF.
function pdfString(s) {
  return '(' + s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)') + ')';
}

// Greedy word wrap by estimated width. Very long words are split.
function wrap(text, size, maxWidth) {
  const max = Math.max(12, Math.floor(maxWidth / (size * CHAR_RATIO)));
  const out = [];
  for (const para of toPdfText(text).split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (let word of para.trim().split(/\s+/)) {
      while (word.length > max) {
        if (line) { out.push(line); line = ''; }
        out.push(word.slice(0, max));
        word = word.slice(max);
      }
      if (!line) line = word;
      else if (line.length + 1 + word.length <= max) line += ' ' + word;
      else { out.push(line); line = word; }
    }
    if (line) out.push(line);
  }
  return out.length ? out : [''];
}

function fmtDate(value) {
  if (!value) return '-';
  const s = String(value);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : s.replace('T', ' ').slice(0, 16);
}

class Doc {
  constructor() {
    this.pages = [];
    this.newPage();
  }

  newPage() {
    this.ops = [];
    this.pages.push(this.ops);
    this.y = PAGE_H - MARGIN;
  }

  // Start a new page if `height` points would run into the footer area.
  ensure(height) {
    if (this.y - height < BOTTOM) this.newPage();
  }

  draw(str, x, baseline, { size = 10, bold = false, color = INK } = {}) {
    this.ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${color} rg ${x.toFixed(2)} ${baseline.toFixed(2)} Td ${pdfString(str)} Tj ET`);
  }

  // Paragraph text at the current position, wrapped to the content width.
  text(str, { size = 10, bold = false, color = INK, indent = 0, lead = 1.38 } = {}) {
    for (const line of wrap(str, size, CONTENT_W - indent)) {
      this.ensure(size * lead);
      this.y -= size * lead;
      if (line) this.draw(line, MARGIN + indent, this.y, { size, bold, color });
    }
  }

  heading(str) {
    this.ensure(40);
    this.y -= 22;
    this.draw(str.toUpperCase(), MARGIN, this.y, { size: 9, bold: true, color: ACCENT });
    this.rule();
    this.y -= 4;
  }

  rule() {
    this.ops.push(`${RULE} RG 0.6 w ${MARGIN} ${(this.y - 6).toFixed(2)} m ${PAGE_W - MARGIN} ${(this.y - 6).toFixed(2)} l S`);
    this.y -= 12;
  }

  // Label in the left column, value wrapped in the right column.
  field(label, value) {
    const lines = wrap(value === null || value === undefined || value === '' ? '-' : String(value), 10, CONTENT_W - 130);
    this.ensure(lines.length * 14 + 2);
    lines.forEach((line, i) => {
      this.y -= 14;
      if (i === 0) this.draw(label, MARGIN, this.y, { size: 9, bold: true, color: MUTED });
      this.draw(line, MARGIN + 130, this.y, { size: 10 });
    });
  }
}

function buildIssuePdf(detail, { staff = false, generatedAt = new Date() } = {}) {
  const i = detail.issue;
  const doc = new Doc();
  const stamp = generatedAt.toISOString().slice(0, 16).replace('T', ' ');

  // Title block
  doc.text(i.key, { size: 10, bold: true, color: ACCENT });
  doc.text(i.title, { size: 16, bold: true, lead: 1.25 });
  doc.text(i.orgName || '', { size: 10, color: MUTED });
  doc.rule();

  // Details
  doc.heading('Details');
  doc.field('Status', i.status + (i.closed ? ' (closed)' : '') + (i.overdue ? ' - overdue' : ''));
  doc.field('Priority', i.priority);
  doc.field('Client', i.orgName);
  doc.field('Client reference', i.clientRef);
  doc.field('Product / module', i.product);
  doc.field('Category', i.category);
  doc.field('Responsible team', i.responsibleTeam);
  doc.field('Assignee', i.assignee ? i.assignee.name : 'Unassigned');
  doc.field('Reported by', i.createdBy ? i.createdBy.name : '');
  doc.field('Reported', fmtDate(i.reportedAt));
  doc.field('Target date', fmtDate(i.targetDate));
  doc.field('Last updated', fmtDate(i.updatedAt));
  if (i.reopenCount) doc.field('Reopened', `${i.reopenCount} time(s)`);
  if (i.impact) doc.field('Impact', i.impact);
  if (staff && i.sla) {
    doc.field('Response due', fmtDate(i.responseDue));
    doc.field('Resolution due', fmtDate(i.resolveDue));
  }

  // Description and resolution
  doc.heading('Description');
  doc.text(i.description || 'No description.');
  if (i.resolutionSummary) {
    doc.heading('Resolution summary');
    doc.text(i.resolutionSummary);
  }

  // Attachments and related issues
  if (detail.issueAttachments && detail.issueAttachments.length) {
    doc.heading('Attached files');
    for (const a of detail.issueAttachments) doc.text(`${a.name}  (uploaded by ${a.uploadedBy}, ${fmtDate(a.createdAt)})`, { indent: 8 });
  }
  if (detail.links && detail.links.length) {
    doc.heading('Related issues');
    for (const l of detail.links) doc.text(`${l.key}  ${l.title}  (${l.type}, ${l.status})`, { indent: 8 });
  }

  // Conversation and status history, in the order the viewer is allowed to see
  doc.heading('Conversation and status history');
  if (!detail.timeline.length) doc.text('No entries yet.', { color: MUTED });
  for (const entry of detail.timeline) {
    if (entry.type === 'status') {
      const s = entry.status;
      doc.ensure(30);
      doc.text(`${fmtDate(s.at)}  Status changed from ${s.from} to ${s.to}${s.by ? ' by ' + s.by : ''}`, { bold: true, color: MUTED, size: 9, lead: 1.5 });
      if (s.reason) doc.text(`Reason: ${s.reason}`, { indent: 12, size: 9, color: MUTED });
      continue;
    }
    const c = entry.comment;
    const internal = c.visibility === 'internal';
    const tag = [KIND_LABEL[c.kind] || 'Message', internal ? 'INTERNAL NOTE' : null].filter(Boolean).join(' - ');
    doc.ensure(30);
    doc.text(`${fmtDate(c.createdAt)}  ${c.author.name}${c.author.roleLabel ? ' (' + c.author.roleLabel + ')' : ''}  |  ${tag}`, {
      bold: true, size: 9, color: internal ? WARN : MUTED, lead: 1.5,
    });
    doc.text(c.body, { indent: 12 });
    if (c.actionDone) doc.text(`Action completed${c.actionDone.by ? ' by ' + c.actionDone.by : ''} on ${fmtDate(c.actionDone.at)}`, { indent: 12, size: 9, color: MUTED });
    for (const a of c.attachments || []) doc.text(`Attachment: ${a.name}`, { indent: 12, size: 9, color: MUTED });
    doc.y -= 6;
  }

  // Footers: page numbers and copy type, drawn once the page count is known
  const total = doc.pages.length;
  const copy = staff ? 'Internal copy - includes internal notes, do not share with clients' : 'Client copy';
  doc.pages.forEach((ops, index) => {
    const footerDoc = { ops };
    const footer = `${i.key}  |  ${copy}  |  Exported ${stamp}  |  Page ${index + 1} of ${total}`;
    footerDoc.ops.push(`BT /F1 8 Tf ${MUTED} rg ${MARGIN} 30 Td ${pdfString(toPdfText(footer))} Tj ET`);
  });

  return assemble(doc.pages);
}

function assemble(pages) {
  const count = pages.length;
  // Object layout: 1 catalog, 2 page tree, 3 regular font, 4 bold font, then (page, content) pairs.
  const objects = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pages.map((_, n) => `${5 + n * 2} 0 R`).join(' ')}] /Count ${count} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  pages.forEach((ops, n) => {
    const pageId = 5 + n * 2;
    const contentId = pageId + 1;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`;
    const body = Buffer.from(ops.join('\n'), 'latin1');
    objects[contentId] = Buffer.concat([
      Buffer.from(`<< /Length ${body.length} >>\nstream\n`, 'latin1'),
      body,
      Buffer.from('\nendstream', 'latin1'),
    ]);
  });

  const chunks = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let offset = chunks[0].length;
  const offsets = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = offset;
    const piece = Buffer.concat([
      Buffer.from(`${id} 0 obj\n`, 'latin1'),
      Buffer.isBuffer(objects[id]) ? objects[id] : Buffer.from(objects[id], 'latin1'),
      Buffer.from('\nendobj\n', 'latin1'),
    ]);
    chunks.push(piece);
    offset += piece.length;
  }

  // Cross-reference entries must be exactly 20 bytes each.
  const size = objects.length;
  let xref = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let id = 1; id < size; id++) xref += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref, 'latin1'));
  return Buffer.concat(chunks);
}

// Structured report: a title, then sections of paragraphs and labelled blocks.
// Callers supply recorded text only; this function does not add or infer content.
function buildReportPdf({ title, subtitle = '', footerNote = '', sections = [] }) {
  const doc = new Doc();
  doc.text(title, { size: 16, bold: true, lead: 1.25 });
  if (subtitle) doc.text(subtitle, { size: 10, color: MUTED });
  doc.rule();
  for (const sec of sections) {
    doc.heading(sec.heading);
    for (const p of sec.paragraphs || []) doc.text(p);
    for (const block of sec.blocks || []) {
      doc.ensure(40);
      doc.y -= 8;
      doc.text(block.title, { bold: true, size: 11, lead: 1.4 });
      for (const [label, value] of block.fields || []) doc.field(label, value);
      if (block.note) doc.text(block.note, { size: 9, color: WARN });
    }
  }
  const total = doc.pages.length;
  doc.pages.forEach((ops, index) => {
    const line = `${footerNote}  |  Page ${index + 1} of ${total}`;
    ops.push(`BT /F1 8 Tf ${MUTED} rg ${MARGIN} 30 Td ${pdfString(toPdfText(line))} Tj ET`);
  });
  return assemble(doc.pages);
}

module.exports = { buildIssuePdf, buildReportPdf, toPdfText, wrap };
