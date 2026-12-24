// Why a test case fails, for the person who asks: the parts that are others since it passed (case-cause.ts) with their names of now, and
// who changed each of them and when, from the audit trail. The result keeps ids and marks only, so what somebody may not open has no name
// here, and no person and no time; those are for people who may read the change history of its project.
import { prisma } from '../config/database.js';
import type { AuthUser } from '../middleware/auth.js';
import { assertProjectAccess, assertView } from '../services/_access.js';
import { assertCapable } from '../services/access.service.js';
import { mayViewIds } from '../services/view.js';
import { NotFoundError } from '../utils/errors.js';
import { causeOf, type Changed, type LastPass } from './case-cause.js';
import { partOf, type Kept } from './case-parts.js';
import { dayIn, zoneOf } from './decision-day.js';
import { openTo } from './decision-cases.js';
import { markOf } from './ran-on.js';
import { canOpen } from './scope.js';
import { expsOf, passesWith } from './testing.js';

/** The entry of the change history: of an item, or of the project where one import changed many. more: how many changes there were before it, since the case passed. */
export type Change = { action: string; by: string | null; at: Date; projectId: string; item: string; entry: string; more: number };
/** hidden: the person may not open it, so it has no name. startsAt: a limit whose first day came in between. */
export type Item = { kind: Changed['kind']; how: Changed['how']; aspect?: string; names?: string[]; from?: string; to?: string; name?: string | null; hidden?: true; startsAt?: string; change?: Change };
export type Why = { since: string; certain: boolean; items: Item[]; /** left out of a long list */ more: number };

const SHOWN = 10;
/** Where a part is kept: its table and the field that says which one it is, its name, its part of an import file with its key there, and the changes that can make it another one. */
type Table = { table: string; at: string; name: (r: any) => string; file?: string; keys?: (r: any) => any[]; acts: string[] };
const TABLES: Partial<Record<Changed['kind'], Table>> = {
  rule: { table: 'rule', at: 'id', name: r => r.name, file: 'rules', keys: r => [r.slug], acts: ['rule.create', 'rule.update', 'rule.restore_version', 'rule.discard_draft', 'rule.restore', 'rule.delete', 'library.use', 'library.link', 'library.line', 'library.take', 'library.move', 'scorecard.create', 'split.approved'] },
  flow: { table: 'flow', at: 'id', name: r => r.name, file: 'flows', keys: r => [r.slug], acts: ['flow.create', 'flow.update', 'flow.publish', 'flow.restore', 'flow.archive', 'flow.delete'] },
  product: { table: 'topic', at: 'id', name: r => r.product || r.name, file: 'topics', keys: r => [r.name, r.product], acts: ['product.create', 'product.steps', 'product.update', 'product.assign'] },
  setting: { table: 'productSetting', at: 'name', name: r => r.name, file: 'productSettings', keys: r => [r.name], acts: ['setting.create', 'setting.update', 'setting.remove', 'setting.restore'] },
  word: { table: 'vocabularyTerm', at: 'path', name: r => r.term || r.path, file: 'words', keys: r => [r.term], acts: ['word.create', 'word.update', 'word.remove'] },
  list: { table: 'valueSet', at: 'id', name: r => r.name, file: 'valueSets', keys: r => [r.name], acts: ['list.create', 'list.update', 'list.remove', 'list.restore'] },
  reason: { table: 'reasonCode', at: 'code', name: r => r.code, file: 'reasonCodes', keys: r => [r.code], acts: ['reason.create', 'reason.update', 'reason.remove'] },
  model: { table: 'model', at: 'id', name: r => r.name, acts: ['model.create', 'model.update', 'model.publish', 'model.input_map', 'model.delete'] },
  dataset: { table: 'dataset', at: 'id', name: r => r.name, acts: ['dataset.create', 'dataset.update', 'dataset.delete', 'dataset.clean'] },
  limit: { table: 'decisionLimit', at: 'id', name: r => r.live?.name || r.draft?.name || '', acts: ['limit.live', 'limit.end', 'limit.remove'] },
};
TABLES.lines = { ...TABLES.rule!, acts: [] };   // a day came: nobody changed anything
const WIDE = ['bundle.import', 'reason.import', 'word.import', 'word.create', 'live_param.apply'], CASE_EDITS = ['case.update', 'case.import', 'case.from_decisions'];
/** Fields of a rule or a flow that no run reads. An update that names only these is no reason. */
const ASIDE = new Set(['name', 'description', 'tags', 'folderId', 'reviewState', 'version', 'locked', 'position', 'updatedAt']);

/** The rows of these parts, removed ones too: a name that was given twice is of the one that is there now. */
async function rowsOf(items: Changed[]): Promise<Map<Changed, any>> {
  const out = new Map<Changed, any>(); const kinds = new Set(items.map(x => x.kind).filter(k => TABLES[k]));
  for (const kind of kinds) {
    const t = TABLES[kind]!, mine = items.filter(x => x.kind === kind);
    const rows: any[] = await (prisma as any)[t.table].findMany({ where: { [t.at]: { in: mine.map(x => x.id) }, ...(t.at !== 'id' && { projectId: { in: [...new Set(mine.map(x => x.projectId))] } }) } });
    for (const x of mine) { const hits = rows.filter(r => r[t.at] === x.id && (t.at === 'id' || r.projectId === x.projectId)); const row = hits.find(r => !r.deletedAt) ?? hits[0]; if (row) out.set(x, { ...row, ids: hits.map(r => r.id) }); }
  }
  return out;
}
/** Is this right there? A refusal is a no, any other error is one. */
const allowed = async (ask: Promise<unknown>): Promise<boolean> => ask.then(() => true, (e: any) => { if ([403, 404].includes(e?.statusCode)) return false; throw e; });
const each = async <T>(ids: string[], ask: (id: string) => Promise<T>) => new Map(await Promise.all([...new Set(ids)].map(async id => [id, await ask(id)] as const)));

/** Which of these may the person open? The project, and the item where a team can be kept out of one. */
async function openItems(items: Changed[], rows: Map<Changed, any>, user: AuthUser): Promise<(x: Changed) => boolean> {
  const at = (x: Changed) => String(rows.get(x)?.projectId ?? x.projectId ?? ''), ofKind = (...kinds: string[]) => items.filter(x => kinds.includes(x.kind));
  const projects = await each(items.map(at).filter(Boolean), id => canOpen(id, user.userId)), models = await each(ofKind('model').map(at).filter(Boolean), id => allowed(assertView(id, user, 'models'))), wide = await each(ofKind('limit').filter(x => !rows.get(x)?.topicId).map(at).filter(Boolean), id => allowed(assertView(id, user, 'products')));
  const [rule, flow, topic, dataset] = await Promise.all([mayViewIds('rule', ofKind('rule', 'lines').map(x => x.id), user), mayViewIds('flow', ofKind('flow').map(x => x.id), user), mayViewIds('topic', [...ofKind('product').map(x => x.id), ...ofKind('limit').map(x => rows.get(x)?.topicId)], user), mayViewIds('dataset', ofKind('dataset').map(x => x.id), user)]);
  return x => {
    if (!at(x)) return true; if (!projects.get(at(x))) return false; const id = String(x.id);
    switch (x.kind) {
      case 'rule': case 'lines': return rule(id); case 'flow': return flow(id); case 'product': return topic(id); case 'dataset': return dataset(id); case 'model': return !!models.get(at(x));
      case 'limit': { const t = rows.get(x)?.topicId; return t ? topic(t) : !!wide.get(at(x)); }
      default: return true;
    }
  };
}

/** What changes another side of the item: a draft of a flow for its published copy, the order of the steps for the settings of a product. */
const otherSide = (x: Changed): string[] => (x.kind === 'flow' ? (x.live ? ['flow.update'] : ['flow.publish']) : x.kind === 'product' && x.aspect ? (x.aspect === 'steps' ? ['product.update'] : ['product.steps', 'product.assign']) : []);
/** Is this entry a change of this part? */
function changes(a: any, x: Changed, row: any, ids: string[]): boolean {
  const t = TABLES[x.kind], d: any = a.details || {}, list = (v: any): any[] => (Array.isArray(v) ? v : []);
  if (x.kind === 'reasons') return String(a.action).startsWith('reason.') && d.projectId === x.projectId;
  if (!t || !t.acts.length) return false;
  if (ids.includes(a.resourceId)) {
    if (!t.acts.includes(a.action) || otherSide(x).includes(a.action)) return false;
    const fields = [...list(d.fields), ...list(d.changed)]; if (/^(rule|flow)\.update$/.test(a.action) && fields.length && fields.every(f => ASIDE.has(String(f)))) return false;
    // a setting has a value for each product: the one of another product is no reason
    const products = list(d.changes).map(c => c?.product).filter(Boolean); return !(x.kind === 'setting' && products.length && x.products?.length && x.products.every(p => p) && !x.products.some(p => products.includes(p)));
  }
  if (!row) return false; if (x.kind === 'list' && a.action === 'word.value_add') return d.projectId === row.projectId && d.list === row.name;
  if (a.resourceId !== row.projectId) return false; const said = (k: string) => (k ? t.keys!(row).filter(Boolean).includes(k) : false);
  switch (a.action) {
    case 'bundle.import': return !!t.file && list(d.items).some(i => String(i).startsWith(`${t.file}:`) && said(String(i).slice(t.file!.length + 1)));
    case 'reason.import': return x.kind === 'reason' && list(d.changes).some(c => said(String(c?.code ?? '')));
    case 'word.import': return x.kind === 'word' && list(d.words).some(w => said(String(w)));
    case 'word.create': return x.kind === 'word' && String(d.name ?? '').split(', ').includes(String(row.path));
    case 'live_param.apply': return x.kind === 'setting' && list(d.changes).some(c => (ids.includes(c?.settingId) || c?.name === row.name) && (!c?.product || !x.products?.length || x.products.includes('') || x.products.includes(c.product)));
    default: return false;
  }
}

/** The last change of each part between two moments, for a person who may read the change history of its project. */
async function whoChanged(c: any, items: Changed[], rows: Map<Changed, any>, from: string, to: string, user: AuthUser): Promise<Map<Changed, Change>> {
  const out = new Map<Changed, Change>(); const at = (x: Changed) => String(rows.get(x)?.projectId ?? x.projectId ?? c.projectId), target = String(c.targetId || c.ruleId || c.projectId);
  const home = await prisma.project.findMany({ where: { id: { in: [...new Set(items.map(at))] } }, select: { id: true, workspaceId: true } });
  const reads = await each(home.map(p => p.id), id => allowed(assertView(id, user, 'audit').then(p => assertCapable(user, 'view_audit', { area: 'audit', workspaceId: p.workspaceId, projectId: p.id }))));
  const mine = items.filter(x => reads.get(at(x))); if (!mine.length) return out;
  const idsOf = (x: Changed): string[] => (rows.get(x) ? [...rows.get(x).ids, ...(x.kind === 'rule' && rows.get(x).libraryRef?.itemId ? [String(rows.get(x).libraryRef.itemId)] : [])] : TABLES[x.kind]?.at === 'id' ? [String(x.id)] : []);
  const of = [...new Set([...mine.flatMap(idsOf), target])], projects = [...new Set(mine.map(at))];
  const log = await prisma.auditLog.findMany({
    where: { workspaceId: { in: [...new Set(home.map(p => p.workspaceId))] }, createdAt: { gte: new Date(from), lte: new Date(to) }, OR: [{ resourceId: { in: of } }, { resourceId: { in: projects }, action: { in: WIDE } },
      ...(mine.some(x => x.kind === 'list') ? [{ action: 'word.value_add' }] : []), ...(mine.some(x => x.kind === 'reasons') ? [{ resource: 'reason' }] : [])] },
    orderBy: { createdAt: 'desc' }, take: 1000, include: { user: { select: { email: true, name: true } } } });
  for (const x of mine) {
    const edited = x.kind === 'input' || x.kind === 'expected'; let hits: any[];
    if (edited) {
      const edits = log.filter(a => a.resourceId === target && CASE_EDITS.includes(a.action)), d = (a: any): any => a.details || {}; hits = edits.filter(a => Array.isArray(d(a).cases) && d(a).cases.includes(c.name));
      if (!hits.length) hits = edits.filter(a => a.action === 'case.import' && d(a).updated > 0);   // an import does not say which ones
    } else { const ids = idsOf(x); hits = log.filter(a => changes(a, x, rows.get(x), ids)); }
    // a shared rule can lie in another project, with a change history of its own
    const homeOf = (a: any) => String(a.details?.projectId ?? at(x)); hits = hits.filter(a => reads.get(homeOf(a)));
    const a = hits[0]; if (a) out.set(x, { action: a.action, by: a.user?.email || a.user?.name || null, at: a.createdAt, projectId: homeOf(a), item: a.resourceId, entry: a.id, more: hits.length - 1 });
  }
  return out;
}

/** Did all that a result ran on stay as its parts say until it was there? A run of many reads the content once, before its first case: what was edited, or a day that
 *  began, before this case had its turn is in its answer and not in its parts. */
async function stoodStill(projectId: string, ran: { at: string; parts?: Kept }): Promise<boolean> {
  if (!ran.parts) return false; const from = new Date(ran.parts.from), to = new Date(ran.at), zone = await zoneOf(projectId); if (+dayIn(zone, from) !== +dayIn(zone, to)) return false;
  const parts = Object.keys(ran.parts.marks).map(partOf), projects = [...new Set([projectId, ...parts.map(p => p.projectId)].filter(Boolean))], ids = [...new Set(parts.map(p => p.id).filter(Boolean))];
  const home = await prisma.project.findMany({ where: { id: { in: projects } }, select: { workspaceId: true } });
  return !(await prisma.auditLog.count({ where: { workspaceId: { in: [...new Set(home.map(p => p.workspaceId))] }, createdAt: { gt: from, lt: to }, NOT: [{ action: { startsWith: 'case.' } }, { action: { contains: '.cases' } }],
    OR: [{ resourceId: { in: ids } }, { resourceId: { in: projects }, action: { in: WIDE } }, { resource: { in: ['setting', 'word', 'list', 'reason', 'limit'] } }] } }));
}

/** Why this case fails: null when it does not, when it never passed since that is kept, or when it holds a recorded decision the person may not read. */
export async function whyFails(id: string, user: AuthUser): Promise<{ cause: Why | null }> {
  const c: any = await prisma.testCase.findUnique({ where: { id } }); if (!c?.projectId || c.deletedAt) throw new NotFoundError('Test case');
  await assertProjectAccess(c.projectId, user);
  const was = c.lastPass as LastPass | null, now = c.lastResult as any; if (!['FAIL', 'ERROR'].includes(String(c.lastStatus)) || !was || !now || !(await openTo([c], user))(c)) return { cause: null };
  const exps = expsOf(c), checks: any[] = now.checks || [], late = exps.some((e, i) => e.kind === 'max_ms' && checks[i]?.ok === false), broke = checks.slice(exps.length).some(k => !k.ok), parts = now.parts as Kept | undefined;
  const cause = causeOf(was, { input: markOf(c.input ?? null), expectations: exps, parts, app: now.app, exact: c.lastStatus === 'FAIL' && !late && !broke }, passesWith(c, was.expectations || [])); if (!cause) return { cause: null };
  // only other expected values: judged on the answer itself, whatever was edited while it ran
  const certain = cause.certain && (cause.items.every(x => x.kind === 'expected') || (await stoodStill(c.projectId, was) && await stoodStill(c.projectId, now)));
  const shown = cause.items.slice(0, SHOWN), rows = await rowsOf(shown), open = await openItems(shown, rows, user), seen = shown.filter(open);
  const who = await whoChanged(c, seen, rows, was.parts?.from ?? was.at, now.at, user);
  const items = shown.map((x): Item => {
    const { projectId: _project, id, products: _products, live: _live, ...said } = x; if (!open(x)) { const { names: _names, ...bare } = said; return { ...bare, hidden: true }; }
    const row = rows.get(x), change = who.get(x), starts = x.kind === 'limit' && !change && row?.live?.startsAt; const between = starts && +new Date(starts) >= +new Date(was.at) && +new Date(starts) <= +new Date(now.at);
    const name = row ? TABLES[x.kind]!.name(row) : ['setting', 'word', 'reason', 'missing'].includes(x.kind) ? id : null;
    return { ...said, ...(id && { name }), ...(between && { startsAt: String(starts) }), ...(change && { change }) };
  });
  return { cause: { since: cause.since, certain, items, more: cause.items.length - shown.length } };
}
