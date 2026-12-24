// How well a score, and the approval itself, tells the cases that turned bad from the good ones. One place for the check before going
// live (gate.ts) and for runs over past rows (bulk.ts), so two pages never state two values for the same cases. No database here.

/** KS and AUC of a score, a higher score being the better one. Cases with the same score count as half won, and KS is read only where the score
 *  changes. null: without at least one good and one bad case there is nothing to tell apart. */
export function ksAuc(scores: number[], bad: boolean[]): { ks: number | null; auc: number | null } {
  const n = scores.length; const nb = bad.filter(Boolean).length; const ng = n - nb;
  if (!nb || !ng) return { ks: null, auc: null };
  const idx = scores.map((_, i) => i).sort((a, b) => scores[a] - scores[b]);
  let cb = 0, cg = 0, ks = 0, wins = 0;
  for (let k = 0; k < n;) {
    let b = 0, g = 0; const s = scores[idx[k]]; do { if (bad[idx[k]]) b++; else g++; k++; } while (k < n && scores[idx[k]] === s);
    cb += b; cg += g; ks = Math.max(ks, Math.abs(cb / nb - cg / ng));
    wins += b * (ng - cg) + (b * g) / 2;   // each bad case against the good ones above it, and those beside it
  }
  return { ks, auc: wins / (nb * ng) };
}

/** One case of which it is known how it turned out. approved: null where the answer has no outcome. */
export type Known = { score: number | null; bad: boolean; approved: boolean | null };
/** Shares are 0 to 1. gini has a sign: below 0 a higher score is the worse one here. */
export type GoodBad = { known: number; bads: number; badRate: number | null; approved: number; badApproved: number; badRateApproved: number | null; scored: number; ks: number | null; auc: number | null; gini: number | null };
const share = (part: number, all: number) => (all ? part / all : null);
export function goodBad(rows: Known[]): GoodBad {
  const bads = rows.filter(r => r.bad).length, yes = rows.filter(r => r.approved), badApproved = yes.filter(r => r.bad).length;
  const scored = rows.filter((r): r is Known & { score: number } => r.score !== null); const { ks, auc } = ksAuc(scored.map(r => r.score), scored.map(r => r.bad));
  return { known: rows.length, bads, badRate: share(bads, rows.length), approved: yes.length, badApproved, badRateApproved: share(badApproved, yes.length), scored: scored.length, ks, auc, gini: auc === null ? null : 2 * auc - 1 };
}
