import ExcelJS from 'exceljs';
import { DAYS, DAY_NAMES, parseAvailability, isDate } from './time.js';
import { SUBTEAMS, parseSubteams } from './subteams.js';

const pad = (n) => String(n).padStart(2, '0');

function cellText(cell) {
  let v = cell.value;
  if (v && typeof v === 'object' && 'result' in v) v = v.result;
  if (v == null) return '';
  if (v instanceof Date) return v;
  if (typeof v === 'object') {
    if (v.richText) return v.richText.map((r) => r.text).join('').trim();
    if ('text' in v) return (typeof v.text === 'object' ? v.text.richText.map((r) => r.text).join('') : String(v.text)).trim();
    return '';
  }
  return String(v).trim();
}

/** Headers can be a weekday, or one date (day first, as in 21/12/2026) which overrides that weekday. */
function parseHeader(v) {
  if (v instanceof Date) return { date: v.toISOString().slice(0, 10) };
  const t = v.toLowerCase().trim();
  const iso = t.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  const dmy = t.match(/(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/);
  if (iso || dmy) {
    const date = iso ? `${iso[1]}-${pad(iso[2])}-${pad(iso[3])}` : `${dmy[3]}-${pad(dmy[2])}-${pad(dmy[1])}`;
    return isDate(date) ? { date } : { badDate: true };
  }
  const day = DAYS.find((_, i) => new RegExp(`^${DAYS[i]}(${DAY_NAMES[i].slice(3)}|s|r|rs|nes)?s?\\b`, 'i').test(t));
  if (day) return { day };
  if (/leader|\blead\b/.test(t)) return { field: 'leader' };
  if (/sub.?team|^team|^group/.test(t)) return { field: 'subteam' };
  if (/e-?mail/.test(t)) return { field: 'email' };
  if (/first.?name|given/.test(t)) return { field: 'first' };
  if (/last.?name|surname|family/.test(t)) return { field: 'last' };
  if (/name|^student/.test(t)) return { field: 'name' };
  return {};
}

export async function readRoster(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { throw new Error('That file could not be opened. Save it as an Excel workbook (.xlsx) and try again.'); }

  let ws, headerRow, cols;
  for (const sheet of wb.worksheets) {
    for (let r = 1; r <= Math.min(10, sheet.rowCount) && !ws; r++) {
      const found = [];
      sheet.getRow(r).eachCell((cell, c) => found.push({ c, letter: sheet.getColumn(c).letter, ...parseHeader(cellText(cell)) }));
      const has = (f) => found.some((x) => x.field === f);
      if ((has('name') || has('first')) && has('subteam')) { ws = sheet; headerRow = r; cols = found; }
    }
    if (ws) break;
  }
  if (!ws) throw new Error('No header row found. The sheet needs at least a Name column and a Subteam column. The template shows the layout.');
  const times = cols.filter((c) => c.day || c.date);
  if (!times.length) throw new Error('No day columns found. Add a column for each day, such as Monday, Tuesday or 21/12/2026.');

  const people = new Map(), issues = [];
  for (const c of cols) if (c.badDate) issues.push(`${c.letter}${headerRow}: this date heading could not be read, so the column was skipped.`);

  for (let r = headerRow + 1; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const get = (f) => { const c = cols.find((x) => x.field === f); const v = c ? cellText(row.getCell(c.c)) : ''; return v instanceof Date ? '' : v; };
    const at = (f) => `${cols.find((x) => x.field === f).letter}${r}`;
    const name = (get('name') || `${get('first')} ${get('last')}`).replace(/\s+/g, ' ').trim();
    if (!name) {
      if (get('subteam') || get('email')) issues.push(`Row ${r}: no name, so the row was skipped.`);
      continue;
    }
    const { ids, unknown } = parseSubteams(get('subteam'));
    for (const u of unknown) issues.push(`${at('subteam')}: “${u}” does not match one of the five subteams (${name}).`);
    if (!ids.length) { issues.push(`Row ${r}: ${name} has no subteam, so the row was skipped.`); continue; }

    const email = get('email').toLowerCase();
    const key = email || 'name:' + name.toLowerCase();
    if (people.has(key)) { issues.push(`Row ${r}: ${name} is listed more than once. Only the first row was used.`); continue; }

    const availability = { weekly: {}, dates: {} };
    for (const c of times) {
      const raw = cellText(row.getCell(c.c));
      const { ranges, bad, guesses } = parseAvailability(raw instanceof Date ? 'unreadable time' : raw);
      const ref = `${c.letter}${r}`;
      for (const b of bad) issues.push(`${ref}: “${b}” could not be read as a time, so ${name} is counted as unavailable then.`);
      for (const g of guesses) issues.push(`${ref}: “${g}” was read as morning (${name}). Add am or pm to be sure.`);
      if (c.day) availability.weekly[c.day] = ranges;
      else availability.dates[c.date] = ranges;
    }

    let leads = [];
    const lead = get('leader');
    if (/^(y|yes|true|x|1|✓|leader|lead)$/i.test(lead)) leads = [ids[0]];
    else if (lead && !/^(n|no|false|0|-|member|student)$/i.test(lead)) {
      leads = parseSubteams(lead).ids.filter((id) => ids.includes(id));
      if (!leads.length) issues.push(`${at('leader')}: “${lead}” was not understood, so ${name} was not made a leader.`);
    }
    for (const id of [...leads]) {
      const other = [...people.values()].find((p) => p.leads.includes(id));
      if (other) {
        leads = leads.filter((x) => x !== id);
        issues.push(`Row ${r}: ${other.name} already leads ${SUBTEAMS.find((s) => s.id === id).name}, so ${name} was added as a student.`);
      }
    }
    people.set(key, { key, name, email, subteams: ids, leads, availability });
  }
  if (!people.size) throw new Error('No people found under the header row.' + (issues[0] ? ` ${issues[0]}` : ''));
  for (const s of SUBTEAMS) {
    const list = [...people.values()].filter((p) => p.subteams.includes(s.id));
    if (list.length && !list.some((p) => p.leads.includes(s.id))) issues.push(`${s.name} has no leader marked. Choose one on its tab before scheduling.`);
  }
  return { people: [...people.values()], issues };
}

export async function templateWorkbook() {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Availability', { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
  ws.columns = [['Name', 24], ['Email', 30], ['Subteam', 40], ['Leader', 10], ...DAY_NAMES.map((d) => [d, 18])].map(([header, width]) => ({ header, width }));
  ws.getRow(1).font = { bold: true };
  ws.addRow(['Example Leader', 'leader@example.com', 'Software and AI', 'Yes', '3:30pm-6pm', '', '3:30pm-6pm', '', 'after 3:30pm', '9am-3pm', '']);
  ws.addRow(['Example Student', 'student@example.com', 'Software and AI; Strategy', '', '3:30pm-5pm, 6pm-8pm', 'all day', '', '', '3:30pm-6pm', '', '']);
  const help = wb.addWorksheet('How to fill this in');
  help.getColumn(1).width = 110;
  [
    'Replace the two example rows with one row per person.',
    'Subteam: ' + SUBTEAMS.map((s) => s.name).join(', ') + '. Separate more than one with a semicolon.',
    'Leader: Yes for the subteam leader. For someone on two subteams, write the name of the one they lead.',
    'Days: when the person is free, such as 3:30pm-6pm. Separate several times with commas. "All day" and "after 4pm" also work.',
    'Leave a day blank if the person is not free.',
    'For a one-off change, add a column headed with the date (day first, such as 21/12/2026). For that date it replaces the weekday column, so fill it in for everyone.',
  ].forEach((t) => help.addRow([t]));
  return wb.xlsx.writeBuffer();
}
