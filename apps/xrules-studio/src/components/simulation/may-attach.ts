// Who may add a simulation run to an approval, or take it away: whoever may edit what is up for approval, as the API decides.
import type { Act, Area, Where } from '@/lib/perms';
import { requestAreas, type RequestItem, type RequestLike } from '@/lib/review-area';

type Can = (area: Area, action?: Act, at?: Where) => boolean;
/** Nobody edits a release or a live setting: there the product that was run decides (`ran`). */
export const mayAttach = (can: Can, r: RequestLike, item?: RequestItem | null, ran?: Where) =>
  requestAreas(r, item).every(x => (x.area === 'release' || x.area === 'live_params' ? can('products', 'edit', ran || x.at) : can(x.area, 'edit', x.at)));

/** What a request is about, for a page that holds one product: its own rules and flows are known, others only by what the request says. */
export function itemIn(topic: any, r: RequestLike & { evidence?: any }, products: { id: string; product?: string | null }[] = []): RequestItem {
  const named = (id: string) => (id === topic?.id ? topic : products.find(x => x.id === id) || { id });
  const d = (topic?.decisions || []).find((x: any) => x.id === r.targetId); const p = r.evidence?.product;
  if (d || r.targetType === 'topic') return { type: d?.type, kind: d?.kind === 'flow' ? 'DECISION' : undefined, topicId: d ? topic.id : r.targetId, topic: d ? topic : named(r.targetId) };
  return { type: r.snapshot?.type, kind: p ? 'DECISION' : undefined, topicId: p?.id, topic: p?.id ? named(p.id) : undefined };
}
