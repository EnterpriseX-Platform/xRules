// Split: random but repeatable assignment to arms. The same key and seed always land in the same arm, so an
// applicant keeps their side across calls. A run can pin the arm with the input word "Split.<name>" (test cases
// use this to stay reproducible). Used by the ASSIGN formula function and by topic champion / challenger.
import crypto from 'node:crypto';

/** 0 ≤ x < 1 from a key and seed (sha-256, stable across processes). */
export function bucket(key: string, seed: string): number {
  const h = crypto.createHash('sha256').update(`${seed}|${key}`).digest();
  return h.readUInt32BE(0) / 0x100000000;
}

/** Pick an arm: arms [{ name, percent }]; percents are scaled to their total. */
export function pickArm(arms: { name: string; percent: number }[], key: string, seed: string): string {
  const total = arms.reduce((s, a) => s + Math.max(0, Number(a.percent) || 0), 0);
  if (!arms.length) return '';
  if (total <= 0) return arms[0].name;
  const x = bucket(key, seed) * total; let acc = 0;
  for (const a of arms) { acc += Math.max(0, Number(a.percent) || 0); if (x < acc) return a.name; }
  return arms[arms.length - 1].name;
}

/** What is wrong with a pinned label, in one sentence (nothing when it is an arm). The run goes on with the label as it is. */
export const pinWarning = (split: string, label: string, arms: string[]): string | undefined => (arms.includes(label) ? undefined : `Split.${split} is pinned to "${label}", which is not one of its arms (${arms.join(', ')})`);

const keyText = (v: any) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** The request's fields as sorted "Area.Field" pairs, whether they came flat ("Application.Id": …) or nested
 *  (Application: { Id: … }, as the decision gateway passes them), so a split without a key still varies per request. */
function inputFields(ctx: Record<string, any>): [string, any][] {
  const out = new Map<string, any>();
  const walk = (prefix: string, v: any, depth: number) => {
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 4) { for (const [k, x] of Object.entries(v)) walk(`${prefix}.${k}`, x, depth + 1); return; }
    out.set(prefix, v);
  };
  for (const [p, v] of Object.entries(ctx)) {
    if (p.includes('.')) out.set(p, v);
    else if (/^[A-Z]/.test(p) && p !== 'Split' && v && typeof v === 'object' && !Array.isArray(v)) walk(p, v, 1);
  }
  return Array.from(out.entries()).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/** ASSIGN("name", key, "arm A", 50, "arm B", 50) — the arm for this key. The split's name is also its seed.
 *  A pinned value in the input ("Split.name") wins; a missing key falls back to the whole input. */
export function assignFn(ctx: Record<string, any>, warn?: (message: string) => void) {
  return (name: any, key: any, ...rest: any[]) => {
    const n = String(name ?? '').trim();
    const pinned = ctx[`Split.${n}`] ?? ctx?.Split?.[n];
    const arms: { name: string; percent: number }[] = [];
    for (let i = 0; i + 1 < rest.length; i += 2) arms.push({ name: String(rest[i]), percent: Number(rest[i + 1]) });
    if (pinned !== undefined && pinned !== null && pinned !== '') { const w = pinWarning(n, String(pinned), arms.map(a => a.name)); if (w) warn?.(w); return String(pinned); }
    const k = keyText(key) || JSON.stringify(Object.fromEntries(inputFields(ctx)));
    return pickArm(arms, k, n);
  };
}
