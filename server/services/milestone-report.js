'use strict';
const { buildReportPdf } = require('../lib/pdf');

function milestoneReportPdf(user, rows, q) {
  const period = [q.get('year') || 'All years', q.get('quarter') ? 'Q' + q.get('quarter') : ''].filter(Boolean).join(' ');
  const shared = rows.filter((r) => r.status === 'submitted').length;
  const sections = [{
    heading: 'Summary',
    fields: [['Employee', user.full_name], ['Review period', period], ['Milestones included', String(rows.length)], ['Shared with manager', String(shared)]],
  }];
  if (!rows.length) sections.push({ heading: 'Milestones', paragraphs: ['No milestones are recorded for this period.'] });
  else {
    sections.push({ heading: 'Milestones', blocks: rows.map((r) => ({
      title: `${r.title}  (${r.issue.key}, ${r.achievementDate})`,
      fields: [
        ['Category', r.categoryLabel], ['Client organisation', r.orgName], ['Significance', r.significance],
        ['Status', r.status === 'submitted' ? `Shared on ${String(r.submittedAt).slice(0, 10)}` : 'Draft'],
        ['My contribution', r.contribution || 'Not recorded'], ['Problem or challenge', r.challenge || 'Not recorded'],
        ['Actions and solution', r.actions || 'Not recorded'], ['Business or client impact', r.impact || 'Not recorded'],
        ['Client appreciations', r.appreciations ? `${r.appreciations} recorded on this ticket` : 'None recorded'],
      ],
      note: r.missing.length ? 'Missing before sharing: ' + r.missing.join('; ') : null,
    })) });
  }
  return buildReportPdf({
    title: 'Performance review preparation',
    subtitle: `Built from recorded milestones only · ${period}`,
    footerNote: 'Private employee record. Not for client distribution',
    sections,
  });
}

module.exports = { milestoneReportPdf };
