// Saving decisions from Decision traces: which rows of the list can be saved, and what is said when it is done.
export interface TraceRow { id: string; kind: string; at: string; outcome: string; reason: string; topic: string; item?: string | null; about?: string | null; error?: boolean }

/** Answered calls of a product itself. One through a flow or a rule sends another request, a simulation row is no decision. */
export const savable = (rows: TraceRow[]): TraceRow[] => rows.filter(r => r.kind === 'decision' && !r.error && !!r.about && r.item === r.about);
/** The products of these rows, in the order they come. */
export const productsIn = (rows: TraceRow[]): { value: string; label: string }[] => Array.from(new Map(rows.map(r => [String(r.about), r.topic])), ([value, label]) => ({ value, label }));

const n = (x: number) => x.toLocaleString('en-US');
export const setSaid = (r: { name: string; rows: number; found: number; more: boolean }): string => `Saved ${n(r.rows)} ${r.more ? `of more than ${n(r.found)} ` : r.found > r.rows ? `of ${n(r.found)} ` : ''}decision${r.rows === 1 && !r.more && r.found <= 1 ? '' : 's'} as ${r.name}`;
export const casesSaid = (r: { created: number; updated: number; skipped: { why: string }[] }): string => {
  const all = r.created + r.updated; const why = Array.from(new Set(r.skipped.map(x => x.why)));
  return `Saved ${n(all)} test case${all === 1 ? '' : 's'}${r.skipped.length ? ` · ${n(r.skipped.length)} left out: ${why.map(w => w.charAt(0).toLowerCase() + w.slice(1)).join(', ')}` : ''}`;
};
