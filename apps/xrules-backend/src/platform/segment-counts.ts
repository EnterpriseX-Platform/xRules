// The segments of a project in the monitoring of live decisions: their figures in the hours of a window. An hour is counted by the segments there are when its decisions
// come in (decision-monitor.ts, fold), under a key that holds their conditions, so a segment that is new or was changed starts with nothing and says since when it is counted.
import type { AuthUser } from '../middleware/auth.js';
import { inputsVisible } from '../services/access.service.js';
import { current, readsPersonal, tooFew } from './segments.js';

const rate = (a: number, b: number) => (b ? a / b : null);
/** The figures of one segment over the hours that were counted by it; null = none was. `since`: the first of them, when decisions of an earlier hour were not. */
function over(rows: any[], key: string) {
  const c = { of: 0, n: 0, errors: 0, approved: 0, limitSum: 0, limitN: 0 }; let first: Date | null = null, before = false;
  for (const r of rows) {
    const s = (r.segments as any)?.[key]; if (!s) { if (r.n && !first) before = true; continue; }
    if (!first) { first = new Date(r.hour); if (r.n > s.of) before = true; }
    for (const k of Object.keys(c) as (keyof typeof c)[]) c[k] += Number(s[k] || 0);
  }
  if (!first) return null;
  return { of: c.of, since: before ? first.toISOString() : null, figures: { n: c.n, share: rate(c.n, c.of), approvalRate: rate(c.approved, c.n - c.errors), avgLimit: rate(c.limitSum, c.limitN), errors: c.errors } };
}
/**
 * For the page of a product. `rows`: the hours of the window, the oldest first; `before`: those of the time it is compared with. n null: no hour is counted by the
 * segment yet, which is not 0. `few`: it reads personal data, and too few decisions are in it (or outside it) to be shown to somebody who may not see the inputs.
 */
export async function segmentRows(t: { id: string; projectId: string }, rows: any[], before: any[] | null, user: AuthUser) {
  const list = await current(t.projectId); if (!list.length) return [];
  const sees = !list.some(s => readsPersonal(s.rules)) || await inputsVisible(user, { lineage: { topicId: t.id } });
  return list.map(s => {
    const hidden = !sees && readsPersonal(s.rules), now = over(rows, s.key), was = before && over(before, s.key);
    const few = !!now && hidden && tooFew(now.figures.n, now.of), base = was && !(hidden && tooFew(was.figures.n, was.of)) ? was.figures : null;
    const none = { n: null, share: null, approvalRate: null, avgLimit: null, errors: null };
    return { id: s.id, name: s.name, ...(now && !few ? now.figures : none), base: few ? null : base, since: now && !few ? now.since : null, few };
  });
}
