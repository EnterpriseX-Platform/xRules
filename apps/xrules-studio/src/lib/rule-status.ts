// How a product's cases stand for one rule, and the state of a rule in a list of rules.
import { liveVersion } from './rule-page';
import { appliedIn, brokenLines, isFailing } from './product-test';

export type RuleCases = { fail: number; total: number; /** the line that stops every case, when it is in this rule */ broken?: number };
/** Per rule: the cases it had a part in, of the product and of its own, and how many of them fail. */
export function casesByRule(ds: any[], cases: any[]): Map<string, RuleCases> {
  const ran = cases.filter(c => !c?._removed && (isFailing(c) || c?.lastStatus === 'PASS')); const stops = brokenLines(ran);
  return new Map(ds.map(d => {
    const mine = ran.filter(c => appliedIn(c, d.id)); const stop = stops.find(e => e.ruleId === d.id);
    return [d.id, { fail: mine.filter(isFailing).length + (d.tests?.fail || 0), total: mine.length + (d.tests?.total || 0), ...(stop && { broken: stop.line ?? 0 }) }] as [string, RuleCases];
  }));
}
export const fails = (c?: RuleCases) => !!c && (c.fail > 0 || c.broken !== undefined);
/** Failing cases no rule had a part in: nothing in the list of failing rules shows them. */
export const failingNowhere = (ds: any[], cases: any[]): number => cases.filter(c => !c?._removed && isFailing(c) && !ds.some(d => appliedIn(c, d.id)) && !brokenLines([c]).length).length;

/** now: what is approved and what callers get, from the product's journey; live 0 = an older version whose number is not known. */
export function listState(d: any, now?: { approved: number | null; live: number | null }): { tone: 'pass' | 'attn' | 'draft'; words: string } {
  const live = now?.live == null ? '' : now.live ? `live v${now.live}` : 'older one live'; const also = live && `, ${live}`;
  if (String(d?.status).toLowerCase() === 'archived') return { tone: 'draft', words: 'Archived' };
  if (String(d?.reviewState || '').toUpperCase() === 'PENDING') return { tone: 'attn', words: `In approval${also}` };
  if (String(d?.status).toLowerCase() !== 'published') return { tone: 'draft', words: `Draft${also}` };
  const v = now?.approved ?? d.version; const words = `Approved${v ? ` v${v}` : ''}`;
  if (!now) return { tone: 'draft', words };
  return now.live !== null && now.live === v ? { tone: 'pass', words: `Live v${v}` } : { tone: 'attn', words: `${words}, ${live || 'not live'}` };
}

type Now = { approved: number | null; live: number | null };
/** Said in the head of a rule. now: from the journey of its product; without it (a shared rule) only what is approved is known, not what callers get. */
export function headState(d: any, versions: any[], now?: Now, production = false): { tone: 'pass' | 'attn' | 'draft'; words: string } {
  const approved = now?.approved ?? liveVersion(versions); const runs = !!now && now.live !== null; const part = approved ? `, v${approved} approved` : '';
  if (production) return { tone: 'draft', words: `Read-only in production${now ? runs ? `, ${now.live ? `live v${now.live}` : 'older one live'}` : ', not live' : part}` };
  if (String(d?.status).toLowerCase() === 'published' || runs) return listState({ status: d?.status, version: d?.version }, now);
  return { tone: 'draft', words: `Draft${part ? `${part}${now ? ', not live' : ''}` : ', not approved yet'}` };
}
/** One line of the versions: an approved version that callers do not get may never have been live, so no more is said of it. */
export function versionState(v: { version: number; status?: string }, live?: number | null): { tone: 'pass' | 'draft'; words: string } {
  const st = String(v.status || '').toLowerCase(); if (st !== 'published') return { tone: 'draft', words: st.replace(/^./, c => c.toUpperCase()) };
  return live && Number(v.version) === live ? { tone: 'pass', words: 'Live' } : { tone: 'draft', words: 'Approved' };
}

/** How far to move an item so that it passes the next one the list shows: an archived rule keeps its place but is not shown. */
export function stepOver(items: string[], shown: (id: string) => boolean, id: string, by: -1 | 1): number {
  const at = items.indexOf(id); if (at < 0) return 0;
  for (let i = at + by; i >= 0 && i < items.length; i += by) if (shown(items[i])) return i - at;
  return 0;
}
