import PDFDocument from 'pdfkit';
import { fileURLToPath } from 'node:url';
import { SUBTEAMS } from './subteams.js';
import { clock } from './time.js';

const RED = '#b3282d', INK = '#1b2027', SOFT = '#5b6470', LINE = '#d5d9de';
const EDGE = 48, BOTTOM = 64, COLS = 3, GAP = 12;
const font = (name) => fileURLToPath(import.meta.resolve(`dejavu-fonts-ttf/ttf/${name}.ttf`));
const fmt = (d, o) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-AU', { timeZone: 'UTC', ...o });
// The fonts built into every PDF reader only cover Western European letters.
const BUILT_IN = /^[\x20-\x7e\xa0-\xff–—‘’“”…ŒœŠšŽžŸ]*$/;

/** Every subteam's shifts for one week, with the name of each person attending. Resolves to a Buffer. */
export function weekPdf(week, sessions) {
  const doc = new PDFDocument({ size: 'A4', margin: EDGE, bufferPages: true, info: { Title: `Team 4613 schedule, week of ${week}`, Author: 'Team 4613' } });
  const done = new Promise((resolve, reject) => {
    const parts = [];
    doc.on('data', (p) => parts.push(p)).on('end', () => resolve(Buffer.concat(parts))).on('error', reject);
  });
  const text = (s) => s.normalize('NFC');
  const plain = sessions.every((s) => s.attending.every((p) => BUILT_IN.test(text(p.name))));
  const regular = plain ? 'Helvetica' : font('DejaVuSans'), bold = plain ? 'Helvetica-Bold' : font('DejaVuSans-Bold');
  const width = doc.page.width - EDGE * 2, limit = doc.page.height - BOTTOM, col = (width - GAP * (COLS - 1)) / COLS;
  const style = (f, size, color) => doc.font(f).fontSize(size).fillColor(color);
  let y = EDGE;

  style(bold, 20, RED).text('Team 4613 schedule', EDGE, y);
  style(regular, 12, SOFT).text(`Week of ${fmt(week, { day: 'numeric', month: 'long', year: 'numeric' })}`, EDGE, y + 26);
  y += 56;

  const title = (team, note) => {
    doc.rect(EDGE, y, width, 24).fill(RED);
    style(bold, 12, 'white').text(team.name, EDGE + 10, y + 7, { lineBreak: false });
    if (note) style(regular, 9, 'white').text(note, EDGE, y + 8, { width: width - 10, align: 'right' });
    y += 34;
  };
  const isDraft = (team) => sessions.some((s) => s.subteam === team.id && !s.published);
  const newPage = (team) => { doc.addPage(); y = EDGE; title(team, isDraft(team) ? 'Draft, not published (continued)' : 'continued'); };

  for (const team of SUBTEAMS) {
    const list = sessions.filter((s) => s.subteam === team.id);
    const rowsOf = (s) => {
      style(regular, 10, INK);
      const cells = s.attending.map((p) => {
        const notes = [p.leader && 'leader', p.until && `until ${clock(p.until)}`].filter(Boolean);
        return text(p.name) + (notes.length ? ` (${notes.join(', ')})` : '');
      });
      if (!cells.length) cells.push('No one is free');
      return Array.from({ length: Math.ceil(cells.length / COLS) }, (_, i) => cells.slice(i * COLS, (i + 1) * COLS))
        .map((row) => ({ row, height: Math.max(...row.map((c) => doc.heightOfString(c, { width: col }))) + 4 }));
    };
    // Keep a heading with at least the first row of names under it.
    const first = list.length ? 22 + rowsOf(list[0])[0].height : 16;
    if (y + 34 + first > limit) { doc.addPage(); y = EDGE; }
    title(team, isDraft(team) ? 'Draft, not published' : '');
    if (!list.length) { style(regular, 10, SOFT).text('No shifts scheduled this week.', EDGE, y); y += 16; }
    list.forEach((s, i) => {
      const rows = rowsOf(s);
      if (y + 22 + rows[0].height > limit) newPage(team);
      else if (i) { doc.moveTo(EDGE, y).lineTo(EDGE + width, y).lineWidth(0.5).stroke(LINE); y += 10; }
      style(bold, 11, INK).text(`${fmt(s.date, { weekday: 'long', day: 'numeric', month: 'long' })}, ${clock(s.start)} – ${clock(s.end)}`, EDGE, y, { lineBreak: false });
      style(regular, 10, SOFT).text(`${s.attending.length} attending`, EDGE, y + 1, { width, align: 'right' });
      y += 20;
      for (const { row, height } of rows) {
        if (y + height > limit) newPage(team);
        style(regular, 10, INK);
        row.forEach((c, n) => doc.text(c, EDGE + n * (col + GAP), y, { width: col }));
        y += height;
      }
      y += 8;
    });
    y += 14;
  }

  const { count } = doc.bufferedPageRange();
  for (let i = 0; i < count; i++) {
    doc.switchToPage(i);
    doc.page.margins.bottom = 0; // otherwise writing in the footer starts another page
    style(regular, 9, SOFT).text(`Page ${i + 1} of ${count}`, EDGE, doc.page.height - 40, { width, align: 'right' });
  }
  doc.end();
  return done;
}
