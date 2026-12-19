export const SUBTEAMS = [
  { id: 'software', name: 'Software and AI', match: /soft|program|coding|\bai\b/i },
  { id: 'design', name: 'Mechanical Design', match: /design|\bcad\b/i },
  { id: 'manufacturing', name: 'Mechanical Manufacturing and Production', match: /manu|manaf|production|fabricat/i },
  { id: 'strategy', name: 'Strategy', match: /strat/i },
  { id: 'electrical', name: 'Electrical and Control Systems', match: /elec|eletr|control/i },
];
export const MAX_LEADERS = 2;
export const isSubteam = (id) => SUBTEAMS.some((s) => s.id === id);

/** Read a spreadsheet cell such as "Software and AI; Strategy". */
export function parseSubteams(text) {
  const ids = [], unknown = [];
  for (const part of String(text ?? '').split(/[,;/\n]/).map((s) => s.trim()).filter(Boolean)) {
    const hits = SUBTEAMS.filter((s) => s.match.test(part));
    if (hits.length === 1) { if (!ids.includes(hits[0].id)) ids.push(hits[0].id); }
    else unknown.push(part);
  }
  return { ids, unknown };
}
