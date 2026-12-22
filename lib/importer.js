import ExcelJS from 'exceljs';
import { addDays, formatAvailability, isDate, parseAvailability } from './time.js';
import { SUBTEAMS, MAX_LEADERS, parseSubteams } from './subteams.js';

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

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH = `(${MONTHS.join('|')})[a-z]*`;

/** Read a date heading, day first. With no year, use the one that puts the date closest to today. */
export function parseDateHeading(t, today = new Date()) {
  let m, y, mo, d;
  if ((m = t.match(/(\d{4})-(\d{1,2})-(\d{1,2})/))) [, y, mo, d] = m;
  else if ((m = t.match(/(?<!\d)(\d{1,2})[/.-](\d{1,2})(?:[/.-](\d{4}|\d{2}))?(?!\d)/))) [, d, mo, y] = m;
  else if ((m = t.match(new RegExp(`(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)?[\\s-]*(?:of\\s+)?\\b${MONTH}\\b\\.?[\\s,-]*(\\d{4}|\\d{2})?(?!\\d)`)))) [, d, mo, y] = m;
  else if ((m = t.match(new RegExp(`\\b${MONTH}\\b\\.?\\s*(\\d{1,2})(?:st|nd|rd|th)?(?!\\d)(?:[\\s,]+(\\d{4}))?`)))) [, mo, d, y] = m;
  else return null;
  if (MONTHS.includes(mo)) mo = MONTHS.indexOf(mo) + 1;
  const on = (year) => `${year}-${pad(mo)}-${pad(d)}`;
  if (y) { const date = on(y.length === 2 ? '20' + y : y); return isDate(date) ? { date } : { badDate: true }; }
  const year = today.getFullYear();
  const near = [year - 1, year, year + 1].map(on).filter(isDate).sort((a, b) => Math.abs(new Date(a) - today) - Math.abs(new Date(b) - today));
  return near.length ? { date: near[0] } : { badDate: true };
}

function parseHeader(v) {
  if (v instanceof Date) return { date: v.toISOString().slice(0, 10) };
  const t = v.toLowerCase().trim();
  // A date cell with its date formatting removed is a five-digit day count from 30 December 1899.
  if (/^[45]\d{4}$/.test(t)) return { date: addDays('1899-12-30', +t) };
  const date = parseDateHeading(t);
  if (date) return date;
  if (/^(mon|tue|wed|thu|fri|sat|sun)(s|r|rs|nes|ur|urs)?(day)?s?$/.test(t)) return { weekday: true };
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
  const times = cols.filter((c, i) => c.date && cols.findIndex((x) => x.date === c.date) === i);
  if (!times.length) {
    throw new Error(cols.some((c) => c.weekday) ? 'This sheet uses days of the week. Change each heading to a date, such as 21/12/2026, or download a new template.'
      : 'No date columns found. Add a column for each date, such as 21/12/2026.');
  }

  const people = new Map(), issues = [];
  for (const c of cols) {
    const at = `${c.letter}${headerRow}`;
    if (c.badDate) issues.push(`${at}: this date could not be read, so the column was skipped. Put the day first, such as 21/12/2026.`);
    if (c.weekday) issues.push(`${at}: this heading is a day of the week, so the column was skipped. Use a date, such as 21/12/2026.`);
    if (c.date && !times.includes(c)) issues.push(`${at}: ${c.date.split('-').reverse().join('/')} appears more than once. Only the first column was used.`);
  }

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

    const availability = { dates: {} };
    for (const c of times) {
      const raw = cellText(row.getCell(c.c));
      const { ranges, bad, guesses } = parseAvailability(raw instanceof Date ? 'unreadable time' : raw);
      const ref = `${c.letter}${r}`;
      for (const b of bad) issues.push(`${ref}: “${b}” could not be read as a time, so ${name} is counted as unavailable then.`);
      for (const g of guesses) issues.push(`${ref}: “${g}” was read as morning (${name}). Add am or pm to be sure.`);
      availability.dates[c.date] = ranges;
    }

    let leads = [];
    const lead = get('leader');
    if (/^(y|yes|true|x|1|✓|leader|lead)$/i.test(lead)) leads = [ids[0]];
    else if (lead && !/^(n|no|false|0|-|member|student)$/i.test(lead)) {
      leads = parseSubteams(lead).ids.filter((id) => ids.includes(id));
      if (!leads.length) issues.push(`${at('leader')}: “${lead}” was not understood, so ${name} was not made a leader.`);
    }
    for (const id of [...leads]) {
      const others = [...people.values()].filter((p) => p.leads.includes(id));
      if (others.length >= MAX_LEADERS) {
        leads = leads.filter((x) => x !== id);
        issues.push(`Row ${r}: ${others.map((p) => p.name).join(' and ')} already lead ${SUBTEAMS.find((s) => s.id === id).name}, so ${name} was added as a student.`);
      }
    }
    people.set(key, { key, name, email, subteams: ids, leads, availability });
  }
  if (!people.size) throw new Error('No people found under the header row.' + (issues[0] ? ` ${issues[0]}` : ''));
  return { people: [...people.values()], issues, dates: times.map((c) => c.date).sort() };
}

/** A sheet for the given dates, already listing everyone on the roster and any hours they have given. */
export async function templateWorkbook(dates, people) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Availability', { views: [{ state: 'frozen', ySplit: 1, xSplit: 1 }] });
  ws.columns = [['Name', 24], ['Email', 30], ['Subteam', 40], ['Leader', 24], ...dates.map((d) => [new Date(d + 'T00:00:00Z'), 20])].map(([header, width]) => ({ header, width }));
  const top = ws.getRow(1);
  top.font = { bold: true };
  dates.forEach((_, i) => { top.getCell(5 + i).numFmt = 'ddd d mmm yyyy'; top.getCell(5 + i).alignment = { horizontal: 'left' }; });
  const name = (id) => SUBTEAMS.find((s) => s.id === id).name;
  for (const p of people) {
    ws.addRow([p.name, p.email, p.subteams.map((s) => name(s.id)).join('; '), p.subteams.filter((s) => s.leader).map((s) => name(s.id)).join('; '),
      ...dates.map((d) => formatAvailability(p.availability.dates[d] ?? []))]);
  }
  if (!people.length) {
    const fill = (hours) => dates.map((_, i) => hours[i % hours.length]);
    ws.addRow(['Example Leader', 'leader@example.com', 'Software and AI', 'Yes', ...fill(['4pm-8pm', '', 'after noon'])]);
    ws.addRow(['Example Student', 'student@example.com', 'Software and AI; Strategy', '', ...fill(['8:30am-12pm, 4pm-8pm', 'all day', ''])]);
  }
  const help = wb.addWorksheet('How to fill this in');
  help.getColumn(1).width = 110;
  [
    people.length ? 'Everyone on the list is already here. Add a row for anyone new, and delete the row of anyone who has left.' : 'Replace the two example rows with one row per person.',
    'Subteam: ' + SUBTEAMS.map((s) => s.name).join(', ') + '. Separate more than one with a semicolon.',
    'Leader (optional): Yes for a subteam leader, up to two per subteam. For someone on two subteams, write the name of the one they lead.',
    'Dates: when the person is free on that date, such as 3:30pm-6pm. Separate several times with commas. "All day" and "after 4pm" also work.',
    'Leave a date blank if the person is not free.',
    'Shifts are 8:30am-noon, noon-4pm and 4pm-8pm. A person must be free for the whole shift, except that being free from 1pm is enough for noon-4pm.',
    'To cover more dates, add a column headed with the date, day first, such as 21/12/2026. Days of the week are not accepted.',
  ].forEach((t) => help.addRow([t]));
  return wb.xlsx.writeBuffer();
}
