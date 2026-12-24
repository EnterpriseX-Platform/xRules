// What a run over past rows says once it is known who turned bad: KS and Gini of the score, and the bad rate of what was approved beside the
// one that was expected (Monitoring, expected bad rates). The rows bring the outcome themselves, in a column that is found by its name.
import { prisma } from '../config/database.js';
import { answer, badField, flatten, inputOf, num, outcomeWord, scoreOf } from './drift.js';
import { goodBad, type GoodBad, type Known } from './ranking.js';

/** expected: the bad rate that was expected of the approved cases; gap: how far the run is above it. */
export type RunStats = GoodBad & { badField: string; scoreField: string | null; expected: number | null; gap: number | null };
const APPROVED = /^(approve|approved|accept|accepted|pass)$/i;
const less = (a: number | null, b: number | null) => (a === null || b === null ? null : Math.round((a - b) * 1e6) / 1e6);
/** The fields somebody named when the run was started (source.stats); a blank one is looked for. */
const named = (v: any) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null);

/** Takes the rows of a run page by page and keeps three small values of each. reads: does it need the data of the next page. */
export async function countingOf(run: { targetType: string; targetId: string; source: any }) {
  // read as it is: no profile is made here, and a run is no decision that should start one
  const p = run.targetType === 'topic' ? await prisma.decisionMonitorProfile.findUnique({ where: { topicId: run.targetId }, select: { scoreField: true, approveOutcomes: true, expectedBad: true } }) : null;
  const words = (p?.approveOutcomes ?? []).map(x => x.trim().toLowerCase()).filter(Boolean); const yes = (o: string) => (words.length ? words.includes(o.trim().toLowerCase()) : APPROVED.test(o.trim()));
  const asked = named(run.source?.stats?.bad), scoreField = named(run.source?.stats?.score) ?? p?.scoreField ?? null; let field = asked, first = true; const known: Known[] = [];
  return {
    reads: () => first || !!field,
    /** Rows that ended with an error are not handed over: they have no answer to hold against the outcome. */
    add(rows: { input?: any; output: any }[]) {
      if (first) { first = false; field ??= badField(rows.map(r => flatten(inputOf(r.input)))); } if (!field) return;
      for (const r of rows) {
        const bad = outcomeWord(flatten(inputOf(r.input))[field] ?? ''); if (bad === null) continue;   // blank, or a word nobody knows: how it turned out is not known
        const o = answer(r.output).outcome; known.push({ bad, approved: o === null ? null : yes(o), score: scoreField ? num(scoreOf(scoreField, r.input, r.output)) : null });
      }
    },
    done(): RunStats | null {
      if (!field || !known.length) return null; const g = goodBad(known), said = (p?.expectedBad as any)?.overall, expected = typeof said === 'number' ? said : null;
      return { badField: field, scoreField, ...g, expected, gap: less(g.badRateApproved, expected) };
    },
  };
}

/** Two runs beside each other; null unless both know how their rows turned out. badRateGap: how far the bad rate of the approved moved. */
export function statsBeside(now: any, before: any): { now: RunStats; before: RunStats; badRateGap: number | null } | null {
  const a: RunStats | undefined = now?.stats, b: RunStats | undefined = before?.stats; return a && b ? { now: a, before: b, badRateGap: less(a.badRateApproved, b.badRateApproved) } : null;
}
