import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join as joinPath } from 'node:path';
import ExcelJS from 'exceljs';
import { openDb } from '../lib/db.js';
import { createApp, createSetupLink } from '../lib/app.js';

const MON = '2026-12-21', TUE = '2026-12-22', PW = 'correct horse battery';
const PATH = `/api/schedule/software/${MON}`;

async function start(t, opts = {}) {
  const dir = mkdtempSync(joinPath(tmpdir(), 'sched-'));
  const db = await openDb({ url: `file:${dir}/test.db` });
  const server = createApp({ db, ...opts }).listen(0);
  await new Promise((r) => server.once('listening', r));
  t.after(() => { server.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://localhost:${server.address().port}`;
  const client = () => {
    let cookie = '';
    return async (method, url, body, headers = {}) => {
      const raw = Buffer.isBuffer(body);
      const r = await fetch(base + url, { method, headers: { cookie, 'content-type': raw ? 'application/octet-stream' : 'application/json', ...headers }, body: raw ? body : body && JSON.stringify(body) });
      const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      return { status: r.status, body: (r.headers.get('content-type') ?? '').includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) };
    };
  };
  const join = async (link, fields) => { const c = client(); const r = await c('POST', '/api/links/' + link.split('/').at(-1), { password: PW, ...fields }); return { c, r }; };
  const { c: cap } = await join(await createSetupLink(db), { name: 'Cap', email: 'cap@x.org' });
  const invite = async (role, fields) => join((await cap('POST', '/api/invites', { role })).body.link, { name: role, email: role + '@x.org', ...fields });
  return { db, base, client, join, cap, invite };
}
async function sheet(rows) {
  const wb = new ExcelJS.Workbook(); wb.addWorksheet('S').addRows(rows);
  return Buffer.from(await wb.xlsx.writeBuffer());
}
const HEAD = ['Name', 'Email', 'Subteam', 'Leader', '21/12/2026', 'Tue 22 Dec 2026', new Date('2026-12-23T00:00:00Z')];

test('template round-trips with no problems', async (t) => {
  const { cap } = await start(t);
  const r = await cap('POST', '/api/roster', (await cap('GET', `/api/template.xlsx?from=${MON}&weeks=2`)).body);
  assert.equal(r.body.count, 2); assert.equal(r.body.dates.length, 14); assert.equal(r.body.dates[0], MON);
  assert.deepEqual(r.body.issues, []);
});
test('roles: what each level can and cannot do', async (t) => {
  const { cap, invite, client } = await start(t);
  const { c: mentor } = await invite('mentor');
  const { c: leader } = await invite('leader', { subteam: 'software' });
  const { c: member } = await invite('member', { subteam: 'software' });
  for (const c of [cap, mentor]) for (const u of ['/api/access', '/api/roster', PATH, `/api/week/${MON}`]) assert.equal((await c('GET', u)).status, 200, u);
  for (const c of [leader, member]) {
    for (const u of ['/api/access', '/api/roster', '/api/template.xlsx', `/api/week/${MON}`, PATH.replace('software', 'strategy')]) assert.equal((await c('GET', u)).status, 403, u);
    assert.equal((await c('POST', '/api/invites', { role: 'captain' })).status, 403);
    assert.equal((await c('PATCH', '/api/users/1', { role: 'member', subteam: 'software' })).status, 403);
    assert.equal((await c('PUT', '/api/leaders/software', { personIds: [] })).status, 403);
    assert.equal((await c('POST', PATH.replace('software', 'strategy') + '/build')).status, 403);
    assert.equal((await c('PUT', '/api/people/1', {})).status, 403); assert.equal((await c('DELETE', '/api/people/1')).status, 403);
  }
  const ok = { days: 1, shifts: [{ start: 960, end: 1200, dates: [MON] }] };
  assert.equal((await leader('PUT', PATH, ok)).status, 200);
  for (const [m, u] of [['PUT', PATH], ['POST', PATH + '/build'], ['POST', PATH + '/publish']]) assert.equal((await member(m, u, ok)).status, 403);
  for (const u of ['/api/access', PATH]) assert.equal((await client()('GET', u)).status, 401);
});
test('invites: role is fixed by the link, leader must pick a subteam, single use', async (t) => {
  const { cap, join } = await start(t);
  const { link } = (await cap('POST', '/api/invites', { role: 'leader' })).body;
  assert.equal((await join(link, { name: 'L', email: 'l@x.org' })).r.status, 400);
  const { c, r } = await join(link, { name: 'L', email: 'l@x.org', subteam: 'electrical', role: 'captain' });
  assert.equal(r.status, 200);
  const { user } = (await c('GET', '/api/me')).body;
  assert.deepEqual([user.role, user.subteam], ['leader', 'electrical']);
  assert.equal((await join(link, { name: 'M', email: 'm@x.org', subteam: 'software' })).r.status, 404);
  const group = (await cap('POST', '/api/invites', { role: 'member' })).body.link;
  for (const e of ['a@x.org', 'b@x.org']) assert.equal((await join(group, { name: e, email: e, subteam: 'software' })).r.status, 200);
  const { invites } = (await cap('GET', '/api/access')).body;
  await cap('DELETE', `/api/invites/${invites[0].id}`);
  assert.equal((await join(group, { name: 'c', email: 'c@x.org', subteam: 'software' })).r.status, 404);
});
test('invite email goes to the address with the link', async (t) => {
  const sent = [];
  const { cap } = await start(t, { mailer: async (m) => sent.push(m), baseUrl: 'https://sched.example' });
  const r = await cap('POST', '/api/invites', { role: 'mentor', email: 'New@x.org' });
  assert.equal(r.body.emailed, true); assert.equal(sent[0].to, 'new@x.org');
  assert.ok(r.body.link.startsWith('https://sched.example/join/') && sent[0].text.includes(r.body.link));
});
test('accounts: last full account kept, reset signs out, cross-site writes blocked, login limited', async (t) => {
  const { cap, client, invite, join } = await start(t);
  assert.equal((await cap('DELETE', '/api/users/1')).status, 400);
  assert.equal((await cap('PATCH', '/api/users/1', { role: 'member', subteam: 'software' })).status, 400);
  const { c: mentor } = await invite('mentor');
  const { link } = (await cap('POST', '/api/users/2/reset')).body;
  assert.equal((await join(link, { password: 'another long password' })).r.status, 200);
  assert.equal((await mentor('GET', '/api/access')).status, 401);
  assert.equal((await client()('POST', '/api/login', { email: 'mentor@x.org', password: 'another long password' })).status, 200);
  assert.equal((await cap('POST', '/api/invites', { role: 'captain' }, { origin: 'https://evil.example' })).status, 403);
  let last; for (let i = 0; i < 11; i++) last = await client()('POST', '/api/login', { email: 'cap@x.org', password: 'nope' });
  assert.equal(last.status, 429);
});
test('full flow: import, criteria, build, publish, student view, next week', async (t) => {
  const { cap, invite } = await start(t);
  const { c: member } = await invite('member', { subteam: 'software' });
  const rows = [HEAD, ['Lee', 'lee@x.org', 'Software and AI', 'Yes', '', '3pm-8pm', '3pm-8pm'], ['Ana', '', 'Software and AI', '', '3pm-8pm', '3pm-8pm', ''], ['Bo', '', 'Software and AI; Strategy', 'Strategy', '3pm-8pm', 'sometimes', '3pm-8pm']];
  const imp = (await cap('POST', '/api/roster', await sheet(rows))).body;
  assert.equal(imp.count, 3); assert.equal(imp.issues.length, 1); assert.match(imp.issues[0], /^F4: “sometimes”/);
  const c = { days: 2, shifts: [{ start: 960, end: 1200, dates: [MON, TUE, '2026-12-23'] }] };
  await cap('PUT', PATH, c);
  let v = (await cap('POST', PATH + '/build')).body;
  // Monday: Ana, Bo. Tuesday: Lee, Ana. Wednesday: Lee, Bo. All tie, so the earliest pair that reaches everyone wins.
  assert.deepEqual(v.draft.sessions.map((s) => [s.date, s.attending.map((a) => a.name)]), [[MON, ['Ana', 'Bo']], [TUE, ['Ana', 'Lee']]]);
  assert.equal(v.draft.sessions[1].attending[1].leader, true);
  assert.equal((await member('GET', PATH)).body.published, null);
  await cap('POST', PATH + '/publish');
  const seen = (await member('GET', PATH)).body;
  assert.equal(seen.published.sessions.length, 2); assert.ok(!JSON.stringify(seen).includes('absent') && !seen.people);
  // Booking Bo with Strategy on Monday removes Bo from Software's count and flags Software as out of date.
  const strat = PATH.replace('software', 'strategy');
  await cap('PUT', strat, { days: 1, shifts: [{ start: 960, end: 1200, dates: [MON] }] });
  assert.equal((await cap('POST', strat + '/build')).status, 400); // already booked with Software then
  await cap('PUT', strat, { days: 1, shifts: [{ start: 960, end: 1200, dates: ['2026-12-23'] }] });
  assert.equal((await cap('POST', strat + '/build')).status, 200);
  v = (await cap('GET', PATH)).body; assert.equal(v.stale, true);
  v = (await cap('POST', PATH + '/build')).body; assert.equal(v.stale, false); assert.equal(v.unpublished, false);
  const next = (await cap('GET', PATH.replace(MON, '2026-12-28'))).body;
  assert.deepEqual(next.criteria.shifts[0].dates, ['2026-12-28', '2026-12-29', '2026-12-30']); assert.equal(next.draft, null);
  // No one free at all is an error, not an empty shift.
  await cap('PUT', PATH, { days: 1, shifts: [{ start: 510, end: 720, dates: [MON] }] });
  assert.equal((await cap('POST', PATH + '/build')).status, 400);
});
test('rejects bad files and bad criteria without touching the roster', async (t) => {
  const { cap } = await start(t);
  await cap('POST', '/api/roster', await sheet([HEAD, ['Lee', '', 'Strategy', 'Yes', 'all day']]));
  for (const b of [Buffer.from('junk'), await sheet([['a', 'b']]), await sheet([HEAD])]) assert.equal((await cap('POST', '/api/roster', b)).status, 400);
  assert.equal((await cap('GET', '/api/roster')).body.people.length, 1);
  for (const b of [{ days: 0, shifts: [] }, { days: 8, shifts: [{ start: 1, end: 2, dates: [] }] }, { days: 1, shifts: [{ start: 5, end: 5, dates: [] }] }, { days: 1, shifts: [] }, { days: 1, shifts: [{ start: 930, end: 1080, dates: [MON] }] }, { days: 1, shifts: [{ start: 960, end: 1200, dates: [] }, { start: 960, end: 1200, dates: [] }] }]) assert.equal((await cap('PUT', PATH, b)).status, 400);
  assert.equal((await cap('GET', PATH.replace(MON, TUE))).status, 404);
});
test('date headings, split names and typed dates', async (t) => {
  const { cap } = await start(t);
  await cap('POST', '/api/roster', await sheet([['First name', 'Surname', 'Sub-team', 'Team leader', '21/12/2026', new Date('2026-12-28T00:00:00Z')], ['Lee', 'Ng', 'strategy', 'y', '4pm-6pm', 'no']]));
  const [p] = (await cap('GET', '/api/roster')).body.people;
  assert.equal(p.name, 'Lee Ng');
  assert.deepEqual(p.availability, { dates: { [MON]: [[960, 1080]], '2026-12-28': [] } });
});
test('two people racing for one single-use link: only one gets in', async (t) => {
  const { cap, join } = await start(t);
  const { link } = (await cap('POST', '/api/invites', { role: 'mentor' })).body;
  const rs = await Promise.all(['a', 'b', 'c'].map((n) => join(link, { name: n, email: n + '@x.org' })));
  assert.deepEqual(rs.map((r) => r.r.status).sort(), [200, 404, 404]);
  assert.equal((await cap('GET', '/api/access')).body.users.length, 2);
});
test('backup restores a lost roster and schedule, and junk changes nothing', async (t) => {
  const a = await start(t), b = await start(t);
  await a.cap('POST', '/api/roster', await sheet([HEAD, ['Lee', '', 'Software and AI', 'Yes', 'all day'], ['Ana', '', 'Software and AI', '', 'all day']]));
  await a.cap('PUT', PATH, { days: 1, shifts: [{ start: 960, end: 1200, dates: [MON] }] });
  await a.cap('POST', PATH + '/build'); await a.cap('POST', PATH + '/publish');
  const { body: file } = await a.cap('GET', '/api/backup');
  assert.ok(!/password|cap@x/.test(JSON.stringify(file)));
  const bytes = (o) => Buffer.from(JSON.stringify(o));
  assert.equal((await b.cap('POST', '/api/restore', bytes(file))).status, 200);
  assert.deepEqual((await b.cap('GET', PATH)).body, (await a.cap('GET', PATH)).body);
  for (const bad of [Buffer.from('junk'), bytes({}), bytes({ ...file, weeks: [{ ...file.weeks[0], draft: '{}' }] }), bytes({ ...file, people: [] })]) assert.equal((await b.cap('POST', '/api/restore', bad)).status, 400);
  assert.equal((await b.cap('GET', '/api/roster')).body.people.length, 2);
  const { c: leader } = await b.invite('leader', { subteam: 'software' });
  assert.equal((await leader('GET', '/api/backup')).status, 403); assert.equal((await leader('POST', '/api/restore', bytes(file))).status, 403);
});
test('schedules saved under the old leader rule still open', async (t) => {
  const { db, cap, invite } = await start(t);
  const { c: member } = await invite('member', { subteam: 'software' });
  const old = JSON.stringify({ fingerprint: 'x', shortBy: 0, missed: [], sessions: [{ date: MON, start: 960, end: 1200, leader: { id: 1, name: 'Lee' }, attending: [{ id: 2, name: 'Ana' }], absent: [] }] });
  await db.all('INSERT INTO weeks VALUES (?, ?, ?, ?, ?)', 'software', MON, JSON.stringify({ days: 1, shifts: [{ start: 960, end: 1200, dates: [MON] }] }), old, old);
  for (const c of [cap, member]) assert.deepEqual((await c('GET', PATH)).body.published.sessions[0].attending, [{ id: 1, name: 'Lee', leader: true }, { id: 2, name: 'Ana' }]);
  assert.equal((await cap('GET', `/api/week/${MON}`)).body.sessions[0].attending.length, 2);
  assert.equal((await cap('POST', '/api/restore', Buffer.from(JSON.stringify({ ...(await cap('GET', '/api/backup')).body })))).status, 200);
});
test('up to two leaders per subteam, from the spreadsheet or chosen by hand', async (t) => {
  const { cap } = await start(t);
  const row = (n) => [n, '', 'Strategy', 'Yes', 'all day'];
  const r = (await cap('POST', '/api/roster', await sheet([HEAD, row('A'), row('B'), row('C')]))).body;
  assert.equal(r.issues.length, 1); assert.match(r.issues[0], /A and B already lead Strategy, so C/);
  const S = PATH.replace('software', 'strategy'), leads = async () => (await cap('GET', S)).body.people.filter((p) => p.isLeader).sort((a, b) => a.leaderNo - b.leaderNo).map((p) => p.name);
  assert.deepEqual(await leads(), ['A', 'B']);
  const ids = (await cap('GET', S)).body.people.map((p) => p.id), set = async (personIds) => (await cap('PUT', '/api/leaders/strategy', { personIds })).status;
  assert.equal(await set([ids[2], ids[0]]), 200); assert.deepEqual(await leads(), ['C', 'A']);
  assert.equal((await cap('POST', '/api/restore', Buffer.from(JSON.stringify((await cap('GET', '/api/backup')).body)))).status, 200);
  for (const bad of [ids, [ids[0], ids[0]], [999], null]) assert.equal(await set(bad), 400);
  assert.deepEqual(await leads(), ['C', 'A']);
  assert.equal(await set([]), 200); assert.deepEqual(await leads(), []);
});
test('editing and removing a person', async (t) => {
  const { cap } = await start(t);
  await cap('POST', '/api/roster', await sheet([HEAD, ['Lee', 'lee@x.org', 'Software and AI', 'Yes', '3pm-8pm'], ['Ana', '', 'Software and AI', '', '3pm-8pm']]));
  const list = async () => (await cap('GET', '/api/roster')).body.people;
  const [ana, lee] = await list();
  await cap('PUT', PATH, { days: 1, shifts: [{ start: 960, end: 1200, dates: [MON, TUE] }] }); await cap('POST', PATH + '/build');
  const body = { name: ' Lee  Ng ', email: 'lee@x.org', subteams: ['software', 'strategy'], dates: { [MON]: '', [TUE]: '3pm-6pm, 7pm-midnight', '2026-12-23': '7-9', '2026-12-24': '' } };
  const saved = await cap('PUT', `/api/people/${lee.id}`, body);
  assert.equal(saved.status, 200); assert.equal(saved.body.notes.length, 1);
  const now = (await list()).find((p) => p.id === lee.id);
  assert.equal(now.name, 'Lee Ng'); assert.deepEqual(now.subteams, [{ id: 'software', leader: true }, { id: 'strategy', leader: false }]);
  assert.deepEqual(now.availability, { dates: { [MON]: [], [TUE]: [[900, 1080], [1140, 1440]], '2026-12-23': [[420, 540]] } });
  assert.equal((await cap('GET', PATH)).body.stale, true);
  for (const bad of [{ name: '' }, { subteams: [] }, { subteams: ['x'] }, { dates: { [MON]: 'maybe' } }, { dates: { '2026-02-30': '' } }, { dates: null }, { name: 'ANA', email: '' }]) {
    assert.equal((await cap('PUT', `/api/people/${lee.id}`, { ...body, ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual((await list()).find((p) => p.id === lee.id), now);
  assert.equal((await cap('DELETE', `/api/people/${ana.id}`)).status, 200);
  assert.deepEqual((await list()).map((p) => p.name), ['Lee Ng']);
  assert.equal((await cap('DELETE', `/api/people/${ana.id}`)).status, 404);
  assert.deepEqual((await cap('GET', PATH)).body.people.map((p) => p.name), ['Lee Ng']);
});
test('importing a week keeps other dates, and the sheet comes back filled in', async (t) => {
  const { cap } = await start(t);
  const av = async () => (await cap('GET', '/api/roster')).body.people.map((p) => [p.name, p.availability.dates]);
  const week = (date, ...rows) => sheet([['Name', 'Subteam', date], ...rows]).then((f) => cap('POST', '/api/roster', f));
  await week('21/12/2026', ['Ana', 'Strategy', '3pm-6pm'], ['Bo', 'Strategy', 'all day']);
  await week('28/12/2026', ['Ana', 'Strategy', '4pm-6pm'], ['Cy', 'Strategy', '']);
  assert.deepEqual(await av(), [['Ana', { [MON]: [[900, 1080]], '2026-12-28': [[960, 1080]] }], ['Cy', { '2026-12-28': [] }]]);
  await week('21/12/2026', ['Ana', 'Strategy', ''], ['Cy', 'Strategy', 'noon-3pm']);
  const before = await av(); assert.deepEqual(before[0][1][MON], []);
  const again = await cap('POST', '/api/roster', (await cap('GET', `/api/template.xlsx?from=${MON}&weeks=2`)).body);
  assert.deepEqual(again.body.issues, []);
  const after = await av(); for (const [i, [, d]] of before.entries()) for (const k in d) assert.deepEqual(after[i][1][k], d[k]);
  for (const q of ['', '?from=x&weeks=1', `?from=${MON}&weeks=9`]) assert.equal((await cap('GET', '/api/template.xlsx' + q)).status, 400);
});
test('weekday headings are refused, and old weekday data is flagged and dropped', async (t) => {
  const { db, cap } = await start(t);
  const bad = await cap('POST', '/api/roster', await sheet([['Name', 'Subteam', 'Monday', 'Tues'], ['Ana', 'Strategy', 'all day', '']]));
  assert.equal(bad.status, 400); assert.match(bad.body.error, /days of the week/);
  await db.batch([['INSERT INTO people (key, name, email, availability) VALUES (?, ?, ?, ?)', 'name:ana', 'Ana', '', JSON.stringify({ weekly: { mon: [[0, 1440]] }, dates: {} })], ["INSERT INTO memberships VALUES (1, 'strategy', 0)"]]);
  const S = PATH.replace('software', 'strategy');
  const v = (await cap('PUT', S, { days: 1, shifts: [{ start: 960, end: 1200, dates: [MON] }] })).body;
  assert.deepEqual([v.options[0].attending, v.options[0].noData], [[], true]);
  assert.equal((await cap('GET', '/api/roster')).body.weekdayOnly, 1);
  assert.equal((await cap('POST', '/api/restore', Buffer.from(JSON.stringify((await cap('GET', '/api/backup')).body)))).status, 200);
  const mixed = await cap('POST', '/api/roster', await sheet([['Name', 'Subteam', 'Monday', '21/12/2026', '21 Dec 2026'], ['Ana', 'Strategy', 'all day', '4pm-6pm', 'no']]));
  assert.equal(mixed.body.issues.length, 2);
  assert.equal((await cap('GET', '/api/roster')).body.weekdayOnly, 0);
  assert.equal((await db.get('SELECT availability a FROM people')).a, JSON.stringify({ dates: { [MON]: [[960, 1080]] } }));
});
test('weeks saved with custom times move to the closest set shift', async (t) => {
  const { db, cap } = await start(t);
  await cap('POST', '/api/roster', await sheet([HEAD, ['Lee', '', 'Software and AI', 'Yes', 'all day', 'all day']]));
  const old = { days: 1, shifts: [{ start: 930, end: 1080, dates: [TUE] }, { start: 1020, end: 1140, dates: [MON, TUE] }, { start: 360, end: 420, dates: [MON] }] };
  await db.all('INSERT INTO weeks (subteam, week, criteria) VALUES (?, ?, ?)', 'software', MON, JSON.stringify(old));
  const fixed = [{ start: 960, end: 1200, dates: [MON, TUE] }, { start: 510, end: 720, dates: [MON] }];
  let v = (await cap('GET', PATH)).body; assert.equal(v.adjusted, true); assert.deepEqual(v.criteria.shifts, fixed);
  assert.equal((await cap('GET', PATH.replace(MON, '2026-12-28'))).body.adjusted, true);
  assert.equal((await cap('POST', '/api/restore', Buffer.from(JSON.stringify((await cap('GET', '/api/backup')).body)))).status, 200);
  v = (await cap('POST', PATH + '/build')).body;
  assert.deepEqual([v.adjusted, v.stale, v.criteria.shifts], [false, false, fixed]);
});
test('whole-team PDF', async (t) => {
  const { cap, invite, client } = await start(t);
  const url = `/api/week/${MON}/pdf`;
  const pages = (b) => b.toString('latin1').match(/\/Type \/Page\b/g).length;
  const empty = await cap('GET', url);
  assert.equal(empty.status, 200); assert.equal(empty.body.subarray(0, 5).toString(), '%PDF-'); assert.equal(pages(empty.body), 1);
  await cap('POST', '/api/roster', await sheet([HEAD, ...Array.from({ length: 200 }, (_, i) => ['Person ' + i + (i % 9 ? '' : ' Łukasz Nguyễn'), '', 'Strategy', '', 'all day'])]));
  const S = PATH.replace('software', 'strategy');
  await cap('PUT', S, { days: 1, shifts: [{ start: 960, end: 1200, dates: [MON] }] }); await cap('POST', S + '/build');
  assert.ok(pages((await cap('GET', url)).body) > 1);
  assert.equal((await cap('GET', url.replace(MON, TUE))).status, 404);
  const { c: leader } = await invite('leader', { subteam: 'software' });
  assert.equal((await leader('GET', url)).status, 403); assert.equal((await client()('GET', url)).status, 401);
});
test('people must be free for the whole shift, but 1pm is early enough for noon-4pm', async (t) => {
  const { cap } = await start(t);
  const row = (n, hours) => [n, '', 'Software and AI', '', hours];
  const imp = await cap('POST', '/api/roster', await sheet([HEAD, row('Both', '8:30-12, 1-8'), row('Early', '3:30pm-6pm'), row('Half', '1:30pm-8pm'), row('Morning', '8:30am-12pm'), row('Noon', '12-4')]));
  assert.deepEqual(imp.body.issues, []);
  const free = async (start, end) => { const v = (await cap('PUT', PATH, { days: 1, shifts: [{ start, end, dates: [MON] }] })).body; return v.options[0].attending.map((id) => v.people.find((p) => p.id === id).name); };
  assert.deepEqual(await free(510, 720), ['Both', 'Morning']);
  assert.deepEqual(await free(720, 960), ['Both', 'Noon']);
  assert.deepEqual(await free(960, 1200), ['Both', 'Half']);
});
test('deleting a draft keeps what is published', async (t) => {
  const { cap, invite } = await start(t);
  const { c: member } = await invite('member', { subteam: 'software' }), { c: leader } = await invite('leader', { subteam: 'software' }), { c: other } = await invite('leader', { subteam: 'strategy', email: 'o@x.org' });
  await cap('POST', '/api/roster', await sheet([HEAD, ['Lee', '', 'Software and AI; Strategy', '', 'all day', 'all day']]));
  const crit = (d) => cap('PUT', PATH, { days: 1, shifts: [{ start: 960, end: 1200, dates: [d] }] }), week = async () => (await cap('GET', `/api/week/${MON}`)).body.sessions;
  await crit(MON); await leader('POST', PATH + '/build');
  for (const c of [member, other]) assert.equal((await c('DELETE', PATH + '/draft')).status, 403);
  let v = (await leader('DELETE', PATH + '/draft')).body;
  assert.deepEqual([v.draft, v.published, v.unpublished, v.criteria.shifts[0].dates], [null, null, false, [MON]]); assert.deepEqual(await week(), []);
  assert.equal((await leader('POST', PATH + '/publish')).status, 400);
  await leader('POST', PATH + '/build'); await leader('POST', PATH + '/publish');
  await crit(TUE); await leader('POST', PATH + '/build');
  assert.equal((await week())[0].date, TUE);
  v = (await leader('DELETE', PATH + '/draft')).body; assert.equal(v.draft, null);
  assert.deepEqual((await week()).map((s) => [s.date, s.published]), [[MON, true]]);
  assert.equal((await member('GET', PATH)).body.published.sessions[0].date, MON);
  // The published shift still counts as a booking for the other subteam.
  const strat = PATH.replace('software', 'strategy');
  assert.deepEqual((await cap('PUT', strat, { days: 1, shifts: [{ start: 960, end: 1200, dates: [MON] }] })).body.options[0].attending, []);
  assert.equal((await cap('POST', '/api/restore', Buffer.from(JSON.stringify((await cap('GET', '/api/backup')).body)))).status, 200);
});
test('one sign-up link: students match by email and change only their own availability', async (t) => {
  const { cap, client, invite } = await start(t);
  await cap('POST', '/api/roster', await sheet([HEAD, ['Lee', 'Lee@x.org', 'Software and AI; Strategy', 'Yes', '3pm-8pm'], ['Ana', 'ana@x.org', 'Mechanical Design', '', 'all day'], ['Bo', '', 'Strategy', '', '']]));
  const access = (await cap('GET', '/api/access')).body, path = (link) => '/api' + new URL(link).pathname;
  assert.equal((await cap('GET', '/api/access')).body.signup, access.signup); assert.deepEqual(access.noEmail, ['Bo']);
  const url = path(access.signup), sign = async (body, u = url) => { const c = client(); return { c, r: await c('POST', u, { password: PW, ...body }) }; };
  for (const email of ['stranger@x.org', 'name:bo', '', 'Bo']) assert.equal((await sign({ email })).r.status, 400, email);
  assert.equal((await sign({ email: 'lee@x.org', password: 'short' })).r.status, 400);
  assert.equal((await sign({ email: 'lee@x.org' }, '/api/signup/wrong')).r.status, 404);
  const { c: lee, r } = await sign({ email: ' LEE@x.org ', role: 'captain', name: 'Hacker', subteam: 'design' });
  assert.equal(r.status, 200);
  const { user, full } = (await lee('GET', '/api/me')).body;
  assert.deepEqual([user.name, user.role, user.subteams, full], ['Lee', 'member', ['software', 'strategy'], false]);
  assert.equal((await sign({ email: 'lee@x.org' })).r.status, 400);
  assert.equal((await lee('GET', PATH)).status, 200); assert.equal((await lee('GET', PATH.replace('software', 'design'))).status, 403);
  assert.equal((await lee('PUT', PATH, {})).status, 403); assert.equal((await lee('POST', '/api/signup-link')).status, 403);
  // Dates are relative to today, because past ones are locked.
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10), put = async (c, date, ranges, extra) => (await c('PUT', '/api/my/availability', { date, ranges, ...extra })).status;
  const ana = async () => (await cap('GET', '/api/roster')).body.people.find((p) => p.name === 'Ana'), before = await ana();
  assert.equal(await put(lee, day(3), [[780, 1200], [510, 720]], { id: before.id, personId: before.id }), 200);
  assert.equal(await put(lee, day(4), []), 200);
  const { dates } = (await lee('GET', '/api/my/availability')).body;
  assert.deepEqual([dates[day(3)], dates[day(4)], dates[MON]], [[[510, 720], [780, 1200]], [], [[900, 1200]]]);
  assert.deepEqual(await ana(), before);
  for (const [d, x] of [[day(-5), []], [day(400), []], ['x', []], [day(1), null], [day(1), [[5, 5]]], [day(1), [[0, 1441]]], [day(1), [['a', 2]]]]) assert.equal(await put(lee, d, x), 400);
  assert.equal(await put(client(), day(1), []), 401);
  const { c: outsider } = await invite('member', { subteam: 'software' });
  assert.equal(await put(outsider, day(1), []), 403); assert.equal((await outsider('GET', '/api/my/availability')).body.listed, false);
  // Students from the list may have no subteam of their own set; others must.
  const id = (e) => access2.users.find((u) => u.email === e).id, access2 = (await cap('GET', '/api/access')).body;
  assert.equal((await cap('PATCH', `/api/users/${id('lee@x.org')}`, { role: 'member', subteam: '' })).status, 200);
  assert.equal((await cap('PATCH', `/api/users/${id('lee@x.org')}`, { role: 'leader', subteam: '' })).status, 400);
  assert.equal((await cap('PATCH', `/api/users/${id('member@x.org')}`, { role: 'member', subteam: '' })).status, 400);
  // As a leader, being listed on Strategy too does not give edit rights there.
  await cap('PATCH', `/api/users/${id('lee@x.org')}`, { role: 'leader', subteam: 'software' });
  assert.equal((await lee('GET', PATH.replace('software', 'strategy'))).status, 403);
  // Replacing the link stops the old one, and leaving the list ends access to schedules.
  await cap('PATCH', `/api/users/${id('lee@x.org')}`, { role: 'member', subteam: '' });
  const next = (await cap('POST', '/api/signup-link')).body.link;
  assert.equal((await sign({ email: 'ana@x.org' })).r.status, 404); assert.equal((await sign({ email: 'ana@x.org' }, path(next))).r.status, 200);
  await cap('DELETE', `/api/people/${user.personId}`);
  assert.equal((await lee('GET', PATH)).status, 403); assert.equal(await put(lee, day(1), []), 403);
});
test('guessing emails on the sign-up link is limited', async (t) => {
  const { cap, client } = await start(t);
  const url = '/api' + new URL((await cap('GET', '/api/access')).body.signup).pathname;
  let last; for (let i = 0; i < 41; i++) last = await client()('POST', url, { email: `g${i}@x.org`, password: PW });
  assert.equal(last.status, 429);
});
test('emptying everything needs a mentor and their password, and keeps only captains and mentors', async (t) => {
  const { db, cap, client, invite } = await start(t);
  const { c: mentor } = await invite('mentor'), { c: leader } = await invite('leader', { subteam: 'software' }), { c: member } = await invite('member', { subteam: 'software' });
  await cap('POST', '/api/roster', await sheet([HEAD, ['Lee', 'lee@x.org', 'Software and AI', '', 'all day']]));
  await cap('PUT', PATH, { days: 1, shifts: [{ start: 960, end: 1200, dates: [MON] }] }); await cap('POST', PATH + '/build'); await cap('POST', PATH + '/publish');
  const old = '/api' + new URL((await cap('GET', '/api/access')).body.signup).pathname;
  const count = async (table) => (await db.get(`SELECT count(*) n FROM ${table}`)).n;
  for (const c of [cap, leader, member]) assert.equal((await c('POST', '/api/empty', { password: PW })).status, 403);
  assert.equal((await client()('POST', '/api/empty', { password: PW })).status, 401);
  for (const body of [{}, { password: 'wrong' }, { password: null }]) assert.equal((await mentor('POST', '/api/empty', body)).status, 400);
  assert.deepEqual([await count('people'), await count('weeks'), await count('users')], [1, 1, 4]);
  assert.equal((await mentor('POST', '/api/empty', { password: PW })).status, 200);
  for (const table of ['people', 'memberships', 'weeks', 'links', 'settings']) assert.equal(await count(table), 0, table);
  assert.deepEqual((await cap('GET', '/api/access')).body.users.map((u) => u.role).sort(), ['captain', 'mentor']);
  for (const c of [leader, member]) assert.equal((await c('GET', PATH)).status, 401);
  assert.equal((await client()('GET', old)).status, 404);
  let last; for (let i = 0; i < 6; i++) last = await mentor('POST', '/api/empty', { password: 'wrong' });
  assert.equal(last.status, 429);
});
test('required shifts: saved, carried to next week, in the PDF and backup, and limited by the number of days', async (t) => {
  const { cap } = await start(t);
  await cap('POST', '/api/roster', await sheet([HEAD, ['Lee', '', 'Software and AI', '', '', 'all day', 'all day']]));
  const c = (days, required) => ({ days, shifts: [{ start: 960, end: 1200, dates: [MON, TUE, '2026-12-23'], required }] });
  assert.equal((await cap('PUT', PATH, c(1, [MON, TUE]))).status, 400);
  // Only possible dates can be required, and nothing is stored when none are.
  assert.equal((await cap('PUT', PATH, c(1, ['2026-12-26', 'x']))).body.criteria.shifts[0].required, undefined);
  await cap('PUT', PATH, c(1, [])); await cap('POST', PATH + '/build');
  assert.equal((await cap('GET', PATH)).body.draft.sessions[0].date, TUE);
  assert.equal((await cap('PUT', PATH, c(1, [MON]))).body.stale, true);
  let v = (await cap('POST', PATH + '/build')).body;
  assert.deepEqual([v.stale, v.draft.shortBy, v.draft.sessions.map((s) => [s.date, s.attending.length])], [false, 0, [[MON, 0]]]);
  assert.equal((await cap('POST', PATH + '/publish')).status, 200);
  assert.equal((await cap('GET', `/api/week/${MON}/pdf`)).status, 200);
  assert.deepEqual((await cap('GET', PATH.replace(MON, '2026-12-28'))).body.criteria.shifts[0].required, ['2026-12-28']);
  assert.equal((await cap('POST', '/api/restore', Buffer.from(JSON.stringify((await cap('GET', '/api/backup')).body)))).status, 200);
  v = (await cap('GET', PATH)).body; assert.deepEqual([v.criteria.shifts[0].required, v.stale], [[MON], false]);
});
