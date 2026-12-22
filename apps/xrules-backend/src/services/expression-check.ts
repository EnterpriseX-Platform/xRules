// Formulas and conditions are read by our own reader (sandbox-expr.ts), which knows less than JavaScript does. This looks
// through what is saved for texts that worked as JavaScript and are not read any more, so they are found and rewritten
// before a decision meets them. Reads only; told in the log at the start and at GET /admin/expressions.
import { prisma } from '../config/database.js';
import { noLongerRead } from './sandbox.service.js';

export type Unreadable = { kind: 'flow' | 'flow version' | 'rule' | 'rule version'; id: string; field: string; text: string; why: string };
const FIELDS = new Set(['expression', 'expr', 'when', 'where', 'condition']);

/** Every expression in a flow, by the field it is in; derived fields and keys of data flows too. */
export function inGraph(graph: any): { field: string; text: string }[] {
  const out: { field: string; text: string }[] = [];
  const visit = (o: any, at: string) => {
    if (!o || typeof o !== 'object') return;
    for (const [k, v] of Object.entries<any>(o)) {
      if (typeof v === 'string') { if (v.trim() && (FIELDS.has(k) || /\.(fields|key)$/.test(at))) out.push({ field: `${at}.${k}`.slice(1), text: v }); } else visit(v, `${at}.${k}`);
    }
  };
  visit(graph, ''); return out;
}
const inRule = (d: any) => (!Array.isArray(d?.lines) && (d?.source ?? d?.expression) ? [{ field: 'formula', text: String(d.source ?? d.expression) }] : []);

export async function unreadable(): Promise<Unreadable[]> {
  const out: Unreadable[] = [];
  const all = async (kind: Unreadable['kind'], page: (after?: string) => Promise<any[]>, texts: (row: any) => { field: string; text: string }[]) => {
    for (let after: string | undefined; ;) {
      const rows = await page(after); if (!rows.length) return; after = rows[rows.length - 1].id;
      for (const row of rows) for (const t of texts(row)) { const why = noLongerRead(t.text); if (why) out.push({ kind, id: row.id, field: t.field, text: t.text.slice(0, 200), why }); }
      await new Promise(ok => setImmediate(ok));   // calls are answered in between
    }
  };
  const some = (after?: string) => ({ take: 100, orderBy: { id: 'asc' as const }, ...(after && { cursor: { id: after }, skip: 1 }) });
  await all('flow', a => prisma.flow.findMany({ ...some(a), select: { id: true, graph: true } }), r => inGraph(r.graph));
  await all('flow version', a => prisma.flowVersion.findMany({ ...some(a), select: { id: true, graph: true } }), r => inGraph(r.graph));
  await all('rule', a => prisma.rule.findMany({ ...some(a), where: { type: 'FORMULA' }, select: { id: true, definition: true } }), r => inRule(r.definition));
  await all('rule version', a => prisma.ruleVersion.findMany({ ...some(a), where: { rule: { type: 'FORMULA' } }, select: { id: true, definition: true } }), r => inRule(r.definition));
  return out;
}
export async function report() {
  const xs = await unreadable();
  for (const x of xs.slice(0, 200)) console.warn(`[expressions] ${x.kind} ${x.id}, ${x.field}: not allowed any more (${x.why})`);
  if (xs.length) console.warn(`[expressions] ${xs.length} saved expressions must be rewritten: GET /admin/expressions`);
}
