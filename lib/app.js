import express from 'express';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SUBTEAMS, MAX_LEADERS, isSubteam } from './subteams.js';
import { addDays, isDate, isMonday, mergeRanges, parseAvailability, weekDates } from './time.js';
import { buildSchedule, isShiftTime, SHIFT_TIMES, toFixedShifts } from './scheduler.js';
import { weekPdf } from './pdf.js';
import { readRoster, templateWorkbook } from './importer.js';
import { makeBackup, readBackup } from './backup.js';

const DAY_MS = 86400000;
const ROLES = ['captain', 'mentor', 'leader', 'member'];
const isFull = (u) => u.role === 'captain' || u.role === 'mentor';
const FULL = `('captain','mentor')`;
const LIVE_LINK = 'token = ? AND expires > ? AND (reusable OR uses = 0)';
const needsSubteam = (role) => role === 'leader' || role === 'member';
const sha = (s) => createHash('sha256').update(s).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const fail = (status, message) => { throw new HttpError(status, message); };

function hashPassword(pw) {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(pw, salt, 64).toString('hex')}`;
}
function checkPassword(pw, stored) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(scryptSync(pw, Buffer.from(salt, 'hex'), 64), Buffer.from(hash, 'hex'));
}
const DUMMY_HASH = hashPassword('no such account');

export async function createSetupLink(db) {
  const token = newToken();
  await db.batch([
    ["DELETE FROM links WHERE kind = 'setup'"],
    ["INSERT INTO links (token, kind, role, expires) VALUES (?, 'setup', 'captain', ?)", sha(token), Date.now() + 7 * DAY_MS],
  ]);
  return `/join/${token}`;
}

export function createApp({ db, baseUrl = '', mailer = null, trustProxy = false }) {
  const app = express();
  app.disable('x-powered-by');
  if (trustProxy) app.set('trust proxy', 1);

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; form-action 'self'; base-uri 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    });
    if (req.path.startsWith('/api/')) res.set('Cache-Control', 'no-store');
    // Reject writes that another website's page tries to make with this user's cookie.
    if (req.method !== 'GET' && req.headers.origin) {
      let host = null;
      try { host = new URL(req.headers.origin).host; } catch { /* stays null */ }
      if (host !== req.headers.host) return res.status(403).json({ error: 'Request blocked.' });
    }
    next();
  });
  app.use(express.json({ limit: '100kb' }));

  /* ---------- sign-in ---------- */
  const cookieToken = (req) => /(?:^|;\s*)sid=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
  const secure = (req) => req.secure || baseUrl.startsWith('https:');
  const startSession = async (req, res, userId) => {
    const token = newToken(), now = Date.now();
    await db.batch([
      ['DELETE FROM sessions WHERE expires < ?', now],
      ['INSERT INTO sessions (token, user_id, expires) VALUES (?, ?, ?)', sha(token), userId, now + 30 * DAY_MS],
    ]);
    res.cookie('sid', token, { httpOnly: true, sameSite: 'lax', secure: secure(req), maxAge: 30 * DAY_MS });
  };
  app.use('/api', async (req, _res, next) => {
    const t = cookieToken(req);
    // An account belongs to the person on the list with the same email, if there is one (their key is their email).
    const u = t && await db.get(`SELECT u.id, u.name, u.email, u.role, u.subteam, p.id AS personId,
      (SELECT json_group_array(m.subteam) FROM memberships m WHERE m.person_id = p.id) AS listed
      FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN people p ON p.key = u.email
      WHERE s.token = ? AND s.expires > ?`, sha(t), Date.now());
    if (u) {
      const { listed, ...user } = u;
      // Students see every subteam the list has them on. A leader account stays with the one subteam it was given.
      user.subteams = SUBTEAMS.map((s) => s.id).filter((id) => id === u.subteam || (u.role === 'member' && JSON.parse(listed).includes(id)));
      req.user = user;
    }
    next();
  });
  const signedIn = (req, _res, next) => next(req.user ? undefined : new HttpError(401, 'Sign in to continue.'));
  const full = [signedIn, (req, _res, next) => next(isFull(req.user) ? undefined : new HttpError(403, 'Only captains and mentors can do that.'))];

  const text = (v, label, max = 100) => {
    const t = typeof v === 'string' ? v.trim() : '';
    if (!t) fail(400, `Enter ${label}.`);
    if (t.length > max) fail(400, `That is too long. Use ${max} characters or fewer.`);
    return t;
  };
  const emailOf = (v) => {
    const t = text(v, 'an email address', 200).toLowerCase();
    if (!/^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(t)) fail(400, 'Enter a full email address, such as name@example.com.');
    return t;
  };
  const passwordOf = (v) => {
    if (typeof v !== 'string' || v.length < 10) fail(400, 'Use a password of at least 10 characters.');
    if (v.length > 200) fail(400, 'Use a password of 200 characters or fewer.');
    return v;
  };

  const attempts = new Map();
  /** Refuse after `max` failures in 15 minutes. Returns a function that records one more. */
  const limit = (key, max) => {
    const now = Date.now();
    if (attempts.size > 5000) attempts.clear();
    const recent = (attempts.get(key) ?? []).filter((t) => now - t < 15 * 60000);
    if (recent.length >= max) fail(429, 'Too many attempts. Wait 15 minutes and try again.');
    return () => attempts.set(key, [...(attempts.get(key) ?? []), now].slice(-max));
  };
  app.post('/api/login', async (req, res) => {
    const email = String(req.body?.email ?? '').trim().toLowerCase();
    const key = `${req.ip}|${email}`, failed = limit(key, 10);
    const user = await db.get('SELECT * FROM users WHERE email = ?', email);
    const ok = checkPassword(String(req.body?.password ?? '').slice(0, 200), user?.password ?? DUMMY_HASH);
    if (!user || !ok) {
      failed();
      fail(400, 'That email and password do not match an account.');
    }
    attempts.delete(key);
    await startSession(req, res, user.id);
    res.json({ ok: true });
  });
  app.post('/api/logout', async (req, res) => {
    const t = cookieToken(req);
    if (t) await db.all('DELETE FROM sessions WHERE token = ?', sha(t));
    res.clearCookie('sid').json({ ok: true });
  });
  app.get('/api/me', (req, res) => res.json({ user: req.user ?? null, full: !!req.user && isFull(req.user), subteams: SUBTEAMS.map(({ id, name }) => ({ id, name })) }));

  /* ---------- invite and reset links ---------- */
  const DEAD_LINK = 'This link has expired or has already been used. Ask a captain or mentor for a new one.';
  const findLink = async (token) => await db.get(`SELECT * FROM links WHERE ${LIVE_LINK}`, sha(token), Date.now()) ?? fail(404, DEAD_LINK);
  const makeLink = async (req, fields) => {
    const token = newToken();
    const { kind, role = null, email = null, reusable = 0, userId = null, days } = fields;
    await db.all('INSERT INTO links (token, kind, role, email, reusable, user_id, expires) VALUES (?, ?, ?, ?, ?, ?, ?)',
      sha(token), kind, role, email, reusable, userId, Date.now() + days * DAY_MS);
    const origin = baseUrl || `${req.protocol}://${req.headers.host}`;
    return `${origin}/${kind === 'reset' ? 'reset' : 'join'}/${token}`;
  };

  app.get('/api/links/:token', async (req, res) => {
    const l = await findLink(req.params.token);
    res.json({ kind: l.kind, role: l.role, email: l.email });
  });
  app.post('/api/links/:token', async (req, res) => {
    const b = req.body ?? {};
    const password = passwordOf(b.password);
    const link = await findLink(req.params.token);
    const live = [link.token, Date.now()];
    // Each batch checks the link again as it writes, so two people cannot both use a single-use link.
    const useLink = ['UPDATE links SET uses = uses + 1 WHERE id = ?', link.id];
    let rows;
    if (link.kind === 'reset') {
      [rows] = await db.batch([
        [`UPDATE users SET password = ? WHERE id = (SELECT user_id FROM links WHERE ${LIVE_LINK}) RETURNING id`, hashPassword(password), ...live],
        ['DELETE FROM sessions WHERE user_id = ?', link.user_id], useLink,
      ]);
    } else {
      const name = text(b.name, 'your name'), email = emailOf(b.email);
      // The role always comes from the link, never from the form. Only the subteam is the person's choice.
      if (needsSubteam(link.role) && !isSubteam(b.subteam)) fail(400, 'Choose your subteam.');
      const taken = 'There is already an account with that email. Sign in instead.';
      if (await db.get('SELECT 1 FROM users WHERE email = ?', email)) fail(400, taken);
      try {
        [rows] = await db.batch([
          [`INSERT INTO users (name, email, password, role, subteam) SELECT ?, ?, ?, role, ? FROM links WHERE ${LIVE_LINK} RETURNING id`,
            name, email, hashPassword(password), needsSubteam(link.role) ? b.subteam : null, ...live], useLink,
        ]);
      } catch (e) { if (/UNIQUE/.test(e.message)) fail(400, taken); throw e; }
    }
    if (!rows.length) fail(404, DEAD_LINK);
    await startSession(req, res, rows[0].id);
    res.json({ ok: true });
  });

  /* ---------- the shared sign-up link: one address for every student, matched by email ---------- */
  const signupUrl = async (req) => {
    await db.all("INSERT INTO settings (key, value) VALUES ('signup', ?) ON CONFLICT DO NOTHING", newToken());
    const { value } = await db.get("SELECT value FROM settings WHERE key = 'signup'");
    return `${baseUrl || `${req.protocol}://${req.headers.host}`}/signup/${value}`;
  };
  const signupLive = async (req) => await db.get("SELECT 1 FROM settings WHERE key = 'signup' AND value = ?", req.params.token)
    ?? fail(404, 'This sign-up link has been replaced. Ask a captain or mentor for the new one.');
  app.get('/api/signup/:token', async (req, res) => { await signupLive(req); res.json({ ok: true }); });
  app.post('/api/signup/:token', async (req, res) => {
    // Counted per connection, with room for a whole class signing up on the same wifi.
    const failed = limit(`signup|${req.ip}`, 40);
    await signupLive(req);
    const email = emailOf(req.body?.email), password = passwordOf(req.body?.password);
    const taken = 'There is already an account with that email. Sign in instead. If you did not create it, tell a captain or mentor.';
    if (!await db.get('SELECT 1 FROM people WHERE key = ?', email)) {
      failed();
      fail(400, 'That email is not on the team list. Use the one you gave the team, or ask a captain or mentor to add it.');
    }
    if (await db.get('SELECT 1 FROM users WHERE email = ?', email)) { failed(); fail(400, taken); }
    let row;
    try {
      // Always a student account, even for someone the list marks as a leader.
      [row] = await db.all(`INSERT INTO users (name, email, password, role) SELECT name, key, ?, 'member' FROM people WHERE key = ? RETURNING id`, hashPassword(password), email);
    } catch (e) { if (/UNIQUE/.test(e.message)) fail(400, taken); throw e; }
    if (!row) fail(400, 'That email is no longer on the team list. Ask a captain or mentor to add it.');
    await startSession(req, res, row.id);
    res.json({ ok: true });
  });
  app.post('/api/signup-link', full, async (req, res) => {
    await db.all("DELETE FROM settings WHERE key = 'signup'");
    res.json({ link: await signupUrl(req) });
  });

  const idOf = (req) => (/^\d{1,12}$/.test(req.params.id) ? +req.params.id : fail(404, 'Not found.'));
  app.get('/api/access', full, async (req, res) => res.json({
    users: (await db.all(`SELECT u.id, u.name, u.email, u.role, u.subteam, p.id IS NOT NULL AS listed
      FROM users u LEFT JOIN people p ON p.key = u.email ORDER BY u.name COLLATE NOCASE`)).map((u) => ({ ...u, listed: !!u.listed })),
    signup: await signupUrl(req),
    noEmail: await db.all("SELECT name FROM people WHERE email = '' ORDER BY name COLLATE NOCASE").then((r) => r.map((p) => p.name)),
    invites: await db.all(`SELECT id, role, email, reusable, uses, expires FROM links
      WHERE kind = 'invite' AND expires > ? AND (reusable OR uses = 0) ORDER BY id DESC`, Date.now()),
    canEmail: !!mailer,
  }));
  app.post('/api/invites', full, async (req, res) => {
    const { role } = req.body ?? {};
    if (!ROLES.includes(role)) fail(400, 'Choose a role.');
    const email = req.body.email ? emailOf(req.body.email) : null;
    // A student link with no email can be posted to a whole group; every other link works once.
    const reusable = role === 'member' && !email ? 1 : 0;
    const link = await makeLink(req, { kind: 'invite', role, email, reusable, days: 7 });
    let emailed = false;
    if (email && mailer) {
      try {
        await mailer({
          to: email, subject: 'Join the Team 4613 scheduler',
          text: `${req.user.name} has invited you to the FRC Team 4613 scheduler.\n\nCreate your account here:\n${link}\n\nThe link works once and expires in 7 days.`,
        });
        emailed = true;
      } catch (e) { console.error('Invite email failed:', e.message); }
    }
    res.json({ link, emailed, reusable: !!reusable, email });
  });
  app.delete('/api/invites/:id', full, async (req, res) => {
    await db.all(`DELETE FROM links WHERE id = ? AND kind = 'invite'`, idOf(req));
    res.json({ ok: true });
  });

  const getUser = async (req) => await db.get('SELECT * FROM users WHERE id = ?', idOf(req)) ?? fail(404, 'That account no longer exists.');
  // Checked inside the write itself, so the last full account cannot be lost to two changes at once.
  const NOT_LAST = `(role NOT IN ${FULL} OR (SELECT count(*) FROM users WHERE role IN ${FULL}) > 1)`;
  const lastFull = () => fail(400, 'This is the only account with full access. Add another captain or mentor first.');
  app.patch('/api/users/:id', full, async (req, res) => {
    const user = await getUser(req), { role, subteam } = req.body ?? {};
    if (!ROLES.includes(role)) fail(400, 'Choose a role.');
    const limited = needsSubteam(role);
    // A student who is on the list can leave this blank and get their subteams from there.
    const fromList = role === 'member' && !subteam && await db.get('SELECT 1 FROM people WHERE key = ?', user.email);
    if (limited && !fromList && !isSubteam(subteam)) fail(400, 'Choose a subteam for this role.');
    const done = await db.all(`UPDATE users SET role = ?, subteam = ? WHERE id = ? ${limited ? `AND ${NOT_LAST}` : ''} RETURNING id`, role, limited && !fromList ? subteam : null, user.id);
    if (!done.length) lastFull();
    res.json({ ok: true });
  });
  app.delete('/api/users/:id', full, async (req, res) => {
    const user = await getUser(req);
    const [done] = await db.batch([
      [`DELETE FROM users WHERE id = ? AND ${NOT_LAST} RETURNING id`, user.id],
      ['DELETE FROM sessions WHERE user_id NOT IN (SELECT id FROM users)'],
      ['DELETE FROM links WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users)'],
    ]);
    if (!done.length) lastFull();
    res.json({ ok: true });
  });
  app.post('/api/users/:id/reset', full, async (req, res) => {
    res.json({ link: await makeLink(req, { kind: 'reset', userId: (await getUser(req)).id, days: 1 }) });
  });

  /* ---------- roster ---------- */
  const rosterOf = async (subteam) => (await db.all(`SELECT p.id, p.name, p.email, p.availability, m.is_leader FROM people p
    JOIN memberships m ON m.person_id = p.id WHERE m.subteam = ? ORDER BY p.name COLLATE NOCASE`, subteam))
    .map((p) => ({ id: p.id, name: p.name, isLeader: !!p.is_leader, leaderNo: p.is_leader, availability: JSON.parse(p.availability) }));

  const fullRoster = async () => {
    const members = await db.all('SELECT * FROM memberships');
    return (await db.all('SELECT id, name, email, availability FROM people ORDER BY name COLLATE NOCASE')).map((p) => ({
      ...p, availability: JSON.parse(p.availability),
      subteams: members.filter((m) => m.person_id === p.id).map((m) => ({ id: m.subteam, leader: !!m.is_leader })),
    }));
  };
  app.get('/api/template.xlsx', full, async (req, res) => {
    const { from } = req.query, weeks = +req.query.weeks;
    if (!isDate(from) || ![1, 2, 3, 4].includes(weeks)) fail(400, 'Choose a start date and between 1 and 4 weeks.');
    const dates = Array.from({ length: weeks * 7 }, (_, i) => addDays(from, i));
    res.attachment(`availability-${from}.xlsx`).type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .send(Buffer.from(await templateWorkbook(dates, await fullRoster())));
  });
  app.get('/api/roster', full, async (_req, res) => {
    const people = await fullRoster();
    res.json({
      // Left over from when availability was by weekday. It is no longer used.
      weekdayOnly: people.filter((p) => p.availability.weekly && !Object.keys(p.availability.dates).length).length,
      people: people.map((p) => ({ ...p, availability: { dates: p.availability.dates } })),
    });
  });
  app.post('/api/roster', full, express.raw({ type: () => true, limit: '5mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) fail(400, 'Choose an Excel file to upload.');
    let parsed;
    try { parsed = await readRoster(req.body); } catch (e) { fail(400, e.message); }
    // Dates in the file replace what was there. Other dates are kept, so each week can be imported on its own.
    const keys = JSON.stringify(parsed.people.map((p) => p.key));
    const results = await db.batch([
      ...parsed.people.map((p) => [`INSERT INTO people (key, name, email, availability) VALUES (?, ?, ?, ?)
        ON CONFLICT (key) DO UPDATE SET name = excluded.name, email = excluded.email,
          availability = json_remove(json_patch(people.availability, excluded.availability), '$.weekly')`,
      p.key, p.name, p.email, JSON.stringify(p.availability)]),
      ['DELETE FROM memberships'],
      ...parsed.people.flatMap((p) => p.subteams.map((t) => ['INSERT INTO memberships (person_id, subteam, is_leader) SELECT id, ?, ? FROM people WHERE key = ?', t, p.leads.includes(t) ? 1 : 0, p.key])),
      ['DELETE FROM people WHERE key NOT IN (SELECT value FROM json_each(?)) RETURNING id', keys],
    ]);
    const removed = results.at(-1).length;
    res.json({ count: parsed.people.length, removed, issues: parsed.issues, dates: parsed.dates });
  });

  /* ---------- a student's own availability ---------- */
  const myDates = () => { const today = new Date().toISOString().slice(0, 10); return { from: addDays(today, -1), to: addDays(today, 366) }; };
  app.get('/api/my/availability', signedIn, async (req, res) => {
    const p = req.user.personId && await db.get('SELECT name, availability FROM people WHERE id = ?', req.user.personId);
    res.json({ listed: !!p, name: p?.name, dates: p ? JSON.parse(p.availability).dates : {}, shiftTimes: SHIFT_TIMES, ...myDates() });
  });
  app.put('/api/my/availability', signedIn, async (req, res) => {
    // Whose hours these are comes from the account, never from the request.
    if (!req.user.personId) fail(403, 'Your email is not on the team list. Ask a captain or mentor to add it.');
    const { date, ranges } = req.body ?? {}, { from, to } = myDates();
    if (!isDate(date) || date < from || date > to) fail(400, 'You can only change today and later dates.');
    if (!Array.isArray(ranges) || ranges.length > 20 || !ranges.every((r) => Array.isArray(r) && r.length === 2 && r.every((t) => Number.isInteger(t) && t >= 0 && t <= 1440) && r[0] < r[1])) fail(400, 'Those times could not be read.');
    // Patched inside the database, so it cannot undo a change someone else makes to another date at the same moment.
    await db.all("UPDATE people SET availability = json_remove(json_patch(availability, ?), '$.weekly') WHERE id = ?",
      JSON.stringify({ dates: { [date]: mergeRanges(ranges) } }), req.user.personId);
    res.json({ ok: true });
  });

  const getPerson = async (req) => await db.get('SELECT id, name, availability FROM people WHERE id = ?', idOf(req)) ?? fail(404, 'That person is no longer on the list.');
  app.put('/api/people/:id', full, async (req, res) => {
    const { id, availability: saved } = await getPerson(req), b = req.body ?? {};
    const name = text(b.name, 'a name').replace(/\s+/g, ' '), email = b.email ? emailOf(b.email) : '';
    if (!Array.isArray(b.subteams) || !b.subteams.length || !b.subteams.every(isSubteam)) fail(400, 'Choose at least one subteam.');
    const notes = [];
    const hours = (value, label) => {
      const { ranges, bad, guesses } = parseAvailability(String(value ?? '').slice(0, 300));
      if (bad.length) fail(400, `${label}: “${bad[0]}” could not be read as a time. Write it like 3:30pm-6pm.`);
      for (const g of guesses) notes.push(`${label}: “${g}” was read as morning`);
      return ranges;
    };
    // Only the dates sent are changed. A blank box for a date with nothing saved stays unfilled.
    const dates = { ...JSON.parse(saved).dates };
    if (!b.dates || typeof b.dates !== 'object' || Object.keys(b.dates).length > 100) fail(400, 'Those dates could not be read.');
    for (const [date, value] of Object.entries(b.dates)) {
      if (!isDate(date)) fail(400, 'Those dates could not be read.');
      const ranges = hours(value, date.split('-').reverse().join('/'));
      if (ranges.length || dates[date] || String(value ?? '').trim()) dates[date] = ranges;
    }
    const key = email || 'name:' + name.toLowerCase();
    const duplicate = 'Someone else on the list already has that email, or that name with no email.';
    if (await db.get('SELECT 1 FROM people WHERE key = ? AND id <> ?', key, id)) fail(400, duplicate);
    await db.batch([
      ['UPDATE people SET key = ?, name = ?, email = ?, availability = ? WHERE id = ?', key, name, email, JSON.stringify({ dates }), id],
      ['DELETE FROM memberships WHERE person_id = ? AND subteam NOT IN (SELECT value FROM json_each(?))', id, JSON.stringify(b.subteams)],
      ...b.subteams.map((t) => ['INSERT INTO memberships (person_id, subteam) SELECT id, ? FROM people WHERE id = ? ON CONFLICT DO NOTHING', t, id]),
    ]);
    res.json({ notes });
  });
  app.delete('/api/people/:id', full, async (req, res) => {
    const { id } = await getPerson(req);
    await db.batch([['DELETE FROM memberships WHERE person_id = ?', id], ['DELETE FROM people WHERE id = ?', id]]);
    res.json({ ok: true });
  });

  /* ---------- weekly schedule ---------- */
  const weekParams = (req) => {
    const { subteam, week } = req.params;
    if (!isSubteam(subteam) || !isMonday(week)) fail(404, 'That schedule does not exist.');
    if (!isFull(req.user) && !req.user.subteams.includes(subteam)) fail(403, 'You only have access to your own subteam.');
    return { subteam, week };
  };
  const canEdit = (u) => isFull(u) || u.role === 'leader';
  const editor = (req, _res, next) => next(canEdit(req.user) ? undefined : new HttpError(403, 'Only the subteam leader, captains and mentors can change this.'));

  // After a draft is deleted, whatever is published is what the subteam is doing.
  const CURRENT = 'coalesce(draft, published)';
  /** Schedules saved when the leader was compulsory kept them apart from the attending list. */
  const readPlan = (json) => {
    const plan = JSON.parse(json ?? 'null');
    if (plan) plan.sessions = plan.sessions.map(({ leader, ...s }) => (leader ? { ...s, attending: [{ ...leader, leader: true }, ...s.attending] } : s));
    return plan;
  };
  const getWeek = async (subteam, week) => {
    const row = await db.get('SELECT * FROM weeks WHERE subteam = ? AND week = ?', subteam, week);
    if (row) return { ...toFixedShifts(JSON.parse(row.criteria)), draft: readPlan(row.draft), published: readPlan(row.published) };
    // A new week starts from the last one that was set up, moved to the new dates.
    const prev = await db.get('SELECT week, criteria FROM weeks WHERE subteam = ? AND week < ? ORDER BY week DESC LIMIT 1', subteam, week);
    if (!prev) return { criteria: { days: 2, shifts: [{ start: SHIFT_TIMES[2].start, end: SHIFT_TIMES[2].end, dates: [] }] }, draft: null, published: null };
    const from = weekDates(prev.week), { criteria: c, adjusted } = toFixedShifts(JSON.parse(prev.criteria));
    return {
      adjusted,
      criteria: { days: c.days, shifts: c.shifts.map((s) => {
        const move = (list) => list.map((d) => addDays(week, from.indexOf(d)));
        return { ...s, dates: move(s.dates), ...(s.required && { required: move(s.required) }) };
      }) },
      draft: null, published: null, copiedFrom: prev.week,
    };
  };

  /** Run the scheduler against the current roster and the other subteams' bookings. */
  const compute = async (subteam, week, criteria) => {
    const others = (await db.all(`SELECT ${CURRENT} AS plan FROM weeks WHERE week = ? AND subteam <> ? AND ${CURRENT} IS NOT NULL`, week, subteam))
      .flatMap((r) => readPlan(r.plan).sessions);
    const people = (await rosterOf(subteam)).map((p) => ({
      ...p,
      busy: others.filter((s) => s.attending.some((a) => a.id === p.id)),
    }));
    const result = buildSchedule(people, criteria);
    const fingerprint = sha(JSON.stringify([criteria.days, result.options, people.map((p) => p.id)]));
    return { people, result, fingerprint };
  };

  const view = async (user, subteam, week) => {
    const w = await getWeek(subteam, week);
    const base = { subteam, week, dates: weekDates(week), canEdit: canEdit(user), published: w.published };
    if (!base.canEdit) {
      // Students see who is coming, not who is missing.
      const sessions = w.published?.sessions.map(({ absent, ...s }) => s);
      return { ...base, published: sessions ? { sessions } : null };
    }
    const { people, result, fingerprint } = await compute(subteam, week, w.criteria);
    return {
      ...base, criteria: w.criteria, shiftTimes: SHIFT_TIMES, adjusted: !!w.adjusted, copiedFrom: w.copiedFrom ?? null,
      people: people.map(({ id, name, isLeader, leaderNo }) => ({ id, name, isLeader, leaderNo })),
      options: result.options.map((o) => ({ ...o, noData: !people.some((p) => p.availability.dates[o.date]) })), draft: w.draft,
      stale: !!w.draft && w.draft.fingerprint !== fingerprint,
      unpublished: !!w.draft && JSON.stringify(w.draft.sessions) !== JSON.stringify(w.published?.sessions),
    };
  };

  /** Backups can hold weeks saved before the shift times were fixed, so those allow any time. */
  const readCriteria = (b, week, anyTime = false) => {
    const dates = weekDates(week);
    if (!Number.isInteger(b?.days) || b.days < 1 || b.days > 7) fail(400, 'Number of days must be between 1 and 7.');
    if (!Array.isArray(b.shifts) || !b.shifts.length || b.shifts.length > 6) fail(400, 'Add at least one shift time.');
    if (!anyTime && !b.shifts.every((s) => s && isShiftTime(s))) fail(400, 'Choose one of the set shift times. If you do not see them, refresh the page.');
    if (!anyTime && new Set(b.shifts.map((s) => s.start)).size < b.shifts.length) fail(400, 'Each shift time can only be added once.');
    const criteria = {
      days: b.days,
      shifts: b.shifts.map((s) => {
        if (![s?.start, s?.end].every((t) => Number.isInteger(t) && t >= 0 && t <= 1440) || s.start >= s.end) fail(400, 'Each shift must end after it starts.');
        if (!Array.isArray(s.dates)) fail(400, 'Choose dates within this week.');
        const used = dates.filter((d) => s.dates.includes(d)), required = used.filter((d) => Array.isArray(s.required) && s.required.includes(d));
        return { start: s.start, end: s.end, dates: used, ...(required.length && { required }) };
      }),
    };
    if (new Set(criteria.shifts.flatMap((s) => s.required ?? [])).size > b.days) fail(400, 'There are more days with required shifts than the number of days. Raise the number of days first.');
    return criteria;
  };

  const path = '/api/schedule/:subteam/:week';
  app.get(path, signedIn, async (req, res) => { const p = weekParams(req); res.json(await view(req.user, p.subteam, p.week)); });
  app.put(path, signedIn, editor, async (req, res) => {
    const { subteam, week } = weekParams(req);
    await db.all('INSERT INTO weeks (subteam, week, criteria) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET criteria = excluded.criteria',
      subteam, week, JSON.stringify(readCriteria(req.body, week)));
    res.json(await view(req.user, subteam, week));
  });
  app.post(`${path}/build`, signedIn, editor, async (req, res) => {
    const { subteam, week } = weekParams(req);
    const { criteria } = await getWeek(subteam, week);
    const { people, result, fingerprint } = await compute(subteam, week, criteria);
    const person = (id) => { const p = people.find((x) => x.id === id); return { id, name: p.name, ...(p.isLeader && { leader: true }) }; };
    if (!people.length) fail(400, 'This subteam has no people yet. Import the availability spreadsheet first.');
    if (!result.options.length) fail(400, 'Select at least one possible day and time first.');
    if (!result.sessions.length) fail(400, 'Nobody can make any of the selected times. Select more times.');
    const draft = {
      fingerprint, shortBy: result.shortBy, missed: result.missed.map(person),
      sessions: result.sessions.map((s) => ({
        date: s.date, start: s.start, end: s.end, attending: s.attending.map(person),
        absent: people.filter((p) => !s.attending.includes(p.id)).map((p) => person(p.id)),
      })),
    };
    await db.all('INSERT INTO weeks (subteam, week, criteria, draft) VALUES (?, ?, ?, ?) ON CONFLICT DO UPDATE SET criteria = excluded.criteria, draft = excluded.draft',
      subteam, week, JSON.stringify(criteria), JSON.stringify(draft));
    res.json(await view(req.user, subteam, week));
  });
  app.delete(`${path}/draft`, signedIn, editor, async (req, res) => {
    const { subteam, week } = weekParams(req);
    await db.all('UPDATE weeks SET draft = NULL WHERE subteam = ? AND week = ?', subteam, week);
    res.json(await view(req.user, subteam, week));
  });
  app.post(`${path}/publish`, signedIn, editor, async (req, res) => {
    const { subteam, week } = weekParams(req);
    const { draft } = await getWeek(subteam, week);
    if (!draft) fail(400, 'Build a schedule before publishing.');
    const published = { sessions: draft.sessions };
    await db.all('UPDATE weeks SET published = ? WHERE subteam = ? AND week = ?', JSON.stringify(published), subteam, week);
    res.json(await view(req.user, subteam, week));
  });
  app.put('/api/leaders/:subteam', full, async (req, res) => {
    const { subteam } = req.params, ids = req.body?.personIds;
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length || ids.length > MAX_LEADERS) fail(400, `Choose up to ${MAX_LEADERS} different leaders.`);
    const members = (await rosterOf(subteam)).map((p) => p.id);
    if (!ids.every((id) => members.includes(id))) fail(400, 'That person is not on this subteam.');
    // 1 is the first leader and 2 the second, so the two stay in the order they were chosen.
    await db.all('UPDATE memberships SET is_leader = CASE person_id WHEN ? THEN 1 WHEN ? THEN 2 ELSE 0 END WHERE subteam = ?', ids[0] ?? null, ids[1] ?? null, subteam);
    res.json({ ok: true });
  });
  const weekSessions = async (week) => {
    if (!isMonday(week)) fail(404, 'That week does not exist.');
    return (await db.all(`SELECT subteam, ${CURRENT} AS plan, published FROM weeks WHERE week = ? AND ${CURRENT} IS NOT NULL`, week))
      .flatMap((r) => {
        const d = readPlan(r.plan), live = JSON.stringify(d.sessions) === JSON.stringify(readPlan(r.published)?.sessions);
        return d.sessions.map((s) => ({ ...s, subteam: r.subteam, published: live }));
      }).sort((a, b) => a.date.localeCompare(b.date) || a.start - b.start);
  };
  app.get('/api/week/:week', full, async (req, res) => {
    const { week } = req.params;
    res.json({ sessions: await weekSessions(week), dates: weekDates(week) });
  });
  app.get('/api/week/:week/pdf', full, async (req, res) => {
    const { week } = req.params;
    const pdf = await weekPdf(week, await weekSessions(week));
    res.attachment(`team-4613-schedule-${week}.pdf`).type('application/pdf').send(pdf);
  });

  /* ---------- backup ---------- */
  app.get('/api/backup', full, async (_req, res) => {
    res.attachment(`team-4613-backup-${new Date().toISOString().slice(0, 10)}.json`).json(await makeBackup(db));
  });
  app.post('/api/restore', full, express.raw({ type: () => true, limit: '20mb' }), async (req, res) => {
    let data;
    try { data = readBackup(req.body, (c, week) => readCriteria(c, week, true)); } catch { fail(400, 'That is not a backup from this scheduler, or it is damaged. Nothing was changed.'); }
    await db.batch([
      ['DELETE FROM memberships'], ['DELETE FROM people'], ['DELETE FROM weeks'],
      ...data.people.map((p) => ['INSERT INTO people (id, key, name, email, availability) VALUES (?, ?, ?, ?, ?)', p.id, p.key, p.name, p.email, p.availability]),
      ...data.memberships.map((m) => ['INSERT INTO memberships (person_id, subteam, is_leader) VALUES (?, ?, ?)', m.person_id, m.subteam, m.is_leader]),
      ...data.weeks.map((w) => ['INSERT INTO weeks (subteam, week, criteria, draft, published) VALUES (?, ?, ?, ?, ?)', w.subteam, w.week, w.criteria, w.draft, w.published]),
    ]);
    res.json({ people: data.people.length, weeks: data.weeks.length });
  });

  /* ---------- empty everything ---------- */
  app.post('/api/empty', signedIn, async (req, res) => {
    if (req.user.role !== 'mentor') fail(403, 'Only mentors can do that.');
    // Asking for the password again means a screen left signed in is not enough.
    const key = `empty|${req.user.id}`, failed = limit(key, 5);
    const { password } = await db.get('SELECT password FROM users WHERE id = ?', req.user.id);
    if (!checkPassword(String(req.body?.password ?? '').slice(0, 200), password)) { failed(); fail(400, 'That is not your password. Nothing was deleted.'); }
    attempts.delete(key);
    // Captains and mentors stay, so someone can still get in. Everything goes together or not at all.
    await db.batch([
      ['DELETE FROM memberships'], ['DELETE FROM people'], ['DELETE FROM weeks'], ['DELETE FROM links'], ['DELETE FROM settings'],
      [`DELETE FROM users WHERE role NOT IN ${FULL}`],
      ['DELETE FROM sessions WHERE user_id NOT IN (SELECT id FROM users)'],
    ]);
    res.json({ ok: true });
  });

  app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));
  const pub = fileURLToPath(new URL('../public', import.meta.url));
  app.use(express.static(pub));
  app.use((req, res, next) => (req.method === 'GET' ? res.sendFile('index.html', { root: pub }) : next()));
  app.use((err, _req, res, _next) => {
    const status = err.status ?? 500;
    if (status >= 500) console.error(err);
    const message = err instanceof HttpError ? err.message
      : status === 413 ? 'That file is too big. Spreadsheets can be up to 5 MB.' : status >= 500 ? 'Something went wrong on the server. Try again.' : 'That request could not be read.';
    res.status(status).json({ error: message });
  });
  return app;
}
