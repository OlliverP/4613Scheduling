import { DAYS, dayIndex, covers } from './time.js';

export const MAX_SHIFTS = 6;

/** A date column in the spreadsheet replaces that weekday's usual hours. */
export function isAvailable(person, date, start, end) {
  const av = person.availability;
  const ranges = av.dates?.[date] ?? av.weekly?.[DAYS[dayIndex(date)]] ?? [];
  if (!covers(ranges, start, end)) return false;
  return !(person.busy ?? []).some((b) => b.date === date && b.start < end && b.end > start);
}

/**
 * people: [{ id, name, isLeader, availability, busy }]
 * criteria: { days, shifts: [{ start, end, dates: [] }] }
 *
 * The leader is a hard rule: an option the leader cannot attend in full is never used.
 * Among the rest, pick at most one shift per date, `days` dates in total, ranked by
 *   1. most sessions (up to `days`)  2. most different students reached
 *   3. most total attendances        4. earliest in the week
 */
export function buildSchedule(people, criteria) {
  const leader = people.find((p) => p.isLeader) ?? null;
  const students = people.filter((p) => p !== leader);
  const options = [];
  criteria.shifts.forEach((shift, shiftIndex) => {
    for (const date of shift.dates) {
      options.push({
        date, start: shift.start, end: shift.end, shiftIndex,
        leaderFree: !!leader && isAvailable(leader, date, shift.start, shift.end),
        attending: students.filter((p) => isAvailable(p, date, shift.start, shift.end)).map((p) => p.id),
      });
    }
  });
  options.sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start || a.end - b.end);

  const usable = options.filter((o) => o.leaderFree);
  const byDate = [...Map.groupBy(usable, (o) => o.date).values()];
  const target = Math.min(criteria.days, byDate.length);

  const seen = new Map(students.map((p) => [p.id, 0]));
  let best = null, reached = 0, total = 0;
  const picked = [];
  const walk = (i) => {
    if (picked.length === target) {
      // Strictly better only, and earlier dates are tried first, so ties go to the earliest.
      if (!best || reached > best.reached || (reached === best.reached && total > best.total)) {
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
  const missed = students.filter((p) => !sessions.some((s) => s.attending.includes(p.id))).map((p) => p.id);
  return { options, sessions, missed, leaderId: leader?.id ?? null, shortBy: criteria.days - sessions.length };
}
