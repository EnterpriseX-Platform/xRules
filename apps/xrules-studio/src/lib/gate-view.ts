// Ready to go live?: the checks as a list of work. What fails first, by the team that owns it; what passes is folded.
export interface GateLine { ok: boolean; name: string; detail?: string }
export interface GateCheck { key: string; artifact: string; artifactType: string; artifactName?: string; team: string; suite: string; blocking: boolean; ok: boolean; lines: GateLine[]; reused?: boolean }

/** Failing checks grouped by team: my teams first, then the organization's order, then teams it no longer lists. Blocking ones first in each. */
export function toFix(checks: GateCheck[], mine: string[], order: string[]): { team: string; mine: boolean; checks: GateCheck[] }[] {
  const by = new Map<string, GateCheck[]>();
  for (const c of checks) if (!c.ok) by.set(c.team, [...(by.get(c.team) || []), c]);
  const place = (t: string) => { const i = order.indexOf(t); return (mine.includes(t) ? 0 : 1000) + (i < 0 ? 999 : i); };
  return Array.from(by.keys()).sort((a, b) => place(a) - place(b) || a.localeCompare(b))
    .map(team => ({ team, mine: mine.includes(team), checks: [...by.get(team)!].sort((a, b) => Number(b.blocking) - Number(a.blocking)) }));
}
/** All checks are of one rule, scorecard or API: its name on every row says nothing. */
export const oneItem = (checks: GateCheck[]): boolean => new Set(checks.map(c => c.artifact)).size < 2;
/** What is wrong, in one line: the first failing line and how many more. */
export function wrongIn(c: GateCheck): string {
  const bad = c.lines.filter(l => !l.ok); if (!bad.length) return '';
  return `${bad[0].name}${bad.length > 1 ? `, and ${bad.length - 1} more` : ''}`;
}
/** Teams with checks, in the organization's order; a team it no longer lists comes last, so none of its checks is out of reach. */
export const teamsIn = (checks: GateCheck[], order: string[]) => { const all = Array.from(new Set(checks.map(c => c.team))); return [...order.filter(t => all.includes(t)), ...all.filter(t => !order.includes(t))]; };

export type Verdict = { tone: 'pass' | 'attn' | 'fail' | 'draft'; text: string };
export function verdictOf(g?: { lastRun?: unknown; ready?: boolean; stale?: boolean; blockingFailed?: number; running?: boolean } | null): Verdict | null {
  if (!g) return null;
  if (g.running) return { tone: 'attn', text: 'Checking' };
  if (!g.lastRun) return { tone: 'draft', text: 'Not checked yet' };
  if (!g.ready) return { tone: 'fail', text: `${g.blockingFailed || 0} to fix` };
  return g.stale ? { tone: 'attn', text: 'Changed since checked' } : { tone: 'pass', text: 'Ready' };
}
