// The figures of a simulation run as text, and what a change is worth: each version beside the first.
export const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
export const n0 = (x?: number | null) => (x == null ? '—' : Math.round(x).toLocaleString('en-US'));
export const pts = (a?: number | null, b?: number | null) => (a == null || b == null ? '' : a === b ? '0' : `${b > a ? '+' : '−'}${(Math.abs(b - a) * 100).toFixed(1)} pts`);
export const diff = (a?: number | null, b?: number | null) => (a == null || b == null ? '' : a === b ? '0' : `${b > a ? '+' : '−'}${n0(Math.abs(b - a))}`);

/** Loss given default as it is typed, in percent: the share the run takes, null when nothing is typed, undefined when it is no percentage. */
export function lossGiven(typed: string): number | null | undefined {
  const s = typed.trim(); if (!s) return null;
  const x = Number(s); return x >= 0 && x <= 100 ? x / 100 : undefined;
}

/** The Impact table: a column for each version, and after each one but the first its change from the first. A figure the run did not measure has no row. */
export function impactOf(run: any): { head: string[]; rows: { label: string; cells: string[] }[] } {
  const vs: any[] = (run.summary?.versions || [run.summary?.A, run.summary?.B]).filter((v: any) => v?.label);
  const row = (label: string, of: string, show = n0, change = diff) => ({ label, cells: vs.flatMap((v, i) => (i ? [show(v[of]), change(vs[0][of], v[of])] : [show(v[of])])) });
  const limit = !!run.lineField, rate = limit && !!run.rateField, risk = limit && !!run.riskField; const some = (of: string) => vs.some(v => v[of] > 0);
  const given = run.lgd != null && run.lgd < 1 ? ` at ${Math.round(run.lgd * 1000) / 10}% loss given default` : '';
  return { head: vs.flatMap((v, i) => (i ? [String(v.label), 'Change'] : [String(v.label)])), rows: [
    row('Approval rate', 'approvalRate', pc, pts), row('Approved', 'approved'),
    ...(limit ? [row('Total limit', 'totalLine'), row('Average limit', 'avgLine')] : []),
    ...(rate ? [row('Interest revenue a year', 'revenue')] : []), ...(risk ? [row(`Expected loss${given}`, 'expectedLoss')] : []), ...(rate && risk ? [row('Profit', 'profit')] : []),
    ...(rate && some('noRate') ? [row('Approved, not counted in revenue', 'noRate')] : []), ...(risk && some('noRisk') ? [row('Approved, not counted in expected loss', 'noRisk')] : []),
    ...((run.summary?.limits || []) as any[]).map(l => ({ label: `Broke limit "${l.name}"`, cells: vs.flatMap((v, i) => { const n = (x: any) => x.limits?.[l.id] || 0; return i ? [n0(n(v)), diff(n(vs[0]), n(v))] : [n0(n(v))]; }) })), ...(some('turned') ? [row('Changed by a limit', 'turned')] : []),
  ] };
}
