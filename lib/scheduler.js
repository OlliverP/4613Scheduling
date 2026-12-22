import { covers } from './time.js';

/**
 * The only shifts that can be scheduled: 8:30am-noon, noon-4pm and 4pm-8pm. People must be free for all of it.
 * `from` is the exception: availability was collected as 8:30am-noon and 1pm-8pm, so being free from 1pm counts for noon-4pm.
 */
export const SHIFT_TIMES = [{ start: 510, end: 720 }, { start: 720, end: 960, from: 780 }, { start: 960, end: 1200 }];
const freeFrom = (s) => SHIFT_TIMES.find((t) => t.start === s.start && t.end === s.end)?.from ?? s.start;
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
  if (!covers(person.availability.dates[date] ?? [], freeFrom({ start, end }), end)) return false;
  return !(person.busy ?? []).some((b) => b.date === date && b.start < end && b.end > start);
}

/**
 * people: [{ id, name, availability, busy }]
 * criteria: { days, shifts: [{ start, end, dates: [], required: [] }] }  (required is optional: some of `dates`)
 *
 * Everyone counts equally, the leader included. From the possible times, pick at most one
 * shift per date, `days` dates in total, ranked by
 *   1. most sessions (up to `days`)  2. most people attending, added up over the sessions
 *   3. most different people reached  4. earliest in the week
 * A time nobody can make is never used.
 * Required shifts always go in first, even two on one date or one nobody can make. The rest fill the other dates.
 */
export function buildSchedule(people, criteria) {
  const options = [];
  criteria.shifts.forEach((shift, shiftIndex) => {
    for (const date of shift.dates) {
      const here = people.filter((p) => isAvailable(p, date, shift.start, shift.end));
      options.push({ date, start: shift.start, end: shift.end, shiftIndex, attending: here.map((p) => p.id), ...(shift.required?.includes(date) && { required: true }) });
    }
  });
  options.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start || a.end - b.end);

  const required = options.filter((o) => o.required), requiredDates = new Set(required.map((o) => o.date));
  const usable = options.filter((o) => o.attending.length && !requiredDates.has(o.date));
  const byDate = [...Map.groupBy(usable, (o) => o.date).values()];
  const target = Math.min(Math.max(criteria.days - requiredDates.size, 0), byDate.length);

  const seen = new Map(people.map((p) => [p.id, 0]));
  let best = null, reached = 0, total = 0;
  for (const o of required) for (const id of o.attending) { const n = seen.get(id); if (!n) reached++; seen.set(id, n + 1); }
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

  const chosen = new Set([...required, ...(best?.sessions ?? [])]);
  const sessions = options.filter((o) => chosen.has(o));
  const missed = people.filter((p) => !sessions.some((s) => s.attending.includes(p.id))).map((p) => p.id);
  return { options, sessions, missed, shortBy: Math.max(criteria.days - new Set(sessions.map((s) => s.date)).size, 0) };
}
