const $app = document.getElementById('app');
const ROLE = { captain: 'Captain', mentor: 'Mentor', leader: 'Subteam leader', member: 'Student' };
const ROLE_HELP = {
  captain: 'Full access to everything.', mentor: 'Full access to everything.',
  leader: 'Sets criteria, builds and publishes for one subteam, which they choose when they join.',
  member: 'Sees the published schedule for one subteam, which they choose when they join.',
};
let me, full, subteams = [];

/* ---------- helpers ---------- */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class' || k.includes('-') || k === 'for' || k === 'colspan') el.setAttribute(k, v);
    else el[k] = v;
  }
  el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  return el;
}
async function api(method, url, body) {
  const raw = body instanceof Blob;
  let res;
  try {
    res = await fetch('/api' + url, { method, body: raw ? body : body && JSON.stringify(body), headers: body ? { 'Content-Type': raw ? 'application/octet-stream' : 'application/json' } : {} });
  } catch { throw new Error('Could not reach the server. Check your connection and try again.'); }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && me) { location.href = '/'; }
  if (!res.ok) throw new Error(data.error ?? 'Something went wrong. Try again.');
  return data;
}
let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.textContent = ''), Math.max(3500, msg.length * 70));
}
const attempt = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message); } };

const toMin = (v) => { const [hh, mm] = v.split(':').map(Number); return hh * 60 + mm; };
const toInput = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const clock = (m) => { if (m === 1440) return 'midnight'; const hr = Math.floor(m / 60) % 24; return `${hr % 12 || 12}${m % 60 ? ':' + String(m % 60).padStart(2, '0') : ''}${hr < 12 ? 'am' : 'pm'}`; };
const span = (s) => `${clock(s.start)} – ${clock(s.end)}`;
const utc = (d) => new Date(d + 'T00:00:00Z');
const fmt = (d, o) => utc(d).toLocaleDateString('en-AU', { timeZone: 'UTC', ...o });
const shortDay = (d) => fmt(d, { weekday: 'short', day: 'numeric', month: 'short' });
const addDays = (d, n) => { const x = utc(d); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
function thisMonday() {
  const n = new Date(), today = new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()));
  const i = (today.getUTCDay() + 6) % 7;
  // On a weekend, open the week that is about to start.
  return addDays(today.toISOString().slice(0, 10), i > 4 ? 7 - i : -i);
}
const teamName = (id) => subteams.find((s) => s.id === id)?.name ?? '';
const names = (list) => list.map((p) => p.name).join(', ');
const options = (list, selected) => list.map(([value, label]) => h('option', { value, selected: value === selected }, label));
const teamOptions = (selected) => options([['', 'Choose a subteam'], ...subteams.map((s) => [s.id, s.name])], selected ?? '');

function linkBox(url, label) {
  const input = h('input', { value: url, readOnly: true, 'aria-label': label, onfocus: (e) => e.target.select() });
  return h('div', { class: 'linkbox' }, input, h('button', { type: 'button', onclick: async () => {
    try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { input.select(); toast('Press Ctrl+C or Cmd+C to copy'); }
  } }, 'Copy link'));
}

/* ---------- sign in, join, reset ---------- */
function authPage(title, intro, fields, button, submit) {
  const err = h('p', { class: 'error', role: 'alert' });
  const btn = h('button', { class: 'primary' }, button);
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true;
    try { await submit(Object.fromEntries(new FormData(form))); location.href = '/'; }
    catch (x) { err.textContent = x.message; btn.disabled = false; }
  } }, fields, err, btn);
  $app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'panel' }, h('div', { class: 'number' }, '4613'), h('h1', {}, title), intro && h('p', { class: 'soft' }, intro), fields && form)));
}
const field = (label, props) => h('label', {}, label, h('input', { required: true, ...props }));
const signIn = () => authPage('Team scheduler', 'Sign in to see the schedule. New here? Use the invite link a captain or mentor sent you.', [
  field('Email', { name: 'email', type: 'email', autocomplete: 'username' }),
  field('Password', { name: 'password', type: 'password', autocomplete: 'current-password' }),
], 'Sign in', (v) => api('POST', '/login', v));

async function linkPage(token) {
  let link;
  try { link = await api('GET', `/links/${token}`); } catch (e) { return authPage('This link does not work', e.message, null); }
  const pw = field('Password (at least 10 characters)', { name: 'password', type: 'password', autocomplete: 'new-password', minLength: 10 });
  if (link.kind === 'reset') return authPage('Choose a new password', null, [pw], 'Save password', (v) => api('POST', `/links/${token}`, v));
  const pick = link.role === 'leader' || link.role === 'member';
  authPage(`Join as ${ROLE[link.role].toLowerCase()}`, 'Create your account for the Team 4613 scheduler.', [
    pick && h('label', {}, link.role === 'leader' ? 'Subteam you lead' : 'Your subteam', h('select', { name: 'subteam', required: true }, teamOptions())),
    field('Full name', { name: 'name', autocomplete: 'name', maxLength: 100 }),
    field('Email', { name: 'email', type: 'email', autocomplete: 'username', value: link.email ?? '' }), pw,
  ].filter(Boolean), 'Create account', (v) => api('POST', `/links/${token}`, v));
}

/* ---------- shell ---------- */
let pointerDown = false, redraw = null;
addEventListener('pointerdown', () => (pointerDown = true), true);
for (const type of ['pointerup', 'pointercancel']) addEventListener(type, () => setTimeout(() => {
  pointerDown = false;
  const run = redraw; redraw = null; run?.();
}), true);

let week = thisMonday();
const tabs = () => [
  ...subteams.filter((s) => full || s.id === me.subteam),
  ...(full ? [null, { id: 'week', name: 'Whole team' }, { id: 'roster', name: 'Availability' }, { id: 'access', name: 'Access' }] : []),
];
let routeNo = 0;
async function route() {
  const n = ++routeNo;
  const list = tabs().filter(Boolean);
  const tab = list.find((t) => t.id === location.hash.slice(1)) ?? list[0];
  document.title = `${tab.name} | Team 4613 scheduler`;
  const main = h('main', {}, h('p', { class: 'soft' }, 'Loading…'));
  $app.replaceChildren(
    h('header', { class: 'bumper' }, h('div', { class: 'number' }, '4613'), h('div', { class: 'title' }, 'Team scheduler'),
      h('div', { class: 'who' }, me.name, h('br'), ROLE[me.role]),
      h('button', { onclick: attempt(async () => { await api('POST', '/logout'); location.href = '/'; }) }, 'Sign out')),
    h('nav', { 'aria-label': 'Sections' }, tabs().map((t) => t ? h('a', { href: '#' + t.id, 'aria-current': t === tab || t.id === tab.id ? 'page' : null }, t.name) : h('span', { class: 'gap' }))),
    main);
  document.querySelector('nav [aria-current]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
  try {
    const page = { week: weekPage, roster: rosterPage, access: accessPage }[tab.id] ?? teamPage;
    await page(main, tab, () => n === routeNo);
  } catch (e) {
    if (n === routeNo) main.replaceChildren(h('h1', {}, tab.name), h('p', { class: 'error' }, e.message), h('div', {}, h('button', { onclick: route }, 'Try again')));
  }
}
const weekPicker = () => h('div', { class: 'row' },
  h('button', { 'aria-label': 'Previous week', onclick: () => { week = addDays(week, -7); route(); } }, '←'),
  h('strong', {}, `Week of ${fmt(week, { day: 'numeric', month: 'long', year: 'numeric' })}`),
  h('button', { 'aria-label': 'Next week', onclick: () => { week = addDays(week, 7); route(); } }, '→'));

const sessionCard = (s, extra) => h('article', { class: 'session' },
  h('div', {}, extra, h('h3', {}, fmt(s.date, { weekday: 'long', day: 'numeric', month: 'long' })), h('div', { class: 'time' }, span(s))),
  h('p', {}, h('strong', {}, 'Leader: '), s.leader.name),
  h('p', {}, h('strong', {}, `Attending (${s.attending.length}): `), names(s.attending) || 'No students are free'),
  s.absent?.length ? h('p', { class: 'soft small' }, `Not free: ${names(s.absent)}`) : null);

/* ---------- subteam tab ---------- */
async function teamPage(main, tab, current) {
  const url = `/schedule/${tab.id}/${week}`;
  let data = await api('GET', url);
  let queue = Promise.resolve(), pending = 0;
  if (!current()) return;

  // Edits show at once, then save in order. The last reply redraws the counts.
  const save = () => {
    const body = structuredClone(data.criteria);
    pending++;
    draw();
    queue = queue.then(async () => {
      try { const r = await api('PUT', url, body); if (--pending === 0) { data = { ...r, criteria: data.criteria }; if (current()) draw(); } }
      catch (e) { pending--; toast(e.message); data = await api('GET', url).catch(() => data); if (current()) draw(); }
    });
  };
  const act = (name, done) => attempt(async () => {
    await queue;
    data = await api('POST', `${url}/${name}`);
    if (!current()) return;
    draw(); toast(done);
  });

  function grid() {
    const c = data.criteria;
    const students = data.people.filter((p) => !p.isLeader).length;
    const leader = data.people.find((p) => p.isLeader);
    const body = c.shifts.map((s, i) => {
      const commit = () => {
        const a = document.querySelector(`[data-key="s${i}"]`).value, b = document.querySelector(`[data-key="e${i}"]`).value;
        if (!a || !b) return;
        const start = toMin(a), end = toMin(b) || 1440;
        if (start === s.start && end === s.end) return;
        if (start >= end) return toast('The shift must end after it starts. That time has not been saved.');
        Object.assign(s, { start, end }); save();
      };
      return h('tr', {},
        h('th', { scope: 'row' }, h('div', { class: 'times' },
          h('input', { type: 'time', value: toInput(s.start), 'aria-label': `Shift ${i + 1} start`, 'data-key': `s${i}`, onblur: commit }), '–',
          h('input', { type: 'time', value: toInput(s.end), 'aria-label': `Shift ${i + 1} end`, 'data-key': `e${i}`, onblur: commit }),
          c.shifts.length > 1 && h('button', { class: 'plain', 'aria-label': `Remove shift ${span(s)}`, title: 'Remove shift', onclick: () => { c.shifts.splice(i, 1); save(); } }, '×'))),
        data.dates.map((d) => {
          const on = s.dates.includes(d);
          const o = on && !pending && data.options.find((x) => x.shiftIndex === i && x.date === d);
          const picked = on && data.draft?.sessions.some((x) => x.date === d && x.start === s.start && x.end === s.end);
          const away = o && leader && !o.leaderFree;
          const inner = !on ? 'Not used' : picked ? [h('b', {}, o ? `${o.attending.length} of ${students}` : '…'), 'Scheduled']
            : away ? 'Leader not free' : [h('b', {}, o ? `${o.attending.length} of ${students}` : '…'), 'free'];
          return h('td', {}, h('button', {
            class: `cell${on ? ' on' : ''}${picked ? ' picked' : away ? ' away' : ''}`, 'aria-pressed': String(on), 'data-key': `c${i}${d}`,
            'aria-label': `${shortDay(d)}, ${span(s)}: ${!on ? 'not used' : picked ? 'scheduled' : away ? 'acceptable, leader not free' : 'acceptable'}`,
            onclick: () => { s.dates = on ? s.dates.filter((x) => x !== d) : [...s.dates, d]; save(); },
          }, inner));
        }));
    });
    return h('section', { class: 'panel' },
      h('div', { class: 'head' }, h('h2', {}, 'Criteria for the week'),
        h('div', { class: 'row' }, h('span', {}, 'Number of days'), h('div', { class: 'stepper' },
          h('button', { 'aria-label': 'Fewer days', 'data-key': 'less', disabled: c.days <= 1, onclick: () => { c.days--; save(); } }, '−'),
          h('output', {}, c.days),
          h('button', { 'aria-label': 'More days', 'data-key': 'more', disabled: c.days >= 7, onclick: () => { c.days++; save(); } }, '+')))),
      data.copiedFrom && h('p', { class: 'soft small' }, `These criteria were carried over from the week of ${fmt(data.copiedFrom, { day: 'numeric', month: 'long' })}.`),
      h('p', { class: 'soft' }, 'Set the acceptable shift times down the side, then select the days each one can run. Numbers show how many students are free for the whole shift.'),
      h('div', { class: 'scroll' }, h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Shift times'), data.dates.map((d) => h('th', { scope: 'col' }, fmt(d, { weekday: 'short' }), h('br'), fmt(d, { day: 'numeric', month: 'short' }))))), h('tbody', {}, body))),
      h('div', { class: 'head' },
        h('button', { disabled: c.shifts.length >= 6, onclick: () => { const l = c.shifts.at(-1); c.shifts.push({ start: l.start, end: l.end, dates: [] }); save(); } }, 'Add shift time'),
        h('button', { class: 'primary', 'data-key': 'build', onclick: act('build', 'Schedule built') }, data.draft ? 'Rebuild schedule' : 'Build schedule')));
  }

  function result() {
    const { draft } = data;
    if (!draft) return h('section', { class: 'panel' }, h('h2', {}, 'Schedule'), h('p', { class: 'soft' }, 'Nothing is scheduled for this week yet. Set the criteria above, then build the schedule.'));
    const n = draft.sessions.length;
    return h('section', { class: 'row' }, h('div', { class: 'head', 'data-wide': '' },
      h('div', {}, h('h2', {}, 'Schedule'), h('p', { class: 'soft' }, data.unpublished ? (data.published ? 'You have changes that students cannot see yet.' : 'Not published yet. Students cannot see it.') : 'Published. Students can see this schedule.')),
      data.unpublished && h('button', { class: 'primary', disabled: data.stale, onclick: act('publish', 'Schedule published') }, 'Publish to students')),
    data.stale && h('p', { class: 'notice' }, 'Criteria, availability or another subteam’s shifts have changed since this was built. Rebuild the schedule to use the latest.'),
    draft.shortBy > 0 && h('p', { class: 'notice' }, `Only ${n} of ${n + draft.shortBy} days could be scheduled, because the leader is not free on enough of the selected days.`),
    h('div', { class: 'sessions' }, draft.sessions.map((s) => sessionCard(s))),
    draft.missed.length > 0 && h('p', { class: 'notice' }, `Not free for any scheduled shift: ${names(draft.missed)}.`));
  }

  function draw() {
    // Redrawing between press and release would swallow the click, so wait for the release.
    if (pointerDown) { redraw = () => current() && draw(); return; }
    const active = document.activeElement, key = active?.dataset?.key, typing = active?.type === 'time' ? active.value : null;
    const scroll = main.querySelector('.scroll')?.scrollLeft ?? 0;
    const head = h('div', { class: 'head' }, h('h1', {}, tab.name), weekPicker());
    if (!data.canEdit) {
      const s = data.published?.sessions;
      return main.replaceChildren(head, s?.length ? h('div', { class: 'sessions' }, s.map((x) => sessionCard(x))) : h('div', { class: 'panel' }, h('p', {}, 'No schedule has been published for this week yet.')));
    }
    const leader = data.people.find((p) => p.isLeader);
    const lead = h('div', { class: 'row' }, full && data.people.length
      ? h('label', {}, 'Subteam leader', h('select', { 'data-key': 'leader', onchange: attempt(async (e) => {
        await api('PUT', `/leader/${tab.id}`, { personId: e.target.value ? +e.target.value : null });
        data = await api('GET', url); if (current()) draw();
      }) }, options([['', 'Choose the leader'], ...data.people.map((p) => [String(p.id), p.name])], String(leader?.id ?? ''))))
      : h('p', {}, h('strong', {}, 'Leader: '), leader?.name ?? 'not chosen yet'),
    h('p', { class: 'soft' }, leader ? 'Shifts are only ever placed when the leader is free.' : 'A leader is needed before a schedule can be built.'));
    main.replaceChildren(...[head,
      data.people.length ? lead : h('p', { class: 'notice' }, 'This subteam has no people yet. ', full ? h('a', { href: '#roster' }, 'Import the availability spreadsheet') : 'Ask a captain or mentor to import the availability spreadsheet.'),
      grid(), result()].filter(Boolean));
    main.querySelector('.scroll').scrollLeft = scroll;
    if (key) { const el = main.querySelector(`[data-key="${key}"]`); if (el) { if (typing) el.value = typing; el.focus({ preventScroll: true }); } }
  }
  draw();
}

/* ---------- whole team ---------- */
async function weekPage(main, tab, current) {
  const { dates, sessions } = await api('GET', `/week/${week}`);
  if (!current()) return;
  main.replaceChildren(h('div', { class: 'head' }, h('h1', {}, 'Whole team'), weekPicker()),
    ...(sessions.length ? dates.filter((d) => sessions.some((s) => s.date === d)).map((d) => h('section', { class: 'panel' },
      h('h2', {}, fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })),
      h('div', { class: 'scroll' }, h('table', { class: 'list wide' },
        h('thead', {}, h('tr', {}, ['Time', 'Subteam', 'Leader', 'Attending', 'Status'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, sessions.filter((s) => s.date === d).map((s) => h('tr', {}, h('td', {}, span(s)), h('td', {}, h('a', { href: '#' + s.subteam }, teamName(s.subteam))),
          h('td', {}, s.leader.name), h('td', {}, names(s.attending) || 'No students are free'), h('td', {}, s.published ? 'Published' : 'Draft'))))))))
      : [h('div', { class: 'panel' }, h('p', {}, 'No subteam has a schedule for this week yet. Open a subteam tab to build one.'))]));
}

/* ---------- availability import ---------- */
async function rosterPage(main, tab, current, report) {
  const { people } = await api('GET', '/roster');
  if (!current()) return;
  const DAY = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
  const ranges = (r) => r.map(([s, e]) => (s === 0 && e === 1440 ? 'all day' : `${clock(s)}–${clock(e)}`)).join(', ');
  const hours = (a) => [...Object.entries(DAY).filter(([k]) => a.weekly[k]?.length).map(([k, l]) => `${l} ${ranges(a.weekly[k])}`),
    ...Object.entries(a.dates).map(([d, r]) => `${shortDay(d)} ${ranges(r) || 'not free'}`)].join('; ') || 'Never free';
  const file = h('input', { type: 'file', name: 'file', accept: '.xlsx', required: true });
  const err = h('p', { class: 'error', role: 'alert' });
  const form = h('form', { class: 'row end', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    try { const r = await api('POST', '/roster', file.files[0]); if (current()) await rosterPage(main, tab, current, r); }
    catch (x) { err.textContent = x.message; }
  } }, h('label', {}, 'Excel workbook (.xlsx)', file), h('button', { class: 'primary' }, 'Import'), h('a', { class: 'button', href: '/api/template.xlsx' }, 'Download template'));
  main.replaceChildren(h('h1', {}, 'Availability'), h('section', { class: 'panel' },
    h('h2', {}, 'Import from Excel'), h('p', { class: 'soft' }, 'Each import replaces the whole list below, so include everyone. Schedules that are already built stay as they are until you rebuild them.'), form, err),
  ...(report ? [h('div', { class: 'notice', role: 'status' }, h('strong', {}, `${report.count} ${report.count === 1 ? 'person' : 'people'} imported${report.removed ? `, ${report.removed} removed` : ''}. `),
    report.issues.length ? [`Check ${report.issues.length === 1 ? 'this' : `these ${report.issues.length} things`} in the spreadsheet:`, h('ul', {}, report.issues.map((i) => h('li', {}, i)))] : 'Everything in the file was read.')] : []),
  h('section', { class: 'panel' }, h('h2', {}, people.length ? `${people.length} ${people.length === 1 ? 'person' : 'people'}` : 'No one yet'),
    people.length ? h('div', { class: 'scroll' }, h('table', { class: 'list wide' }, h('thead', {}, h('tr', {}, ['Name', 'Subteam', 'Free'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', {}, people.map((p) => h('tr', {}, h('td', {}, p.name), h('td', {}, p.subteams.map((s) => teamName(s.id) + (s.leader ? ' (leader)' : '')).join(', ')), h('td', {}, hours(p.availability)))))))
      : h('p', { class: 'soft' }, 'Download the template, fill in one row per person, then import it here.')));
}

/* ---------- access ---------- */
async function accessPage(main, tab, current) {
  const { users, invites, canEmail } = await api('GET', '/access');
  if (!current()) return;
  const again = () => accessPage(main, tab, current);
  const out = h('div', { role: 'status' });
  const role = h('select', { name: 'role', onchange: () => (help.textContent = ROLE_HELP[role.value]) }, options(Object.entries(ROLE), 'captain'));
  const help = h('p', { class: 'soft' }, ROLE_HELP.captain);
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'off' });
  const err = h('p', { class: 'error', role: 'alert' });
  const inviteBody = h('tbody');
  const inviteBox = h('section', { class: 'panel' }, h('h2', {}, 'Open invites'), h('div', { class: 'scroll' }, h('table', { class: 'list' },
    h('thead', {}, h('tr', {}, ['Role', 'For', 'Expires', ''].map((t) => h('th', { scope: 'col' }, t)))), inviteBody)));
  const drawInvites = (list) => {
    inviteBox.hidden = !list.length;
    inviteBody.replaceChildren(...list.map((i) => h('tr', {}, h('td', {}, ROLE[i.role]),
      h('td', {}, i.email ?? (i.reusable ? `Anyone with the link (used ${i.uses} ${i.uses === 1 ? 'time' : 'times'})` : 'One person')),
      h('td', {}, new Date(i.expires).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })),
      h('td', {}, h('button', { class: 'plain', onclick: attempt(async () => { await api('DELETE', `/invites/${i.id}`); drawInvites((await api('GET', '/access')).invites); toast('Invite cancelled. The link no longer works.'); }) }, 'Cancel invite')))));
  };
  drawInvites(invites);
  const form = h('form', { class: 'row end', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = '';
    try {
      const r = await api('POST', '/invites', { role: role.value, email: email.value || undefined });
      const mail = r.email && !r.emailed && `mailto:${encodeURIComponent(r.email)}?subject=${encodeURIComponent('Join the Team 4613 scheduler')}&body=${encodeURIComponent(`Create your account for the FRC Team 4613 scheduler here:\n${r.link}\n\nThe link works once and expires in 7 days.`)}`;
      out.replaceChildren(h('div', { class: 'panel' }, h('p', {}, r.emailed ? `Invite emailed to ${r.email}. You can also copy the link.`
        : r.reusable ? 'Anyone with this link can join as a student for the next 7 days. Copy it now, because it is only shown once.'
          : 'This link works for one person and expires in 7 days. Copy it now, because it is only shown once.'),
      r.email && canEmail && !r.emailed && h('p', { class: 'error' }, 'The email could not be sent. Send the link yourself.'),
      linkBox(r.link, 'Invite link'), mail && h('div', {}, h('a', { class: 'button', href: mail }, 'Write the email'))));
      email.value = ''; drawInvites((await api('GET', '/access')).invites);
    } catch (x) { err.textContent = x.message; }
  } }, h('label', {}, 'Role', role), h('label', {}, 'Email (optional)', email), h('button', { class: 'primary' }, canEmail ? 'Create or send invite' : 'Create invite link'));

  const backupFile = h('input', { type: 'file', accept: '.json', required: true });
  const restoreErr = h('p', { class: 'error', role: 'alert' });
  const backup = h('section', { class: 'panel' }, h('h2', {}, 'Backup'),
    h('p', { class: 'soft' }, 'A backup holds the availability list and every week’s criteria and schedules. Accounts are not included. It contains students’ details, so store it somewhere private.'),
    h('div', {}, h('a', { class: 'button', href: '/api/backup' }, 'Download backup')),
    h('form', { class: 'row end', onsubmit: async (e) => {
      e.preventDefault(); restoreErr.textContent = '';
      if (!confirm('Restore this backup? It replaces all current availability and schedules, and cannot be undone.')) return;
      try { const r = await api('POST', '/restore', backupFile.files[0]); e.target.reset(); toast(`Backup restored: ${r.people} people and ${r.weeks} subteam weeks`); }
      catch (x) { restoreErr.textContent = x.message; }
    } }, h('label', {}, 'Backup file (.json)', backupFile), h('button', {}, 'Restore backup')), restoreErr);
  const userRow = (u) => {
    const r = h('select', { 'aria-label': `Role for ${u.name}` }, options(Object.entries(ROLE), u.role));
    const t = h('select', { 'aria-label': `Subteam for ${u.name}` }, teamOptions(u.subteam));
    const sync = () => (t.hidden = !['leader', 'member'].includes(r.value));
    const change = async () => {
      sync();
      if (!t.hidden && !t.value) return t.focus();
      try {
        await api('PATCH', `/users/${u.id}`, { role: r.value, subteam: t.value });
        if (u.id === me.id) return location.reload();
        toast(`${u.name} updated`);
      } catch (e) { toast(e.message); again(); }
    };
    r.addEventListener('change', change); t.addEventListener('change', change); sync();
    return h('tr', {}, h('td', {}, h('strong', {}, u.name), h('br'), h('span', { class: 'soft small' }, u.email)), h('td', {}, h('div', { class: 'row' }, r, t)),
      h('td', {}, h('button', { class: 'plain', onclick: attempt(async () => {
        const { link } = await api('POST', `/users/${u.id}/reset`);
        out.replaceChildren(h('div', { class: 'panel' }, h('p', {}, `Send this link to ${u.name} so they can choose a new password. It works once and expires in 24 hours.`), linkBox(link, 'Password reset link')));
        out.scrollIntoView({ block: 'center' });
      }) }, 'Reset password'),
      h('button', { class: 'plain', onclick: attempt(async () => {
        if (!confirm(`Remove ${u.name}? They will be signed out and lose access.`)) return;
        await api('DELETE', `/users/${u.id}`);
        if (u.id === me.id) return (location.href = '/');
        toast(`${u.name} removed`); again();
      }) }, 'Remove')));
  };
  main.replaceChildren(h('h1', {}, 'Access'), h('section', { class: 'panel' }, h('h2', {}, 'Invite someone'), form, help, err), out, inviteBox,
    h('section', { class: 'panel' }, h('h2', {}, 'People with access'), h('div', { class: 'scroll' }, h('table', { class: 'list wide' },
      h('thead', {}, h('tr', {}, ['Person', 'Role', ''].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, users.map(userRow))))), backup);
}

/* ---------- start ---------- */
try {
  const info = await api('GET', '/me');
  subteams = info.subteams;
  const link = location.pathname.match(/^\/(?:join|reset)\/([\w-]+)$/);
  if (link) await linkPage(link[1]);
  else if (!info.user) signIn();
  else { me = info.user; full = info.full; addEventListener('hashchange', route); await route(); }
} catch (e) { authPage('The scheduler did not load', e.message, null); }
