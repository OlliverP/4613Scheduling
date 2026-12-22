// Times are minutes after midnight; dates are plain "YYYY-MM-DD" strings, so no time zone can shift them.
export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export function isDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(+d) && d.toISOString().slice(0, 10) === s;
}
export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const dayIndex = (date) => (new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7;
export const isMonday = (s) => isDate(s) && dayIndex(s) === 0;
export const weekDates = (monday) => DAYS.map((_, i) => addDays(monday, i));

export function mergeRanges(ranges) {
  const out = [];
  for (const [s, e] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out;
}

function parseClock(text) {
  const t = text.trim().toLowerCase().replace(/\s+/g, '');
  if (t === 'noon' || t === 'midday') return { min: 720, exact: true };
  if (t === 'midnight') return { min: 1440, exact: true };
  const m = t.match(/^(\d{1,2})(?:[:.h]?([0-5]\d))?(am|pm|a|p|a\.m\.|p\.m\.)?$/);
  if (!m) return null;
  let h = +m[1];
  const mins = +(m[2] ?? 0);
  const suffix = m[3]?.[0];
  if (suffix) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (suffix === 'p' ? 12 : 0);
    return { min: h * 60 + mins, exact: true };
  }
  if (h > 24 || (h === 24 && mins)) return null;
  // "08:30", "15:30" and "0" can only be 24-hour; "8:30" could be morning or evening.
  return { min: h * 60 + mins, exact: h > 12 || h === 0 || m[1].length === 2 && m[1][0] === '0' };
}

function parseRange(text) {
  const t = text.trim().toLowerCase();
  let m;
  if ((m = t.match(/^(?:after|from)\s+(.+)$/)) && !/-|\bto\b/.test(m[1])) return parseRange(`${m[1]} - midnight`);
  if ((m = t.match(/^(?:before|until|till|til)\s+(.+)$/))) return parseRange(`00:00 - ${m[1]}`);
  const parts = t.replace(/^from\s+/, '').split(/\s*(?:-|–|—|\bto\b|\buntil\b|\btill\b)\s*/);
  if (parts.length !== 2) return null;
  const a = parseClock(parts[0]), b = parseClock(parts[1]);
  if (!a || !b) return null;
  let [s, e] = [a.min, b.min];
  let guess = false;
  if (e === 0) e = 1440;
  if (!a.exact) {
    const asPm = s < 720 ? s + 720 : s;
    if (b.exact) {
      // "3-5pm": take the reading closest to the end time.
      if (asPm < e) s = asPm;
    } else if (s < 420) {
      s = asPm; // a bare 1 to 6 means afternoon: "3:30-6"
      if (e < 720) e += 720;
    } else if (s < 540) guess = !(s === 510 && e === 720); // bare 7 or 8: morning, but tell the user unless it is the 8:30-12 shift
  }
  if (!b.exact && e <= s && e < 720) e += 720; // "10-2", "4pm-6"
  return s < e && e <= 1440 ? { range: [s, e], guess } : null;
}

/** Parse an availability cell. Returns { ranges, bad, guesses }. */
export function parseAvailability(text) {
  const t = String(text ?? '').trim();
  if (!t || /^(no|none|n\/?a|nil|unavailable|not available|busy|x|-|–|away)$/i.test(t)) return { ranges: [], bad: [], guesses: [] };
  if (/^(yes|y|any|anytime|any time|all day|allday|available|free)$/i.test(t)) return { ranges: [[0, 1440]], bad: [], guesses: [] };
  const ranges = [], bad = [], guesses = [];
  for (const part of t.split(/[,;\n/&]|\band\b/i).map((s) => s.trim()).filter(Boolean)) {
    const r = parseRange(part);
    if (!r) { bad.push(part); continue; }
    ranges.push(r.range);
    if (r.guess) guesses.push(part);
  }
  return { ranges: mergeRanges(ranges), bad, guesses };
}

export const clock = (m) => {
  if (m === 1440) return 'midnight';
  const h = Math.floor(m / 60);
  return `${h % 12 || 12}${m % 60 ? ':' + String(m % 60).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
};
/** The reverse of parseAvailability, so a downloaded sheet can be imported again unchanged. */
export const formatAvailability = (ranges) => ranges.map(([s, e]) => (s === 0 && e === 1440 ? 'all day' : `${clock(s)}-${clock(e)}`)).join(', ');

export const covers = (ranges, s, e) => ranges.some(([a, b]) => a <= s && b >= e);
