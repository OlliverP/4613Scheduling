import { isSubteam } from './subteams.js';
import { isDate, isMonday } from './time.js';

const FORMAT = 'team-4613-scheduler', VERSION = 1;

export async function makeBackup(db) {
  const [people, memberships, weeks] = await Promise.all(['people', 'memberships', 'weeks'].map((t) => db.all(`SELECT * FROM ${t}`)));
  return { format: FORMAT, version: VERSION, created: new Date().toISOString(), people, memberships, weeks };
}

const need = (ok) => { if (!ok) throw new Error('bad backup'); };
const str = (v) => typeof v === 'string';
const person = (p) => Number.isInteger(p?.id) && str(p.name);
const ranges = (r) => Array.isArray(r) && r.every((x) => Array.isArray(x) && x.length === 2 && x.every(Number.isInteger));

/** Check everything before any of it is saved. Throws if the file is not a sound backup. */
export function readBackup(bytes, readCriteria) {
  const d = JSON.parse(Buffer.from(bytes).toString('utf8'));
  need(d.format === FORMAT && d.version === VERSION && [d.people, d.memberships, d.weeks].every(Array.isArray));
  for (const p of d.people) {
    need(person(p) && str(p.key) && str(p.email));
    const a = JSON.parse(p.availability);
    need(a.dates && Object.keys(a.dates).every(isDate) && [...Object.values(a.weekly ?? {}), ...Object.values(a.dates)].every(ranges));
  }
  const ids = new Set(d.people.map((p) => p.id));
  need(ids.size === d.people.length);
  for (const m of d.memberships) need(ids.has(m.person_id) && isSubteam(m.subteam) && [0, 1, 2].includes(m.is_leader));
  const sessions = (v, draft) => {
    if (v === null) return;
    const x = JSON.parse(v);
    need(Array.isArray(x.sessions) && (!draft || (Array.isArray(x.missed) && x.missed.every(person))));
    for (const s of x.sessions) need(isDate(s.date) && Number.isInteger(s.start) && Number.isInteger(s.end) && (s.leader === undefined || person(s.leader)) && [s.attending, s.absent].every((l) => Array.isArray(l) && l.every(person)));
  };
  for (const w of d.weeks) {
    need(isSubteam(w.subteam) && isMonday(w.week));
    readCriteria(JSON.parse(w.criteria), w.week);
    sessions(w.draft, true);
    sessions(w.published, false);
  }
  return d;
}
