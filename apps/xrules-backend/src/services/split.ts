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

const keyText = (v: any) => (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** ASSIGN("name", key, "arm A", 50, "arm B", 50) — the arm for this key. The split's name is also its seed.
 *  A pinned value in the input ("Split.name") wins; a missing key falls back to the whole input. */
export function assignFn(ctx: Record<string, any>) {
  return (name: any, key: any, ...rest: any[]) => {
    const n = String(name ?? '').trim();
    const pinned = ctx[`Split.${n}`] ?? ctx?.Split?.[n];
    const arms: { name: string; percent: number }[] = [];
    for (let i = 0; i + 1 < rest.length; i += 2) arms.push({ name: String(rest[i]), percent: Number(rest[i + 1]) });
    if (pinned !== undefined && pinned !== null && pinned !== '') return String(pinned);
    const k = keyText(key) || JSON.stringify(Object.fromEntries(Object.entries(ctx).filter(([p]) => p.includes('.')).sort()));
    return pickArm(arms, k, n);
  };
}
