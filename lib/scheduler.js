import { covers } from './time.js';

/**
 * The only shifts that can be scheduled: 8:30am-1pm, noon-4pm and 4pm-8pm.
 * `stay` is the earliest someone can leave and still count. Without it they must stay to the end.
 */
export const SHIFT_TIMES = [{ start: 510, end: 780 }, { start: 720, end: 960 }, { start: 960, end: 1200, stay: 1080 }];
const stayFor = (s) => SHIFT_TIMES.find((t) => t.start === s.start && t.end === s.end)?.stay ?? s.end;
export const isShiftTime = (s) => SHIFT_TIMES.some((t) => t.start === s.start && t.end === s.end);

/** Weeks saved when any time could be typed in move to the fixed shift they overlap most, or else the closest. */
export function toFixedShifts(criteria) {
  if (criteria.shifts.every(isShiftTime)) return { criteria, adjusted: false };
  const shifts = [];
  for (const s of criteria.shifts) {
    // Negative when they do not touch, so the highest value is also the closest.
    const overlap = (t) => Math.min(s.end, t.end) - Math.max(s.start, t.start);
    const { start, end } = SHIFT_TIMES.reduce((a, b) => (overlap(b) > overlap(a) ? b : a));
    const same = shifts.find((t) => t.start === start);
    if (same) same.dates = [...new Set([...same.dates, ...s.dates])].sort();
    else shifts.push({ start, end, dates: s.dates });
  }
  return { criteria: { ...criteria, shifts }, adjusted: true };
}

/** Availability is given date by date. A date that was never filled in counts as not free. */
export function isAvailable(person, date, start, end) {
  if (!covers(person.availability.dates[date] ?? [], start, stayFor({ start, end }))) return false;
  return !(person.busy ?? []).some((b) => b.date === date && b.start < end && b.end > start);
}

/**
 * people: [{ id, name, availability, busy }]
 * criteria: { days, shifts: [{ start, end, dates: [] }] }
 *
 * Everyone counts equally, the leader included. From the possible times, pick at most one
 * shift per date, `days` dates in total, ranked by
 *   1. most sessions (up to `days`)  2. most people attending, added up over the sessions
 *   3. most different people reached  4. earliest in the week
 * A time nobody can make is never used.
 */
export function buildSchedule(people, criteria) {
  const options = [];
  criteria.shifts.forEach((shift, shiftIndex) => {
    for (const date of shift.dates) {
      const here = people.filter((p) => isAvailable(p, date, shift.start, shift.end));
      // When each person who cannot stay to the end has to go.
      const leaves = {};
      for (const p of here) {
        const [, until] = p.availability.dates[date].find(([a, b]) => a <= shift.start && b > shift.start);
        if (until < shift.end) leaves[p.id] = until;
      }
      options.push({ date, start: shift.start, end: shift.end, shiftIndex, attending: here.map((p) => p.id), leaves });
    }
  });
  options.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start || a.end - b.end);

  const usable = options.filter((o) => o.attending.length);
  const byDate = [...Map.groupBy(usable, (o) => o.date).values()];
  const target = Math.min(criteria.days, byDate.length);

  const seen = new Map(people.map((p) => [p.id, 0]));
  let best = null, reached = 0, total = 0;
  const picked = [];
  const walk = (i) => {
    if (picked.length === target) {
      // Strictly better only, and earlier dates are tried first, so ties go to the earliest.
      if (!best || total > best.total || (total === best.total && reached > best.reached)) {
        best = { reached, total, sessions: [...picked] };
      }
      return;
    }
    if (byDate.length - i < target - picked.length) return;
    for (const o of byDate[i]) {
      picked.push(o);
      for (const id of o.attending) { const n = seen.get(id); if (!n) reached++; seen.set(id, n + 1); }
      total += o.attending.length;
      walk(i + 1);
      picked.pop();
      for (const id of o.attending) { const n = seen.get(id) - 1; if (!n) reached--; seen.set(id, n); }
      total -= o.attending.length;
    }
    walk(i + 1);
  };
  if (target) walk(0);

  const sessions = best?.sessions ?? [];
  const missed = people.filter((p) => !sessions.some((s) => s.attending.includes(p.id))).map((p) => p.id);
  return { options, sessions, missed, shortBy: criteria.days - sessions.length };
}
