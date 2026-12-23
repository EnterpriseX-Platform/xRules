// What the address of a rule page shows (tab, Details, case, line, versions) and the one state in its head.
export type RuleTab = 'definition' | 'test' | 'versions';
export type DetailsPart = 'about' | 'api' | 'schemas' | 'settings';
const PARTS: DetailsPart[] = ['about', 'api', 'schemas', 'settings'];

/** The part of the address after the rule, or ?tab=. API, Schemas and Settings were tabs once: those addresses open Details there. */
export function ruleView(seg?: string | null, details?: string | null): { tab: RuleTab; details: DetailsPart | null } {
  const s = String(seg || '').toLowerCase(); const part = (x: string) => (PARTS as string[]).includes(x) ? x as DetailsPart : null;
  const tab: RuleTab = ['test', 'tests', 'simulate'].includes(s) ? 'test' : ['versions', 'history', 'compare'].includes(s) ? 'versions' : 'definition';
  return { tab, details: details ? part(String(details).toLowerCase()) || 'about' : s === 'details' ? 'about' : part(s) };
}

/** Which of the address' values still mean something on a tab: the line belongs to the editor, from/to to the versions. */
const KEEP: Record<RuleTab, string[]> = { definition: ['case', 'line'], test: ['case'], versions: ['case', 'from', 'to'] };
/** The address of a rule page: the tab asked for, what is still open on it, and `set` on top (null takes a value out). */
export function ruleHref(base: string, tab: RuleTab, now: { get(k: string): string | null } | null | undefined, set: Record<string, string | number | null> = {}): string {
  const p = new URLSearchParams();
  for (const k of KEEP[tab]) { const v = now?.get(k); if (v) p.set(k, v); }
  for (const [k, v] of Object.entries(set)) { if (v === null || v === '') p.delete(k); else p.set(k, String(v)); }
  const q = p.toString();
  return `${base}${tab === 'definition' ? '' : tab === 'test' ? '/tests' : '/versions'}${q ? `?${q}` : ''}`;
}

export type RuleState = { tone: 'pass' | 'attn' | 'draft'; words: string; /** followed by what is approved and what callers get (headState) */ live: boolean };
/** One state: what stops the rule or who it waits for first, else draft or live. */
export function ruleState(r: { status?: string | null; reviewState?: string | null; locked?: boolean; type?: string | null }, signedOff?: boolean): RuleState {
  const st = String(r.status || '').toLowerCase(), rv = String(r.reviewState || '').toUpperCase();
  // scorecards and model calls: Validation signs off before the approver decides
  if (rv === 'PENDING') return { tone: 'attn', words: `Waiting for ${/SCORECARD|MODEL/.test(String(r.type || '').toUpperCase()) && !signedOff ? 'validation' : 'approval'}`, live: false };
  if (st === 'archived') return { tone: 'draft', words: 'Archived', live: false };
  if (r.locked) return { tone: 'attn', words: 'Locked', live: true };
  if (st === 'published') return { tone: 'pass', words: '', live: true };
  if (rv === 'REJECTED') return { tone: 'attn', words: 'Sent back', live: true };
  return { tone: 'draft', words: '', live: true };                              // an approval goes live at once: one left on a draft is about the version before it
}

type Version = { version: number; status?: string; definition?: any };
/** The newest approved version: a draft that is thrown away goes back to it. What callers get is with the product's journey. */
export const liveVersion = (vs: Version[]) => Math.max(0, ...vs.filter(v => String(v.status).toLowerCase() === 'published').map(v => Number(v.version)));
/** The version to compare one with when nobody chose: the approved one for a draft, else the last one before it whose content differs. */
export function compareWith(v: number, vs: Version[], draft?: number): number | null {
  const live = liveVersion(vs); if (v === draft && live && live !== v) return live;
  const older = vs.filter(x => Number(x.version) < v).sort((a, b) => b.version - a.version); const me = vs.find(x => Number(x.version) === v);
  const key = (x?: Version) => JSON.stringify(x?.definition ?? null);
  return (me?.definition !== undefined ? older.find(x => key(x) !== key(me)) : undefined)?.version ?? older[0]?.version ?? null;
}
