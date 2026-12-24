// Scorecard sub-results of live product decisions: each served decision that ran a library scorecard stores the
// scorecard's own answer (score, band, reasons) as an execution of the scorecard item (targetType 'scorecard').
// The model validation report reads these for performance, stability (PSI) and version use.
import { prisma } from '../config/database.js';
import { PROGRAM_VERSION } from '../utils/version.js';

const cache = new Map<string, { at: number; map: Map<string, { itemId: string; version: number | null }> }>();

/** Product rule id → scorecard item (only rules that reference a library scorecard), cached a minute per topic. */
async function scorecardRefs(topicId: string) {
  const c = cache.get(topicId);
  if (c && Date.now() - c.at < 60_000) return c.map;
  const rules = await prisma.rule.findMany({ where: { topicId } as any, select: { id: true, libraryRef: true } as any }) as any[];
  const itemIds = [...new Set(rules.map(r => r.libraryRef?.itemId).filter(Boolean))] as string[];
  const items = itemIds.length ? await prisma.rule.findMany({ where: { id: { in: itemIds } }, select: { id: true, outputSchema: true } }) : [];
  const cards = new Set(items.filter((i: any) => i.outputSchema?.['x-contract']).map(i => i.id));
  const map = new Map<string, { itemId: string; version: number | null }>();
  for (const r of rules) if (cards.has(r.libraryRef?.itemId)) map.set(r.id, { itemId: r.libraryRef.itemId, version: r.libraryRef.version ?? null });
  cache.set(topicId, { at: Date.now(), map });
  return map;
}

export async function recordScorecards(topicId: string, trace: any[], release?: string | null) {
  const refs = await scorecardRefs(topicId);
  if (!refs.size) return 0;
  const rows = (trace || []).filter(t => refs.has(t.id) && t.output && !t.error).map(t => {
    const ref = refs.get(t.id)!;
    return { ruleId: ref.itemId, ruleVersion: typeof ref.version === 'number' ? ref.version : null, input: {}, output: t.output, status: 'SUCCESS' as const,
      targetType: 'scorecard', lineage: { topicId, productRuleId: t.id, release: release ?? null }, environment: process.env.XRULES_ENV || null, programVersion: PROGRAM_VERSION };
  });
  if (rows.length) await prisma.execution.createMany({ data: rows as any });
  return rows.length;
}
