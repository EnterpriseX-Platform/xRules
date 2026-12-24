// How well a run over past rows saw who turned bad (platform/bulk-stats.ts on the server), in words. Shares are 0 to 1.
export type RunStats = { known: number; badRate: number | null; badRateApproved: number | null; ks: number | null; gini: number | null; expected: number | null; gap: number | null };
export const rateText = (v: number) => `${(v * 100).toFixed(1)}%`;
/** The distance between two rates, with its sign; one that rounds to nothing has none. */
export const pointsText = (v: number) => { const p = Number((v * 100).toFixed(1)) || 0; return `${p > 0 ? '+' : ''}${p.toFixed(1)} points`; };
/** One line of what is known, in the order it is read; what is not known is left out. */
export const statsText = (s: RunStats): string => [
  s.ks !== null && `KS ${s.ks.toFixed(2)}`, s.gini !== null && `Gini ${s.gini.toFixed(2)}`, s.badRateApproved !== null && `Bad rate of approved ${rateText(s.badRateApproved)}`,
  s.expected !== null && `Expected ${rateText(s.expected)}${s.gap !== null ? `, gap ${pointsText(s.gap)}` : ''}`, `${s.known.toLocaleString('en-US')} known outcomes`,
].filter(Boolean).join(' · ');
