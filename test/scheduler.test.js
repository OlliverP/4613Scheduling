import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSchedule } from '../lib/scheduler.js';
import { parseAvailability, formatAvailability } from '../lib/time.js';
import { parseDateHeading } from '../lib/importer.js';
import { parseSubteams } from '../lib/subteams.js';

const MON = '2026-12-21', TUE = '2026-12-22', WED = '2026-12-23';
const free = (...days) => ({ dates: Object.fromEntries(days.map((d) => [{ mon: MON, tue: TUE, wed: WED }[d], [[900, 1080]]])) });
const p = (id, availability, isLeader = false) => ({ id, name: 'P' + id, isLeader, availability });
const crit = (days, ...dates) => ({ days, shifts: [{ start: 930, end: 1080, dates }] });

test('goes where the most people can come, even without the leader', () => {
  const people = [p(1, free('mon'), true), ...[2, 3, 4, 5].map((i) => p(i, free('tue')))];
  const r = buildSchedule(people, crit(1, MON, TUE));
  assert.deepEqual(r.sessions.map((s) => s.date), [TUE]);
  assert.deepEqual(r.missed, [1]);
});
test('the leader counts as one person, and no leader is needed', () => {
  const people = [p(1, free('tue'), true), p(2, free('mon')), p(3, free('tue'))];
  assert.deepEqual(buildSchedule(people, crit(1, MON, TUE)).sessions[0].attending, [1, 3]);
  assert.equal(buildSchedule(people.slice(1), crit(1, MON, TUE)).sessions[0].date, MON);
});
test('never uses a time nobody can make', () => {
  const r = buildSchedule([p(1, free('mon')), p(2, free('mon'))], crit(2, MON, TUE));
  assert.equal(r.sessions.length, 1); assert.equal(r.shortBy, 1);
});
test('total attendance first, then reaching different people', () => {
  const most = [p(1, free('mon', 'tue')), p(2, free('mon', 'tue')), p(3, free('wed'))];
  assert.deepEqual(buildSchedule(most, crit(2, MON, TUE, WED)).sessions.map((s) => s.date), [MON, TUE]);
  const tie = [p(1, free('mon', 'tue')), p(2, free('wed'))];
  assert.deepEqual(buildSchedule(tie, crit(2, MON, TUE, WED)).sessions.map((s) => s.date), [MON, WED]);
});
test('one shift per date, partial availability does not count', () => {
  const people = [p(1, { dates: { [MON]: [[0, 1440]] } }, true), p(2, { dates: { [MON]: [[930, 1000]] } })];
  const r = buildSchedule(people, { days: 2, shifts: [{ start: 930, end: 1080, dates: [MON] }, { start: 930, end: 1000, dates: [MON] }] });
  assert.equal(r.sessions.length, 1); assert.equal(r.sessions[0].end, 1000); assert.equal(r.options.find((o) => o.end === 1080).attending.length, 1);
});
test('only the dates given count, and bookings elsewhere block', () => {
  const leader = p(1, { dates: { [MON]: [], [TUE]: [[900, 1080]] } }, true);
  assert.deepEqual(buildSchedule([leader], crit(1, MON, TUE)).sessions.map((s) => s.date), [TUE]);
  leader.busy = [{ date: TUE, start: 1000, end: 1100 }];
  assert.equal(buildSchedule([leader], crit(1, MON, TUE)).sessions.length, 0);
});
test('matches brute force on random inputs', () => {
  let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const all = [0, 1, 2, 3, 4, 5, 6].map((i) => `2026-12-${21 + i}`);
  for (let n = 0; n < 150; n++) {
    const people = Array.from({ length: 6 }, (_, i) => p(i + 1, { dates: Object.fromEntries(all.map((k) => [k, [[[900, 1080]], [[900, 1000]], [[1000, 1080]], []][Math.floor(rnd() * 4)]])) }, i === 0));
    const days = 1 + Math.floor(rnd() * 3);
    const r = buildSchedule(people, { days, shifts: [{ start: 900, end: 1000, dates: all }, { start: 1000, end: 1080, dates: all }] });
    const usable = r.options.filter((o) => o.attending.length);
    let best = [0, 0, 0];
    for (let m = 0; m < 2 ** usable.length; m++) {
      const set = usable.filter((_, i) => m >> i & 1);
      if (set.length > days || new Set(set.map((s) => s.date)).size !== set.length) continue;
      const sc = [set.length, set.reduce((a, s) => a + s.attending.length, 0), new Set(set.flatMap((s) => s.attending)).size];
      const d = sc.map((x, i) => x - best[i]).find((x) => x); if (d > 0) best = sc;
    }
    assert.deepEqual([r.sessions.length, r.sessions.reduce((a, s) => a + s.attending.length, 0), new Set(r.sessions.flatMap((s) => s.attending)).size], best);
  }
});
test('largest input stays fast', () => {
  const all = [0, 1, 2, 3, 4, 5, 6].map((i) => `2026-12-${21 + i}`);
  const any = { dates: Object.fromEntries(all.map((d) => [d, [[0, 1440]]])) };
  const t = performance.now();
  buildSchedule(Array.from({ length: 60 }, (_, i) => p(i + 1, any, i === 0)), { days: 7, shifts: Array.from({ length: 6 }, (_, i) => ({ start: i * 60, end: i * 60 + 60, dates: all })) });
  const ms = performance.now() - t; console.log(`largest input: ${ms.toFixed(0)} ms`); assert.ok(ms < 3000);
});
test('reads the ways people write times', () => {
  const cases = { '3:30pm-6pm': [[930, 1080]], '3:30-6': [[930, 1080]], '3-5pm': [[900, 1020]], '9-12': [[540, 720]], '10-2': [[600, 840]], '9-5pm': [[540, 1020]], '11-1pm': [[660, 780]],
    '15:30 – 18:00': [[930, 1080]], '3.30pm to 6pm': [[930, 1080]], 'after 4pm': [[960, 1440]], 'until 5pm': [[0, 1020]], 'All day': [[0, 1440]], '': [], 'No': [], '08:30-12:00': [[510, 720]],
    '3pm-5pm, 4pm-6pm': [[900, 1080]], '12-2': [[720, 840]], '4pm-6': [[960, 1080]], '10am-12pm and 1pm-3pm': [[600, 720], [780, 900]], '9:00-17:00': [[540, 1020]] };
  for (const [t, want] of Object.entries(cases)) { const r = parseAvailability(t); assert.deepEqual([r.ranges, r.bad, r.guesses], [want, [], []], t); }
  assert.deepEqual(parseAvailability('maybe').bad, ['maybe']);
  assert.deepEqual(parseAvailability('6pm-3pm').bad, ['6pm-3pm']);
  assert.deepEqual(parseAvailability('7-9').guesses, ['7-9']);
});
test('matches subteam names, including the misspellings in the brief', () => {
  assert.deepEqual(parseSubteams('Software and AI; Mechanical Manafacturing and Production').ids, ['software', 'manufacturing']);
  assert.deepEqual(parseSubteams('Eletrical and Control Systems / strategy').ids, ['electrical', 'strategy']);
  assert.deepEqual(parseSubteams('Mechanical').unknown, ['Mechanical']);
});
test('the set shifts can be written the short way', () => {
  assert.deepEqual(['8:30-12', '12-4', '4-8'].map((s) => parseAvailability(s)), [[510, 720], [720, 960], [960, 1200]].map((r) => ({ ranges: [r], bad: [], guesses: [] })));
});
test('reads the ways people write dates', () => {
  const today = new Date('2026-12-19T12:00:00Z');
  for (const t of ['21/12/2026', '21.12.26', '2026-12-21', 'mon 21/12/2026', 'monday 21 december', '21 dec 2026', '21-dec-26', '21st dec', 'dec 21', 'december 21, 2026', '21/12']) assert.deepEqual(parseDateHeading(t, today), { date: MON }, t);
  assert.deepEqual(parseDateHeading('4 jan', today), { date: '2027-01-04' });
  for (const t of ['12/21/2026', '31/2/2026', '30 feb']) assert.deepEqual(parseDateHeading(t, today), { badDate: true }, t);
  for (const t of ['monday', 'name', 'dec 2026', 'subteam 1']) assert.equal(parseDateHeading(t, today), null, t);
});
test('hours survive being written out and read back', () => {
  for (const r of [[[0, 1440]], [[930, 1080], [1140, 1440]], [[0, 300]], [[540, 720]], [[725, 800]], []]) assert.deepEqual(parseAvailability(formatAvailability(r)).ranges, r);
});
test('required shifts always go in, and the other days are filled around them', () => {
  const all = [MON, TUE, WED], day = (d, ...r) => [d, r];
  const people = [1, 2, 3].map((i) => p(i, { dates: Object.fromEntries([day(MON, ...(i === 1 ? [[510, 1200]] : [])), day(TUE, [510, 1200]), day(WED, ...(i < 3 ? [[510, 1200]] : []))]) }));
  const run = (days, required, second) => buildSchedule(people, { days, shifts: [{ start: 960, end: 1200, dates: all, required }, { start: 510, end: 720, dates: all, required: second }] });
  const got = (r) => r.sessions.map((s) => [s.date, s.start, s.attending.length]);
  assert.deepEqual(got(run(1, [MON])), [[MON, 960, 1]]);
  assert.deepEqual(got(run(2, [MON])), [[MON, 960, 1], [TUE, 510, 3]]);
  const both = run(2, [WED], [WED]); // two on one date count as one day
  assert.deepEqual(got(both), [[TUE, 510, 3], [WED, 510, 2], [WED, 960, 2]]); assert.equal(both.shortBy, 0);
  const none = buildSchedule([p(1, free('tue'))], { days: 2, shifts: [{ start: 930, end: 1080, dates: [MON, TUE], required: [MON] }] });
  assert.deepEqual(got(none), [[MON, 930, 0], [TUE, 930, 1]]); assert.deepEqual(none.missed, []);
});
test('required shifts match brute force on random inputs', () => {
  let seed = 11; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const all = [0, 1, 2, 3, 4].map((i) => `2026-12-${21 + i}`);
  for (let n = 0; n < 150; n++) {
    const people = Array.from({ length: 5 }, (_, i) => p(i + 1, { dates: Object.fromEntries(all.map((k) => [k, [[[900, 1080]], [[900, 1000]], [[1000, 1080]], []][Math.floor(rnd() * 4)]])) }));
    const some = () => all.filter(() => rnd() < 0.2), a = some(), b = some(), fixed = new Set([...a, ...b]).size, days = Math.max(1, fixed, Math.ceil(rnd() * 4));
    const r = buildSchedule(people, { days, shifts: [{ start: 900, end: 1000, dates: all, required: a }, { start: 1000, end: 1080, dates: all, required: b }] });
    const score = (set) => [new Set(set.map((s) => s.date)).size, set.reduce((x, s) => x + s.attending.length, 0), new Set(set.flatMap((s) => s.attending)).size];
    const must = r.options.filter((o) => o.required), rest = r.options.filter((o) => o.attending.length && !must.some((m) => m.date === o.date));
    assert.equal(must.length, a.length + b.length); assert.ok(must.every((m) => r.sessions.includes(m)));
    let best = [-1, 0, 0];
    for (let m = 0; m < 2 ** rest.length; m++) {
      const set = rest.filter((_, i) => m >> i & 1);
      if (set.length + fixed > days || new Set(set.map((s) => s.date)).size !== set.length) continue;
      const sc = score([...must, ...set]), d = sc.map((x, i) => x - best[i]).find((x) => x); if (d > 0) best = sc;
    }
    assert.deepEqual(score(r.sessions), best);
  }
});
