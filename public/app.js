const $app = document.getElementById('app');
const ROLE = { captain: 'Captain', mentor: 'Mentor', leader: 'Subteam leader', member: 'Student' };
const ROLE_HELP = {
  captain: 'Full access to everything.', mentor: 'Full access to everything.',
  leader: 'Sets possible times, builds and publishes for one subteam, which they choose when they join.',
  member: 'Sees published schedules. For students on the Students tab, use the student sign-up link instead.',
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
const names = (list) => list.map((p) => {
  const notes = [p.leader && 'leader', p.until && `until ${clock(p.until)}`].filter(Boolean);
  return p.name + (notes.length ? ` (${notes.join(', ')})` : '');
}).join(', ');
const options = (list, selected) => list.map(([value, label]) => h('option', { value, selected: value === selected }, label));
const teamOptions = (selected) => options([['', 'Choose a subteam'], ...subteams.map((s) => [s.id, s.name])], selected ?? '');

function linkBox(url, label) {
  const input = h('input', { value: url, readOnly: true, 'aria-label': label, onfocus: (e) => e.target.select() });
  return h('div', { class: 'linkbox' }, input, h('button', { type: 'button', onclick: async () => {
    try { await navigator.clipboard.writeText(url); toast('Link copied'); } catch { input.select(); toast('Press Ctrl+C or Cmd+C to copy'); }
  } }, 'Copy link'));
}

/* ---------- sign in, join, reset ---------- */
function authPage(title, intro, fields, button, submit, next = '/') {
  const err = h('p', { class: 'error', role: 'alert' });
  const btn = h('button', { class: 'primary' }, button);
  const form = h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; btn.disabled = true;
    try { await submit(Object.fromEntries(new FormData(form))); location.href = next; }
    catch (x) { err.textContent = x.message; btn.disabled = false; }
  } }, fields, err, btn);
  $app.replaceChildren(h('div', { class: 'auth' }, h('div', { class: 'panel' }, h('div', { class: 'number' }, '4613'), h('h1', {}, title), intro && h('p', { class: 'soft' }, intro), fields && form)));
}
const field = (label, props) => h('label', {}, label, h('input', { required: true, ...props }));
const signIn = () => authPage('Team scheduler', 'Sign in to see the schedule. New here? Use the link a captain or mentor sent you.', [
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

async function signupPage(token) {
  try { await api('GET', `/signup/${token}`); } catch (e) { return authPage('This link does not work', e.message, null); }
  authPage('Create your student account', 'Use the email you gave the team. It links you to your name, subteams and availability.', [
    field('Email', { name: 'email', type: 'email', autocomplete: 'username' }),
    field('Password (at least 10 characters)', { name: 'password', type: 'password', autocomplete: 'new-password', minLength: 10 }),
    h('p', { class: 'small' }, 'Already have an account? ', h('a', { href: '/' }, 'Sign in')),
  ], 'Create account', (v) => api('POST', `/signup/${token}`, v), '/#mine');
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
  ...subteams.filter((s) => full || me.subteams.includes(s.id)),
  ...(me.personId || me.role === 'member' ? [{ id: 'mine', name: 'My availability' }] : []),
  ...(full ? [null, { id: 'week', name: 'Whole team' }, { id: 'students', name: 'Students' }, { id: 'import', name: 'Import' }, { id: 'access', name: 'Access' }] : []),
];
let routeNo = 0;
async function route() {
  const n = ++routeNo;
  document.querySelector('dialog')?.close();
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
    const page = { mine: minePage, week: weekPage, students: studentsPage, import: importPage, access: accessPage }[tab.id] ?? teamPage;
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
  h('p', {}, h('strong', {}, `Attending (${s.attending.length}): `), names(s.attending) || 'no one is free'),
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
  const act = (name, done, method = 'POST') => attempt(async () => {
    await queue;
    data = await api(method, `${url}/${name}`);
    if (!current()) return;
    draw(); toast(done);
  });

  const removeDraft = act('draft', 'Draft deleted', 'DELETE');

  const requiredDays = (c) => new Set(c.shifts.flatMap((s) => s.required ?? [])).size;
  const toggleRequired = (s, d) => {
    const c = data.criteria, now = s.required ?? [];
    s.required = now.includes(d) ? now.filter((x) => x !== d) : [...now, d];
    if (requiredDays(c) > c.days) { c.days = requiredDays(c); toast(`Number of days raised to ${c.days} to fit the required shifts`); }
    save();
  };

  function grid() {
    const c = data.criteria;
    const everyone = data.people.length;
    const body = c.shifts.map((s, i) => {
      // Each shift time can be used once, so leave out the ones on other rows.
      const free = data.shiftTimes.filter((t) => t.start === s.start || !c.shifts.some((x) => x.start === t.start));
      return h('tr', {},
        h('th', { scope: 'row' }, h('div', { class: 'times' },
          h('select', { 'aria-label': `Shift time ${i + 1}`, 'data-key': `s${i}`, onchange: (e) => { const { start, end } = data.shiftTimes.find((t) => t.start === +e.target.value); Object.assign(s, { start, end }); save(); } },
            options(free.map((t) => [String(t.start), span(t)]), String(s.start))),
          c.shifts.length > 1 && h('button', { class: 'plain', 'aria-label': `Remove shift ${span(s)}`, title: 'Remove shift', onclick: () => { c.shifts.splice(i, 1); save(); } }, '×'))),
        data.dates.map((d) => {
          const on = s.dates.includes(d);
          const o = on && !pending && data.options.find((x) => x.shiftIndex === i && x.date === d);
          const must = on && !!s.required?.includes(d);
          const picked = on && (data.draft ?? data.published)?.sessions.some((x) => x.date === d && x.start === s.start && x.end === s.end);
          const away = o && everyone > 0 && !o.attending.length;
          const inner = !on ? 'Not used' : picked ? [h('b', {}, o ? `${o.attending.length} of ${everyone}` : '…'), 'Scheduled']
            : away ? (o.noData ? 'No answers yet' : 'No one free') : [h('b', {}, o ? `${o.attending.length} of ${everyone}` : '…'), 'free'];
          return h('td', {}, h('div', { class: 'slot' }, h('button', {
            class: `cell${on ? ' on' : ''}${picked ? ' picked' : away ? ' away' : ''}`, 'aria-pressed': String(on), 'data-key': `c${i}${d}`,
            'aria-label': `${shortDay(d)}, ${span(s)}: ${!on ? 'not used' : picked ? 'scheduled' : away ? `possible, ${o.noData ? 'no availability entered' : 'no one free'}` : `possible${o ? `, ${o.attending.length} of ${everyone} free` : ''}`}${must ? ', required' : ''}`,
            onclick: () => { if (on && s.required) s.required = s.required.filter((x) => x !== d); s.dates = on ? s.dates.filter((x) => x !== d) : [...s.dates, d]; save(); },
          }, inner),
          on && h('button', { class: 'must', 'aria-pressed': String(must), 'data-key': `r${i}${d}`, 'aria-label': `Require ${shortDay(d)}, ${span(s)}`, onclick: () => toggleRequired(s, d) }, must ? '✓ Required' : 'Require')));
        }));
    });
    return h('section', { class: 'panel' },
      h('div', { class: 'head' }, h('h2', {}, 'Possible times'),
        h('div', { class: 'row' }, h('span', {}, 'Number of days'), h('div', { class: 'stepper' },
          h('button', { 'aria-label': 'Fewer days', 'data-key': 'less', disabled: c.days <= Math.max(1, requiredDays(c)), onclick: () => { c.days--; save(); } }, '−'),
          h('output', {}, c.days),
          h('button', { 'aria-label': 'More days', 'data-key': 'more', disabled: c.days >= 7, onclick: () => { c.days++; save(); } }, '+')))),
      data.copiedFrom && h('p', { class: 'soft small' }, `These times were carried over from the week of ${fmt(data.copiedFrom, { day: 'numeric', month: 'long' })}.`),
      data.adjusted && h('p', { class: 'notice' }, 'This week was set up with custom times. They have been changed to the closest set shifts, so check them before you build.'),
      h('p', { class: 'soft' }, 'Choose the possible shift times down the side, then select the days each one could run. Numbers show how many people can come. They must be free for the whole shift, except that being free from 1pm is enough for 12pm – 4pm. The schedule uses the times when the most people can come. Select Require under a time to make sure that shift is always included.'),
      h('div', { class: 'scroll' }, h('table', { class: 'grid' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Shift times'), data.dates.map((d) => h('th', { scope: 'col' }, fmt(d, { weekday: 'short' }), h('br'), fmt(d, { day: 'numeric', month: 'short' }))))), h('tbody', {}, body))),
      h('div', { class: 'head' },
        h('button', { disabled: c.shifts.length >= data.shiftTimes.length, onclick: () => { const { start, end } = data.shiftTimes.find((t) => !c.shifts.some((x) => x.start === t.start)); c.shifts.push({ start, end, dates: [] }); save(); } }, 'Add shift time'),
        h('button', { class: 'primary', 'data-key': 'build', onclick: act('build', 'Schedule built') }, data.draft ? 'Rebuild schedule' : 'Build schedule')));
  }

  function result() {
    const { draft } = data;
    if (!draft && data.published) return h('section', { class: 'row' }, h('div', { 'data-wide': '' }, h('h2', {}, 'Schedule'), h('p', { class: 'soft' }, 'Published. Students can see this schedule. Build again to make changes.')),
      h('div', { class: 'sessions' }, data.published.sessions.map((s) => sessionCard(s))));
    if (!draft) return h('section', { class: 'panel' }, h('h2', {}, 'Schedule'), h('p', { class: 'soft' }, 'Nothing is scheduled for this week yet. Select the possible times above, then build the schedule.'));
    const n = new Set(draft.sessions.map((s) => s.date)).size;
    return h('section', { class: 'row' }, h('div', { class: 'head', 'data-wide': '' },
      h('div', {}, h('h2', {}, 'Schedule'), h('p', { class: 'soft' }, data.unpublished ? (data.published ? 'You have changes that students cannot see yet. They still see the last published schedule.' : 'Not published yet. Students cannot see it.') : 'Published. Students can see this schedule.')),
      data.unpublished && h('div', { class: 'row' }, h('button', { onclick: () => {
        if (confirm(data.published ? 'Delete this draft? Students keep seeing the published schedule.' : 'Delete this draft? The possible times you selected are kept.')) removeDraft();
      } }, 'Delete draft'), h('button', { class: 'primary', disabled: data.stale, onclick: act('publish', 'Schedule published') }, 'Publish to students'))),
    data.stale && h('p', { class: 'notice' }, 'Possible times, availability or another subteam’s shifts have changed since this was built. Rebuild the schedule to use the latest.'),
    draft.shortBy > 0 && h('p', { class: 'notice' }, `Only ${n} of ${n + draft.shortBy} days could be scheduled, because there are not enough selected days when anyone is free.`),
    draft.sessions.some((s) => !s.attending.length) && h('p', { class: 'notice' }, `No one is free for a required shift: ${draft.sessions.filter((s) => !s.attending.length).map((s) => `${shortDay(s.date)}, ${span(s)}`).join('; ')}.`),
    h('div', { class: 'sessions' }, draft.sessions.map((s) => sessionCard(s))),
    draft.missed.length > 0 && h('p', { class: 'notice' }, `Not free for any scheduled shift: ${names(draft.missed)}.`));
  }

  const leaderPicker = (i) => {
    const ids = data.people.filter((p) => p.isLeader).sort((a, b) => a.leaderNo - b.leaderNo).map((p) => p.id), other = ids[1 - i];
    return h('label', {}, i ? 'Second leader (optional)' : 'Subteam leader', h('select', { 'data-key': `leader${i}`, onchange: attempt(async (e) => {
      const chosen = e.target.value ? +e.target.value : null;
      try { await api('PUT', `/leaders/${tab.id}`, { personIds: (i ? [other, chosen] : [chosen, other]).filter((x) => x != null) }); }
      finally { data = await api('GET', url); if (current()) draw(); }
    }) }, options([['', i ? 'No second leader' : 'No leader'], ...data.people.filter((p) => p.id !== other).map((p) => [String(p.id), p.name])], String(ids[i] ?? ''))));
  };

  function draw() {
    // Redrawing between press and release would swallow the click, so wait for the release.
    if (pointerDown) { redraw = () => current() && draw(); return; }
    const active = document.activeElement, key = active?.dataset?.key;
    const scroll = main.querySelector('.scroll')?.scrollLeft ?? 0;
    const head = h('div', { class: 'head' }, h('h1', {}, tab.name), weekPicker());
    if (!data.canEdit) {
      const s = data.published?.sessions;
      return main.replaceChildren(head, s?.length ? h('div', { class: 'sessions' }, s.map((x) => sessionCard(x))) : h('div', { class: 'panel' }, h('p', {}, 'No schedule has been published for this week yet.')));
    }
    const leaders = data.people.filter((p) => p.isLeader);
    const lead = h('div', { class: 'row end' }, full && data.people.length ? [leaderPicker(0), leaders.length > 0 && leaderPicker(1)]
      : h('p', {}, h('strong', {}, leaders.length > 1 ? 'Leaders: ' : 'Leader: '), leaders.map((p) => p.name).join(' and ') || 'none'),
    h('p', { class: 'soft' }, 'Everyone’s availability counts equally, including the leaders’.'));
    main.replaceChildren(...[head,
      data.people.length ? lead : h('p', { class: 'notice' }, 'This subteam has no people yet. ', full ? h('a', { href: '#import' }, 'Import the availability spreadsheet') : 'Ask a captain or mentor to import the availability spreadsheet.'),
      grid(), result()].filter(Boolean));
    main.querySelector('.scroll').scrollLeft = scroll;
    if (key) { const el = main.querySelector(`[data-key="${key}"]`); el?.focus({ preventScroll: true }); }
  }
  draw();
}

/* ---------- whole team ---------- */
async function weekPage(main, tab, current) {
  const { dates, sessions } = await api('GET', `/week/${week}`);
  if (!current()) return;
  main.replaceChildren(h('div', { class: 'head' }, h('h1', {}, 'Whole team'), h('div', { class: 'row' }, weekPicker(), sessions.length > 0 && h('a', { class: 'button', href: `/api/week/${week}/pdf` }, 'Download PDF'))),
    ...(sessions.length ? dates.filter((d) => sessions.some((s) => s.date === d)).map((d) => h('section', { class: 'panel' },
      h('h2', {}, fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })),
      h('div', { class: 'scroll' }, h('table', { class: 'list wide' },
        h('thead', {}, h('tr', {}, ['Time', 'Subteam', 'Attending', 'Status'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, sessions.filter((s) => s.date === d).map((s) => h('tr', {}, h('td', {}, span(s)), h('td', {}, h('a', { href: '#' + s.subteam }, teamName(s.subteam))),
          h('td', {}, `${s.attending.length}: ${names(s.attending) || 'no one is free'}`), h('td', {}, s.published ? 'Published' : 'Draft'))))))))
      : [h('div', { class: 'panel' }, h('p', {}, 'No subteam has a schedule for this week yet. Open a subteam tab to build one.'))]));
}

/* ---------- my availability ---------- */
const merge = (list) => {
  const out = [];
  for (const [s, e] of [...list].sort((a, b) => a[0] - b[0])) {
    if (out.length && s <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], e); else out.push([s, e]);
  }
  return out;
};
const cut = (list, from, to) => list.flatMap(([s, e]) => [[s, Math.min(e, from)], [Math.max(s, to), e]]).filter(([s, e]) => s < e);

async function minePage(main, tab, current) {
  const data = await api('GET', '/my/availability');
  if (!current()) return;
  if (!data.listed) return main.replaceChildren(h('h1', {}, tab.name), h('div', { class: 'panel' }, h('p', {}, `Your email, ${me.email}, is not on the team list, so there is no availability to show. Ask a captain or mentor to add it on the Students tab.`)));
  let queue = Promise.resolve();
  const status = h('p', { class: 'soft', role: 'status' }, 'Changes save as you make them.');
  const dayRow = (d) => {
    const box = h('fieldset', { class: 'day' });
    const locked = d < data.from || d > data.to;
    const set = (ranges) => {
      data.dates[d] = ranges; draw(); status.textContent = 'Saving…';
      const mine = queue = queue.then(async () => {
        try { await api('PUT', '/my/availability', { date: d, ranges }); if (mine === queue) status.textContent = 'All changes saved.'; }
        catch (e) { toast(e.message); status.textContent = 'Your last change was not saved.'; data.dates = (await api('GET', '/my/availability').catch(() => data)).dates; if (current()) draw(); }
      });
    };
    const draw = () => {
      const key = box.contains(document.activeElement) && document.activeElement.dataset.key;
      const r = data.dates[d], makes = (t) => !!r?.some(([a, b]) => a <= (t.from ?? t.start) && b >= t.end);
      const tick = (key, label, checked, change) => h('label', { class: 'check' }, h('input', { type: 'checkbox', 'data-key': key, checked, disabled: locked, onchange: change }), label);
      box.replaceChildren(h('legend', {}, fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })),
        h('div', { class: 'choices' }, data.shiftTimes.map((t) => {
          const on = makes(t);
          return tick(String(t.start), span(t), on, () => set(on ? cut(r, t.start, t.end) : merge([...(r ?? []), [t.start, t.end]])));
        }), tick('none', 'Not free', !!r && !r.length, (e) => { if (e.target.checked) set([]); else e.target.checked = true; })),
        h('p', { class: 'soft small' }, !r ? (locked ? 'No answer' : 'No answer yet') : r.length ? `Free ${hoursText(r)}${data.shiftTimes.some(makes) ? '' : ', which does not cover a whole shift'}` : 'Not free'));
      if (key) box.querySelector(`[data-key="${key}"]`)?.focus();
    };
    draw();
    return box;
  };
  main.replaceChildren(h('div', { class: 'head' }, h('h1', {}, tab.name), weekPicker()),
    h('section', { class: 'panel' }, h('p', {}, `${data.name}, tick every shift you can make. Only tick a shift if you are free for all of it.`), status,
      Array.from({ length: 7 }, (_, i) => dayRow(addDays(week, i)))));
}

/* ---------- students ---------- */
// Written the way the server reads it back, so an unchanged box saves unchanged.
const hoursText = (r = []) => r.map(([s, e]) => (s === 0 && e === 1440 ? 'all day' : `${clock(s)}-${clock(e)}`)).join(', ');
let studentFilter = { text: '', team: '' };

async function studentsPage(main, tab, current) {
  let { people, weekdayOnly } = await api('GET', '/roster');
  if (!current()) return;
  const reload = async () => { ({ people, weekdayOnly } = await api('GET', '/roster')); if (current()) draw(); };
  const dates = Array.from({ length: 7 }, (_, i) => addDays(week, i));
  const body = h('tbody'), count = h('h2', { role: 'status' });
  const search = h('input', { type: 'search', value: studentFilter.text, oninput: () => { studentFilter.text = search.value; draw(); } });
  const team = h('select', { onchange: () => { studentFilter.team = team.value; draw(); } }, options([['', 'All subteams'], ...subteams.map((s) => [s.id, s.name])], studentFilter.team));
  const draw = () => {
    const q = studentFilter.text.trim().toLowerCase();
    const shown = people.filter((p) => (!q || `${p.name} ${p.email}`.toLowerCase().includes(q)) && (!studentFilter.team || p.subteams.some((s) => s.id === studentFilter.team)));
    count.textContent = shown.length === people.length ? `${people.length} ${people.length === 1 ? 'person' : 'people'}` : `${shown.length} of ${people.length} people`;
    body.replaceChildren(...shown.map((p) => h('tr', {},
      h('th', { scope: 'row' }, h('strong', {}, p.name), h('div', { class: 'soft small' }, p.subteams.map((s) => teamName(s.id) + (s.leader ? ' (leader)' : '')).join(', '))),
      dates.map((d) => { const r = p.availability.dates[d]; return h('td', {}, r?.length ? r.map((x) => h('div', {}, hoursText([x]))) : h('span', { class: 'soft' }, r ? 'Not free' : 'No answer')); }),
      h('td', { class: 'actions' }, h('button', { class: 'plain', 'aria-label': `Edit ${p.name}`, onclick: () => editPerson(p, dates, reload) }, 'Edit'),
        h('button', { class: 'plain', 'aria-label': `Remove ${p.name}`, onclick: attempt(async () => {
          if (!confirm(`Remove ${p.name} and their availability? This cannot be undone. Schedules already built keep their name until you rebuild and publish them.`)) return;
          await api('DELETE', `/people/${p.id}`); await reload(); toast(`${p.name} removed`);
        }) }, 'Remove')))));
  };
  draw();
  main.replaceChildren(h('div', { class: 'head' }, h('h1', {}, 'Students'), weekPicker()),
    weekdayOnly > 0 ? h('p', { class: 'notice' }, `${weekdayOnly} ${weekdayOnly === 1 ? 'person has' : 'people have'} availability by day of the week from an older import, which is no longer used. `, h('a', { href: '#import' }, 'Import a sheet with dates')) : '', people.length ? h('section', { class: 'panel' },
    h('div', { class: 'head' }, count, h('div', { class: 'row end' }, h('label', {}, 'Search', search), h('label', {}, 'Subteam', team))),
    h('p', { class: 'soft' }, 'Availability for this week. Importing a spreadsheet replaces the dates it contains, and removes anyone who is not in it.'),
    h('div', { class: 'scroll' }, h('table', { class: 'list people' }, h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Name'), dates.map((d) => h('th', { scope: 'col' }, fmt(d, { weekday: 'short' }), h('br'), fmt(d, { day: 'numeric', month: 'short' }))), h('th', { scope: 'col' }, ''))), body)))
    : h('div', { class: 'panel' }, h('p', {}, 'No one is on the list yet. ', h('a', { href: '#import' }, 'Import the availability spreadsheet'), '.')));
}

function editPerson(p, dates, done) {
  const err = h('p', { class: 'error', role: 'alert' });
  const name = h('input', { value: p.name, required: true, maxLength: 100 }), email = h('input', { type: 'email', value: p.email });
  const teams = subteams.map((s) => [s.id, h('input', { type: 'checkbox', checked: p.subteams.some((x) => x.id === s.id) }), s.name]);
  const days = dates.map((d) => [d, h('input', { value: hoursText(p.availability.dates[d]), maxLength: 300 })]);
  const save = h('button', { class: 'primary' }, 'Save changes');
  const dialog = h('dialog', { 'aria-labelledby': 'edit-title', onclose: () => dialog.remove() }, h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; save.disabled = true;
    try {
      const { notes } = await api('PUT', `/people/${p.id}`, {
        name: name.value, email: email.value, subteams: teams.filter(([, box]) => box.checked).map(([id]) => id),
        dates: Object.fromEntries(days.map(([d, input]) => [d, input.value])),
      });
      dialog.close(); await done();
      toast(notes.length ? `Saved. ${notes.join('. ')}. Add am or pm if that is wrong.` : `${name.value.trim()} saved. Rebuild any schedule this affects.`);
    } catch (x) { if (dialog.open) err.textContent = x.message; else toast(x.message); save.disabled = false; }
  } }, h('h2', { id: 'edit-title' }, `Edit ${p.name}`),
  h('div', { class: 'fields' }, h('label', {}, 'Name', name), h('label', {}, 'Email (optional)', email)),
  h('fieldset', {}, h('legend', {}, 'Subteams'), teams.map(([, box, label]) => h('label', { class: 'check' }, box, label))),
  h('fieldset', {}, h('legend', {}, `Free in the week of ${fmt(dates[0], { day: 'numeric', month: 'long' })}`), h('p', { class: 'soft small' }, 'Shifts are 8:30am-12pm, 12pm-4pm and 4pm-8pm. People must be free for the whole shift, except that being free from 1pm is enough for 12pm-4pm. Write times like 4pm-8pm, with commas between several. “All day” and “after 4pm” work too. Leave a date blank if they are not free. To edit other dates, change the week on the Students tab.'),
    h('div', { class: 'fields' }, days.map(([d, input]) => h('label', {}, shortDay(d), input)))),
  err, h('div', { class: 'row' }, save, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'))));
  document.body.append(dialog);
  dialog.showModal();
}

/* ---------- import ---------- */
async function importPage(main, tab, current) {
  const file = h('input', { type: 'file', name: 'file', accept: '.xlsx', required: true });
  const err = h('p', { class: 'error', role: 'alert' }), out = h('div', { role: 'status' });
  const form = h('form', { class: 'row end', onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; out.replaceChildren();
    try {
      const r = await api('POST', '/roster', file.files[0]);
      form.reset();
      out.replaceChildren(h('div', { class: 'notice' }, h('strong', {}, `${r.count} ${r.count === 1 ? 'person' : 'people'} imported${r.removed ? `, ${r.removed} removed` : ''}, for ${r.dates.length === 1 ? shortDay(r.dates[0]) : `${r.dates.length} dates from ${shortDay(r.dates[0])} to ${shortDay(r.dates.at(-1))}`}. `),
        r.issues.length ? [`Check ${r.issues.length === 1 ? 'this' : `these ${r.issues.length} things`} in the spreadsheet:`, h('ul', {}, r.issues.map((i) => h('li', {}, i)))] : 'Everything in the file was read. ',
        h('a', { href: '#students' }, 'See everyone on the Students tab')));
    } catch (x) { err.textContent = x.message; }
  } }, h('label', {}, 'Excel workbook (.xlsx)', file), h('button', { class: 'primary' }, 'Import'));
  const from = h('input', { type: 'date', value: thisMonday(), required: true });
  const weeks = h('select', {}, options([['1', '1 week'], ['2', '2 weeks'], ['3', '3 weeks'], ['4', '4 weeks']], '1'));
  const sheet = h('form', { class: 'row end', onsubmit: (e) => { e.preventDefault(); location.href = `/api/template.xlsx?from=${from.value}&weeks=${weeks.value}`; } },
    h('label', {}, 'First date', from), h('label', {}, 'Covers', weeks), h('button', {}, 'Download sheet'));
  main.replaceChildren(h('h1', {}, 'Import'), h('section', { class: 'panel' }, h('h2', {}, '1. Get a sheet to fill in'),
    h('p', { class: 'soft' }, 'It has a column for each date, and already lists everyone on the Students tab with any hours they have given. You can also use your own sheet with dates as headings.'), sheet),
  h('section', { class: 'panel' }, h('h2', {}, '2. Import it'),
    h('p', { class: 'soft' }, 'Dates in the file replace what was there before, including changes students made themselves. Download a fresh sheet first to keep those. Other dates are kept. Anyone who is not in the file is removed, so include the whole team. Schedules that are already built stay as they are until you rebuild them.'), form, err), out);
}

/* ---------- access ---------- */
async function accessPage(main, tab, current) {
  const { users, invites, canEmail, signup, noEmail } = await api('GET', '/access');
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
    h('p', { class: 'soft' }, 'A backup holds the availability list and every week’s possible times and schedules. Accounts are not included. It contains students’ details, so store it somewhere private.'),
    h('div', {}, h('a', { class: 'button', href: '/api/backup' }, 'Download backup')),
    h('form', { class: 'row end', onsubmit: async (e) => {
      e.preventDefault(); restoreErr.textContent = '';
      if (!confirm('Restore this backup? It replaces all current availability and schedules, and cannot be undone.')) return;
      try { const r = await api('POST', '/restore', backupFile.files[0]); e.target.reset(); toast(`Backup restored: ${r.people} people and ${r.weeks} subteam weeks`); }
      catch (x) { restoreErr.textContent = x.message; }
    } }, h('label', {}, 'Backup file (.json)', backupFile), h('button', {}, 'Restore backup')), restoreErr);
  const emptyBox = me.role === 'mentor' && h('section', { class: 'panel' }, h('h2', {}, 'Empty everything'),
    h('p', { class: 'soft' }, 'Deletes every student, all availability, every schedule, all invites and the sign-up link, plus student and subteam leader accounts. Only captain and mentor accounts are kept.'),
    h('div', {}, h('button', { class: 'plain', onclick: () => emptyDialog(again) }, 'Empty everything…')));
  const userRow = (u) => {
    const r = h('select', { 'aria-label': `Role for ${u.name}` }, options(Object.entries(ROLE), u.role));
    const t = h('select', { 'aria-label': `Subteam for ${u.name}` }, teamOptions(u.subteam));
    const fromList = () => u.listed && r.value === 'member';
    const sync = () => { t.hidden = !['leader', 'member'].includes(r.value); t.options[0].text = fromList() ? 'As on the Students tab' : 'Choose a subteam'; };
    const change = async () => {
      sync();
      if (!t.hidden && !t.value && !fromList()) return t.focus();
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
  const signupBox = h('section', { class: 'panel' }, h('h2', {}, 'Student sign-up link'),
    h('p', { class: 'soft' }, 'Send this one link to every student. They sign up with the email on the Students tab, then see their subteams’ schedules and change their own availability. It keeps working until you replace it.'),
    linkBox(signup, 'Student sign-up link'),
    noEmail.length > 0 && h('p', { class: 'notice' }, `${noEmail.length} ${noEmail.length === 1 ? 'person has' : 'people have'} no email on the list, so they cannot sign up yet: ${noEmail.join(', ')}. `, h('a', { href: '#students' }, 'Add emails on the Students tab')),
    h('p', { class: 'soft small' }, 'The site does not check that someone owns the email they type, so only share this with the team. If the wrong person claims an account, remove it below and the student can sign up again.'),
    h('div', {}, h('button', { onclick: attempt(async () => {
      if (!confirm('Replace the sign-up link? The current one stops working. Accounts already created are kept.')) return;
      await api('POST', '/signup-link'); toast('New sign-up link ready'); await again();
    }) }, 'Replace link')));
  main.replaceChildren(h('h1', {}, 'Access'), signupBox, h('section', { class: 'panel' }, h('h2', {}, 'Invite someone'), form, help, err), out, inviteBox,
    h('section', { class: 'panel' }, h('h2', {}, 'People with access'), h('div', { class: 'scroll' }, h('table', { class: 'list wide' },
      h('thead', {}, h('tr', {}, ['Person', 'Role', ''].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', {}, users.map(userRow))))), backup, emptyBox || '');
}

function emptyDialog(done) {
  const err = h('p', { class: 'error', role: 'alert' });
  const pw = h('input', { type: 'password', autocomplete: 'current-password', required: true });
  const go = h('button', { class: 'primary' }, 'Delete everything');
  const dialog = h('dialog', { 'aria-labelledby': 'empty-title', onclose: () => dialog.remove() }, h('form', { onsubmit: async (e) => {
    e.preventDefault(); err.textContent = ''; go.disabled = true;
    try { await api('POST', '/empty', { password: pw.value }); dialog.close(); toast('Everything has been deleted'); await done(); }
    catch (x) { if (dialog.open) err.textContent = x.message; else toast(x.message); go.disabled = false; }
  } }, h('h2', { id: 'empty-title' }, 'Delete everything?'),
  h('p', {}, 'This cannot be undone. Download a backup first if you might want the availability or schedules back. Deleted accounts are not in the backup.'),
  h('div', {}, h('a', { class: 'button', href: '/api/backup' }, 'Download backup')),
  h('label', {}, 'Your password', pw), err,
  h('div', { class: 'row' }, go, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'))));
  document.body.append(dialog);
  dialog.showModal();
  pw.focus();
}

/* ---------- start ---------- */
try {
  const info = await api('GET', '/me');
  subteams = info.subteams;
  const link = location.pathname.match(/^\/(?:join|reset)\/([\w-]+)$/);
  const signup = location.pathname.match(/^\/signup\/([\w-]+)$/);
  if (signup) await signupPage(signup[1]);
  else if (link) await linkPage(link[1]);
  else if (!info.user) signIn();
  else { me = info.user; full = info.full; addEventListener('hashchange', route); await route(); }
} catch (e) { authPage('The scheduler did not load', e.message, null); }
