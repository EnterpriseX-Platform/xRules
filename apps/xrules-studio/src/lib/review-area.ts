// Which area (and product) a request is decided in: the same mapping as the API (services/access.service areaOf),
// so a button never shows for a right the server would refuse.
import { flowArea, ruleArea, type Act, type Area, type Where } from './perms';

export interface RequestLike { targetType: string; targetId: string; projectId?: string; snapshot?: any }
/** What the request is about, as far as it was loaded: the rule or flow itself and the product it belongs to. */
export interface RequestItem { type?: string | null; kind?: string | null; topicId?: string | null; tags?: string[] | null; topic?: { id?: string; product?: string | null } | null }

/** The product of a rule or a flow, as the item itself says it (`topicProduct`): the product need not be open to the person. */
export const inProduct = (item?: { topicId?: string | null; topicProduct?: string | null } | null) => (item?.topicId ? { id: item.topicId, product: item.topicProduct ?? null } : undefined);

type Can = (area: Area, action?: Act, at?: Where) => boolean;
type InProduct = { id?: string; topicId?: string | null; topicProduct?: string | null; tags?: string[] | null; type?: string | null };
/** What a person may do on the page of a rule. The rule names its product: a scorecard may be changed by people who cannot open that product. */
export function ruleRights(rule: InProduct | null | undefined, can: Can) {
  const product = { product: rule?.topicProduct, topicId: rule?.topicId || undefined }; const mine = !!rule?.topicId;
  const at = { ...product, ruleId: rule?.id, tags: rule?.tags || [] }; const area = ruleArea(rule || {});
  return { mayOpen: mine && can('products', 'view', product), mayEdit: !!rule && can(area, 'edit', at), maySubmit: !!rule && can(area, 'submit', at),
    // the cases of the product are the product's, also on the page of a scorecard
    mayCases: mine && can('products', 'edit', product) };
}

const UNIT_AREA: Record<string, Area> = { product: 'products', scorecard: 'models', model: 'models', shared_rule: 'shared_rules', api_rule: 'products', integration: 'integration' };
const AREAS: string[] = ['models', 'shared_rules', 'products', 'data', 'integration', 'release', 'live_params', 'audit'];

/** One entry per place the right is needed (a live setting of two products needs both). */
export function requestAreas(r: RequestLike, item?: RequestItem | null): { area: Area; at: Where }[] {
  const t = r.targetType; const s = r.snapshot || {}; const base: Where = { projectId: r.projectId };
  const product = item?.topic?.product ?? null; const topicId = item?.topicId || item?.topic?.id || undefined; const tags = item?.tags || [];
  if (t.startsWith('unit_')) {
    const unit = String(s.unit || '');
    return [{ area: AREAS.includes(s.area) ? s.area : UNIT_AREA[unit.split(':')[0]] || 'products', at: { ...base, product: unit.startsWith('product:') ? unit.slice(8) : null } }];
  }
  if (t === 'rule' || t === 'split_change') return [{ area: ruleArea({ type: item?.type ?? s.type, topicId }), at: { ...base, product, topicId, ruleId: r.targetId, tags } }];
  if (t === 'topic' || t === 'experiment') return [{ area: 'products', at: { ...base, product, topicId: t === 'topic' ? r.targetId : topicId } }];
  if (t === 'decision_flow') return [{ area: flowArea({ kind: item?.kind, topicId }), at: { ...base, product, topicId, flowId: r.targetId, tags } }];
  if (t === 'model' || t === 'model_change' || t === 'model_version' || t === 'adaptive_snapshot' || t === 'scorecard_version') return [{ area: 'models', at: base }];
  if (t === 'api_spec') return [{ area: 'integration', at: base }];
  if (t === 'release' || t === 'rollback' || t === 'release_promote') return [{ area: 'release', at: base }];
  // every product a limit reaches: some teams may only decide one of them
  if (t === 'limit') { const of: any[] = Array.isArray(s.products) && s.products.length ? s.products : [null]; return of.map(p => ({ area: 'products' as Area, at: { ...base, product: p?.product ?? null, topicId: p?.id } })); }
  if (t === 'param_change') {
    const of = Array.from(new Set(((s.changes || []) as any[]).map(c => String(c?.product || '')).filter(Boolean)));
    return (of.length ? of : [null]).map(p => ({ area: 'live_params' as Area, at: { ...base, product: p } }));
  }
  return [{ area: 'products', at: base }];
}
/** May this person do that (approve, sign off) on the whole request? */
export const mayOn = (can: (area: Area, action?: Act, at?: Where) => boolean, r: RequestLike, action: Act, item?: RequestItem | null) => requestAreas(r, item).every(x => can(x.area, action, x.at));
