// The Approvals list and the words on its buttons: which requests wait for this person, in which order they show, what the
// address says, and what an approval really does for each kind of request (services/governance.service decide).
import type { Act, Area, Where } from './perms';
import { mayOn, type RequestItem } from './review-area';
import type { Tried } from './limits';

export type ReviewTab = 'me' | 'waiting' | 'decided';
/** ?tab= as it is and as it was: History (and "In review") are in menus, saved links and mails. */
export const tabOf = (q?: string | null): ReviewTab => (/^(history|decided)$/i.test(q || '') ? 'decided' : /^(waiting|all|all waiting|in review)$/i.test(q || '') ? 'waiting' : 'me');
const ADDRESS: Record<ReviewTab, string | null> = { me: null, waiting: 'waiting', decided: 'History' };
/** The address of another tab: the search stays; sort, page and filters go, they name columns the other tab does not have. */
export function tabAddress(search: string, tab: ReviewTab): string {
  const q = new URLSearchParams(search); ['approvals.sort', 'approvals.dir', 'approvals.page', 'approvals.f', 'approvals.group', 'view', 'review'].forEach(k => q.delete(k));
  const t = ADDRESS[tab]; if (t) q.set('tab', t); else q.delete('tab'); return q.toString();
}

/** What the request itself says about its area, before the rule is loaded: a request of a product names the product. */
export const itemOf = (r: any): RequestItem => { const p = r?.evidence?.product; return { type: r?.snapshot?.type, topicId: p?.id, topic: p?.id ? { id: p.id } : undefined }; };
type Can = (area: Area, action?: Act, at?: Where) => boolean;
/** Does it wait for this person: to approve (the server's own list, from the home feed) or to sign off. approveIds null: not known. */
export function waitsFor(r: any, me: string | undefined, approveIds: Set<string> | null, can: Can): boolean {
  if (r.status !== 'PENDING') return false;
  if (r.forMe !== undefined) return !!r.forMe;
  if (r.submittedBy === me) return false;
  if (approveIds ? approveIds.has(r.id) : mayOn(can, r, 'approve', itemOf(r))) return true;
  return !r.signedOffAt && mayOn(can, r, 'validate', itemOf(r));
}
const at = (s?: string | null) => (s ? +new Date(s) : 0);
/** One row per thing waiting (its newest request), oldest first; decided requests newest decision first. */
export function rowsOf<T extends { id: string; status: string; targetType: string; targetId: string; createdAt: string; decidedAt?: string | null }>(rows: T[], tab: ReviewTab, forMe: (r: T) => boolean): T[] {
  if (tab === 'decided') return rows.filter(r => r.status !== 'PENDING').sort((a, b) => at(b.decidedAt || b.createdAt) - at(a.decidedAt || a.createdAt));
  const one = new Map<string, T>();
  for (const r of rows) if (r.status === 'PENDING') { const k = `${r.targetType}:${r.targetId}`; const x = one.get(k); if (!x || at(r.createdAt) > at(x.createdAt)) one.set(k, r); }
  return Array.from(one.values()).filter(r => tab === 'waiting' || forMe(r)).sort((a, b) => at(a.createdAt) - at(b.createdAt));
}
/** The next request to open after a decision: the one after it in the list, else the first that is left. */
export const nextAfter = <T extends { id: string }>(list: T[], id: string): T | null => { const i = list.findIndex(x => x.id === id); return (i >= 0 ? list[i + 1] : null) || list.find(x => x.id !== id) || null; };

export const ageOf = (iso: string, now = Date.now()) => { const h = Math.max(0, Math.round((now - +new Date(iso)) / 36e5)); return h < 24 ? `${h} h` : `${Math.round(h / 24)} d`; };

const later = (iso: string | null | undefined, now: number) => !!iso && +new Date(iso) > now;
/** Requests of one version of a scorecard or a model (backend platform/version-requests.ts). */
export const isVersion = (t: string) => ['scorecard_version', 'model_version', 'adaptive_snapshot'].includes(t);
const OWN = ['rule', 'decision_flow', 'topic'];
/** The approve button, by what approving does: some requests take effect at once, some later, some only allow a next step.
 *  atOnce: callers get each approval of this product, because no release of it is live. */
export function approveLabel(r: { targetType: string; snapshot?: any }, time: (iso: string) => string, now = Date.now(), atOnce?: boolean): string {
  const s = r.snapshot || {}; const env = s.envName || s.environment;
  switch (r.targetType) {
    case 'param_change': return later(s.effectiveAt, now) ? `Approve, live from ${time(s.effectiveAt)}` : 'Approve and put live';
    case 'unit_activate': return later(s.at, now) ? `Approve, live from ${time(s.at)}` : s.canaryPercent ? `Approve for ${s.canaryPercent}% of calls` : `Approve and put live${env ? ` in ${env}` : ''}`;
    case 'unit_rollback': case 'rollback': return `Approve and roll back${env ? ` ${env}` : ''}`;
    case 'split_change': return 'Approve and change the split';
    case 'experiment': case 'experiment_promote': return s.action === 'pause' ? 'Approve and stop the split' : s.action === 'promote' ? 'Approve and make it the champion' : s.action === 'rollback' ? 'Approve and roll back' : s.action === 'split' ? 'Approve and start the split' : 'Approve';
    case 'model_version': case 'adaptive_snapshot': case 'model_change': return 'Approve and put live';
    case 'release_promote': return `Approve and promote${s.stage ? ` to ${s.stage}` : ''}`;
    case 'limit': return later(s.definition?.startsAt, now) && !s.definition?.retired ? `Approve, live from ${time(s.definition.startsAt)}` : s.definition?.retired ? 'Approve and end the limit' : 'Approve and put live';
    default: return atOnce && OWN.includes(r.targetType) ? 'Approve and go live' : 'Approve';
  }
}
/** What the two columns of "What changes" really hold: a release is compared with the release before it, not with what runs. */
export function sidesOf(r: { targetType: string; snapshot?: any; evidence?: any }): [string, string] {
  if (r.targetType === 'unit_release' || (r.targetType === 'unit_activate' && r.evidence?.base !== 'live')) return ['Previous release', 'This release'];
  if (r.targetType === 'experiment' && r.snapshot?.action === 'split') return ['Champion', 'Challenger'];
  const c = r.snapshot?.changes; const named = (words: string, x: any) => (x?.id && x.name ? `${words} · ${x.name}` : words);
  if (/rollback$/.test(r.targetType) && c && !Array.isArray(c)) return [named('Live now', c.from), named('After approval', c.to)];
  return ['Live now', 'After approval'];
}
/** What a new release holds that callers do not get yet: changes of its products that were not approved, one sentence each. */
export function notYet(r: { targetType: string; snapshot?: any; evidence?: any }): string[] {
  if (r.targetType !== 'unit_release') return [];
  const said = (x: any): string[] => (Array.isArray(x) ? x.filter(s => typeof s === 'string' && s.trim()) : []);
  const now = said(r.evidence?.changes); return now.length ? now : said(r.snapshot?.changes);
}
/** What was done, in the message after the decision. */
export function approvedWords(r: { targetType: string; title: string; snapshot?: any }, time: (iso: string) => string, now = Date.now(), atOnce?: boolean): string {
  const s = r.snapshot || {}; const env = s.envName || s.environment; const done = `Approved ${r.title}`;
  if (atOnce !== undefined && OWN.includes(r.targetType)) return `${done} · ${atOnce ? 'callers get it now' : 'it goes live with a release that holds it'}`;
  switch (r.targetType) {
    case 'model_version': case 'adaptive_snapshot': return `${done} · it is live now`;
    case 'model_change': return `${done} · callers get it now`;
    case 'limit': return `${done} · ${s.definition?.retired ? 'it no longer counts' : later(s.definition?.startsAt, now) ? `it counts from ${time(s.definition.startsAt)}` : 'every decision has to keep it now'}`;
    case 'release_promote': return `${done} · ${s.release || 'the release'} is live in ${s.stage || 'the next stage'} now`;
    case 'scorecard_version': return `${done} · products can use it now`;
    case 'rule': case 'decision_flow': case 'api_spec': case 'topic': return `${done} · it is the approved version now`;
    case 'unit_release': return `${done} · it can be put live now`;
    case 'param_change': return `${done} · ${later(s.effectiveAt, now) ? `live from ${time(s.effectiveAt)}` : 'the new value is live'}`;
    case 'unit_activate': return `${done} · ${later(s.at, now) ? `goes live ${time(s.at)}` : s.canaryPercent ? `it takes ${s.canaryPercent}% of calls${env ? ` in ${env}` : ''}` : `live${env ? ` in ${env}` : ''}`}`;
    case 'unit_rollback': case 'rollback': return `${done} · ${env || 'the environment'} is rolled back`;
    default: return done;
  }
}
/** The message after a request was taken back: what became of the thing it was about. */
export function withdrawnWords(r: { targetType: string; title: string; snapshot?: any }): string {
  const s = r.snapshot || {}; const done = `Withdrew ${r.title}`;
  switch (r.targetType) {
    case 'rule': case 'decision_flow': case 'api_spec': case 'topic': return `${done} · it is a draft again`;
    case 'scorecard_version': case 'adaptive_snapshot': return `${done} · make a new version to ask again`;
    case 'release_promote': return `${done} · ${s.release || 'the release'} stays where it is`;
    case 'model_change': return `${done} · the change was dropped, callers keep what they have`;
    default: return `${done} · nothing changed for callers`;
  }
}
/** What the request asks for in time and place, for the line under its title. */
export function whenWords(r: { targetType: string; snapshot?: any }, time: (iso: string) => string, now = Date.now()): string | null {
  const s = r.snapshot || {}; const env = s.envName || (r.targetType === 'rollback' ? s.environment : null); const t = r.targetType === 'param_change' ? s.effectiveAt : r.targetType === 'unit_activate' ? s.at : null;
  return [env && `in ${env}`, later(t, now) && `from ${time(t)}`, r.targetType === 'unit_activate' && s.canaryPercent && `${s.canaryPercent}% of calls`].filter(Boolean).join(', ') || null;
}
const sayName = (k: string) => (k.length <= 3 ? k.toUpperCase() : (k[0].toUpperCase() + k.slice(1)).replace(/([a-z0-9])([A-Z])/g, (_, a, b) => `${a} ${b.toLowerCase()}`).replace(/_/g, ' '));
type Listed = { name: string; change: 'added' | 'removed' | 'changed'; from?: any; to?: any };
const none = (v: any) => v === undefined || v === null || v === '';
/** Two objects, value by value; an empty value and a missing one are the same. */
const pairs = (a: any, b: any, name: (k: string) => string): Listed[] => Array.from(new Set([...Object.keys(b || {}), ...Object.keys(a || {})])).filter(k => JSON.stringify(a?.[k] ?? null) !== JSON.stringify(b?.[k] ?? null))
  .map(k => ({ name: name(k), ...(none(a?.[k]) ? { change: 'added' as const, to: b[k] } : none(b?.[k]) ? { change: 'removed' as const, from: a[k] } : { change: 'changed' as const, from: a[k], to: b[k] }) }));
const SET: Record<string, string> = { topN: 'Offers given at most', keyPath: 'Customer key' }; const CONTACT: Record<string, string> = { maxOffers: 'Contacts at most', days: 'Contacts counted over days', cooldownDays: 'Days before the same offer again' };
const byName = (xs: any) => Object.fromEntries((Array.isArray(xs) ? xs : []).map((x: any) => { const { name, ...rest } = x || {}; return [name, rest]; }));
/** A change of an offer set, of the predictors an adaptive model scores by, or of the names a model reads its input by (backend platform/model-changes.ts). */
function modelRows(s: any): Listed[] {
  const a = s.before || {}, b = s.after || {}; const of = (x: any): any[] => (Array.isArray(x) ? x : []); const was = of(a.offers), now = of(b.offers); const say = (o: any) => `Offer ${o.name || o.code}`;
  return [...pairs({ topN: a.topN, keyPath: a.keyPath }, { topN: b.topN, keyPath: b.keyPath }, k => SET[k]), ...pairs(a.contact, b.contact, k => CONTACT[k] || sayName(k)),
    ...now.flatMap((o): Listed[] => { const old = was.find(x => x.code === o.code); return old ? pairs(old, o, k => `${say(o)}: ${sayName(k).toLowerCase()}`) : [{ name: say(o), change: 'added', to: o }]; }),
    ...was.filter(o => !now.some(x => x.code === o.code)).map((o): Listed => ({ name: say(o), change: 'removed', from: o })), ...pairs(byName(a.predictors), byName(b.predictors), k => `Predictor ${k}`), ...pairs({ prior: a.prior }, { prior: b.prior }, () => 'Starting propensity'), ...pairs(a.inputMap, b.inputMap, k => `Input ${k}`)];
}
/** What a scorecard version gives back and the version its segments run, beside the version callers get: the points alone do not show it. */
export function contractRows(r: { targetType: string; snapshot?: any }): Listed[] {
  const s = r.snapshot || {}; if (r.targetType !== 'scorecard_version' || !s.contract) return [];
  const seg = (c: any) => Object.fromEntries(((c?.segments || []) as any[]).map((x, i) => [x.label || String(i + 1), `${x.when || ''}${x.version ? ` (version ${x.version})` : ''}`]));
  return [...pairs(s.liveContract?.outputs, s.contract.outputs, k => `Gives: ${sayName(k).toLowerCase()}`), ...pairs(seg(s.liveContract), seg(s.contract), k => `Segment ${k}`)];
}
/** A limit beside the one that counts now. A limit without a product reaches those that come later too. */
function limitRows(s: any): Listed[] {
  const of = (c: any) => c && { name: c.name, when: c.when, effect: c.effect === 'enforce' ? `Changes the decision to ${c.reason?.outcome} (${c.reason?.code} ${c.reason?.text ?? ''})`.replace(/ \)$/, ')') : 'Is recorded', startsAt: c.startsAt ? `${String(c.startsAt).slice(0, 16).replace('T', ' ')} UTC` : null, ends: c.retired ? 'Yes' : null };
  const WORDS: Record<string, string> = { name: 'Name', when: 'Broken when', effect: 'When it is broken', startsAt: 'Starts', ends: 'Ends' };
  const products = ((s.products || []) as any[]).map(p => p.product || p.name).filter(Boolean).join(', ');
  return [...pairs(of(s.live), of(s.definition), k => WORDS[k]), ...(s.live ? [] : [{ name: 'Product', change: 'added' as const, to: s.everyProduct ? `All products${products ? ` (${products})` : ''}` : products }])];
}
/** What the last live decisions say about a limit, as counted when it was sent. */
export const limitEvidence = (r: { targetType: string; snapshot?: any; evidence?: any }): { of: Tried; effect: string } | null => (r.targetType === 'limit' && r.evidence?.limit && !r.snapshot?.definition?.retired ? { of: r.evidence.limit, effect: r.snapshot?.definition?.effect } : null);
/** A model version beside the one that is live, figure by figure, in the form listedRows reads. null: the request holds none. */
export function versionRows(r: { targetType: string; snapshot?: any }): Listed[] | null {
  if (r.targetType === 'model_change') return modelRows(r.snapshot || {});
  if (r.targetType === 'limit') return r.snapshot?.definition ? limitRows(r.snapshot) : null;
  if (r.targetType !== 'model_version' && r.targetType !== 'adaptive_snapshot') return null;
  const s = r.snapshot || {}; const plain = (o: any): [string, any][] => Object.entries(o && typeof o === 'object' && !Array.isArray(o) ? o : {}).filter(([, v]) => v !== null && v !== undefined && typeof v !== 'object');
  const now = new Map(plain(s.metrics || s.summary)), was = new Map(plain(s.liveMetrics || s.liveSummary));
  const figures = Array.from(new Set(Array.from(now.keys()).concat(Array.from(was.keys())))).filter(k => now.get(k) !== was.get(k)).map(k => ({ name: sayName(k), ...(!was.has(k) ? { change: 'added' as const, to: now.get(k) } : !now.has(k) ? { change: 'removed' as const, from: was.get(k) } : { change: 'changed' as const, from: was.get(k), to: now.get(k) }) }));
  const names = Array.isArray(s.features) ? s.features.map((f: any) => (typeof f === 'string' ? f : f?.name || f?.path)).filter(Boolean) : [];
  // the settings that count beside the version belong to the model: with a version live, callers have them already
  const first = s.liveVersion ? [] : [...pairs({}, s.inputMap, k => `Input ${k}`), ...pairs({}, byName(s.scoredBy), k => `Predictor ${k}`), ...pairs({}, { prior: s.prior }, () => 'Starting propensity')];
  const out = [...figures, ...(s.algorithm ? [{ name: 'Algorithm', change: 'added' as const, to: String(s.algorithm) }] : []), ...(names.length ? [{ name: 'Reads', change: 'added' as const, to: names.join(', ') }] : []), ...first];
  return out.length ? out : null;
}
/** What the approval takes along with the change: lists, reasons and settings it reads that changed since they were last approved. */
export const alsoTaken = (r: { evidence?: any }): string[] => (Array.isArray(r.evidence?.readsChanged) ? r.evidence.readsChanged.filter((x: any) => typeof x === 'string' && x.trim()) : []);
/** When it is due; null: the organization has set no time for it. */
export function dueOf(r: { due?: string | null; dueAt?: string | null; overdue?: boolean }, now = Date.now()): { late: boolean; words: string } | null {
  const due = r.due || r.dueAt; if (!due) return null; const t = +new Date(due); const far = (ms: number) => ageOf(new Date(now - Math.abs(ms)).toISOString(), now);
  return t < now ? { late: true, words: `${far(now - t)} overdue` } : { late: !!r.overdue, words: `in ${far(t - now)}` };
}

/** How many test cases passed when the request was sent, where its evidence says so: of the product, or summed over the products a release or a live setting reaches. */
export function casesOf(r: { evidence?: any }): { passed: number; total: number } | null {
  const e = r.evidence || {}; const t = e.tests; if (Number(t?.total) > 0) return { passed: Number(t.passed ?? t.pass ?? 0), total: Number(t.total) };
  const per = [e.cases, e.topics].find(Array.isArray) as any[] | undefined; const total = (per || []).reduce((n, c) => n + (Number(c?.total) || 0), 0);
  return total ? { passed: (per || []).reduce((n, c) => n + (Number(c?.passed ?? c?.passedAfter) || 0), 0), total } : null;
}
