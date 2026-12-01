// Server-side table operations for medium lists whose rows are worked out per project (rules, products, APIs,
// releases, cases): the same params as listquery (q, sort=[-]col, f.<col>=a,b, f.<col>.from/to, page, size, groupBy),
// applied on the server to the scoped, formatted rows; the client only ever receives one page.
import { wantsEnvelope } from './listquery.js';
export { wantsEnvelope };

const get = (o: any, k: string) => k.split('.').reduce((a, x) => a?.[x], o);
const cmp = (a: any, b: any) => { if (a == null && b == null) return 0; if (a == null) return 1; if (b == null) return -1; if (typeof a === 'number' && typeof b === 'number') return a - b; const da = Date.parse(a), db = Date.parse(b); if (!isNaN(da) && !isNaN(db) && /\d{4}-\d{2}-\d{2}/.test(String(a))) return da - db; return String(a).localeCompare(String(b)); };

export function pageRows<T>(rows: T[], q: Record<string, any>, search: string[] = ['name']) {
  let out = rows;
  if (q.q) { const s = String(q.q).toLowerCase(); out = out.filter(r => search.some(f => { const v = get(r, f); return (Array.isArray(v) ? v.join(' ') : String(v ?? '')).toLowerCase().includes(s); })); }
  for (const [k, raw] of Object.entries(q)) {
    const m = /^f\.([A-Za-z0-9_.]+?)(?:\.(from|to))?$/.exec(k); if (!m) continue;
    if (m[2]) { const lim = String(raw); out = out.filter(r => { const v = get(r, m[1]); const c = cmp(v, isNaN(Number(lim)) ? lim : Number(lim)); return m[2] === 'from' ? c >= 0 : c <= 0; }); }
    else { const vs = String(raw).split(',').filter(Boolean).map(x => x.toLowerCase()); if (vs.length) out = out.filter(r => { const v = get(r, m[1]); const xs = Array.isArray(v) ? v : [v]; return xs.some(x => vs.includes(String(x ?? '').toLowerCase())); }); }
  }
  const total = out.length;
  const groups = q.groupBy ? Object.entries(out.reduce((g: Record<string, number>, r) => { const v = String(get(r, String(q.groupBy)) ?? ''); g[v] = (g[v] || 0) + 1; return g; }, {})).map(([value, count]) => ({ value, count })) : undefined;
  if (q.sort) { const s = String(q.sort); const desc = s.startsWith('-'); const key = desc ? s.slice(1) : s; out = [...out].sort((a, b) => cmp(get(a, key), get(b, key)) * (desc ? -1 : 1)); }
  const size = Math.min(Math.max(Number(q.size) || 50, 1), 200); const page = Math.max(Number(q.page) || 1, 1);
  return { items: out.slice((page - 1) * size, page * size), total, page, size, ...(groups ? { groups } : {}) };
}
