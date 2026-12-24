// Teams and permissions, configured by an admin per organization (workspace.settings.access), no names in code paths.
//
// Stable check API (other modules call these):
//   can(user, area, action, ctx?)        -> Promise<{ allowed: boolean; reason?: string; teams: string[] }>
//   assertCan(user, area, action, ctx?)  -> throws ForbiddenError when not allowed
//   areaOf(targetType, targetId)         -> { area, projectId, product } for a rule / flow / api_spec / model / release / param_change / rollback
//   HTTP: GET /access/can?area=&action=&projectId=&resourceType=&resourceId=  -> { allowed, reason, teams }
//
// Areas: models · shared_rules · products · data · integration · release · live_params · audit
// Actions: view · edit · submit · validate · approve · release · propose
// When the organization has no teams configured, or the user belongs to no team, the tenant role decides
// (OWNER/ADMIN everything; INTEGRATOR integration; MEMBER products/shared rules; VIEWER view; canApprove/canTune flags).
// The project role (who sees a project, who may change anything in it) is checked first; a team never widens it.
import { prisma } from '../config/database.js';
import { ForbiddenError, ValidationError } from '../utils/errors.js';
import type { AuthUser } from '../middleware/auth.js';

export const AREAS = ['models', 'shared_rules', 'products', 'data', 'integration', 'release', 'live_params', 'audit'] as const;
export const ACTIONS = ['view', 'edit', 'submit', 'validate', 'approve', 'release', 'propose'] as const;
export type Area = typeof AREAS[number];
export type Action = typeof ACTIONS[number];

export interface Team {
  id: string; name: string;
  description?: string;           // what the team is for (shown on the Teams page)
  ssoGroups: string[];            // directory / SSO group names that put a user in this team
  members: string[];              // user ids assigned by an admin
  products: string[];             // empty = all products; otherwise only these (products area, live params)
  projects?: string[];            // empty = every project; otherwise the team works only in these (project ids)
  rights: Partial<Record<Area, Action[]>>;
}
export interface AccessConfig { enabled: boolean; teams: Team[]; model: AccessModel }

// ---------------------------------------------------------------- access model: areas and actions an admin defines
// Built-in areas/actions are fixed keys (system checks use them); an admin may only relabel them.
// Custom areas hold chosen projects / products / topics / rules / flows / tags; a resource in one is checked against it
// instead of its built-in area. Custom actions map to capabilities from CAPABILITIES; when any custom action maps to a
// capability, that capability needs one of those actions (for users in teams); otherwise the built-in check alone decides.
export const CAPABILITIES = [
  { key: 'export_data', label: 'Export data' },
  { key: 'view_inputs', label: 'View decision inputs (PII)' },
  { key: 'run_bulk', label: 'Run bulk jobs' },
  { key: 'manage_api_keys', label: 'Manage API keys' },
  { key: 'manage_connections', label: 'Manage connections' },
  { key: 'edit_live_params', label: 'Edit live settings' },
  { key: 'view_audit', label: 'View audit' },
  { key: 'enter_break_glass', label: 'Enter break-glass' },
  { key: 'view_monitoring', label: 'View monitoring' },
] as const;
export type Capability = typeof CAPABILITIES[number]['key'];
export interface AreaMembers { projects: string[]; products: string[]; topics: string[]; rules: string[]; flows: string[]; tags: string[] }
export interface CustomArea { key: string; label: string; description?: string; base: Area; members: AreaMembers }
export interface CustomAction { key: string; label: string; description?: string; capabilities: Capability[] }
export interface Removed { kind: 'area' | 'action'; item: any; removedAt: string; removedBy: string; rights: Record<string, any> }
export interface AccessModel { labels: Record<string, { label?: string; description?: string }>; areas: CustomArea[]; actions: CustomAction[]; removed: Removed[] }
const emptyModel = (): AccessModel => ({ labels: {}, areas: [], actions: [], removed: [] });
const BUILTIN_AREA_LABEL: Record<Area, string> = { models: 'Models', shared_rules: 'Shared rules', products: 'Products', data: 'Data', integration: 'Integration', release: 'Release', live_params: 'Live settings', audit: 'Audit' };
const BUILTIN_ACTION_LABEL: Record<Action, string> = { view: 'View', edit: 'Edit', submit: 'Submit', validate: 'Sign off', approve: 'Approve', release: 'Release', propose: 'Propose' };
const keyOf = (v: any) => String(v || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40);
const strs = (v: any) => (Array.isArray(v) ? v : []).map((x: any) => String(x).trim()).filter(Boolean);

export function areaKeys(m: AccessModel): string[] { return [...AREAS, ...m.areas.map(a => a.key)]; }
export function actionKeys(m: AccessModel): string[] { return [...ACTIONS, ...m.actions.map(a => a.key)]; }

/** Every area and action, built-in ones marked system, with labels (for the Teams grid and Settings › Access model). */
export function describeModel(m: AccessModel) {
  const lab = (k: string, d: string) => ({ label: m.labels[k]?.label || d, description: m.labels[k]?.description || '' });
  return {
    areas: [...AREAS.map(k => ({ key: k, system: true, ...lab('area:' + k, BUILTIN_AREA_LABEL[k]) })), ...m.areas.map(a => ({ ...a, system: false }))],
    actions: [...ACTIONS.map(k => ({ key: k, system: true, ...lab('action:' + k, BUILTIN_ACTION_LABEL[k]) })), ...m.actions.map(a => ({ ...a, system: false }))],
    capabilities: CAPABILITIES, removed: m.removed,
  };
}

function cleanModel(b: any, prev: AccessModel): AccessModel {
  if (!b || typeof b !== 'object') return prev;
  const labels: AccessModel['labels'] = {};
  for (const [k, v] of Object.entries(b.labels || {})) {
    const [kind, key] = k.split(':');
    if (!((kind === 'area' && (AREAS as readonly string[]).includes(key)) || (kind === 'action' && (ACTIONS as readonly string[]).includes(key)))) continue;
    const label = String((v as any)?.label || '').trim().slice(0, 60), description = String((v as any)?.description || '').trim().slice(0, 300);
    if (label || description) labels[k] = { ...(label && { label }), ...(description && { description }) };
  }
  const caps = CAPABILITIES.map(c => c.key) as string[];
  const areas: CustomArea[] = (Array.isArray(b.areas) ? b.areas : []).map((a: any) => {
    const key = keyOf(a.key || a.label);
    if (!key || !String(a.label || '').trim()) throw new ValidationError('Every area needs a key and a label');
    if ((AREAS as readonly string[]).includes(key)) throw new ValidationError(`"${key}" is a system area`);
    const base = (AREAS as readonly string[]).includes(a.base) ? a.base : 'products';
    const mm = a.members || {};
    return { key, label: String(a.label).trim().slice(0, 60), description: String(a.description || '').trim().slice(0, 300), base,
      members: { projects: strs(mm.projects), products: strs(mm.products), topics: strs(mm.topics), rules: strs(mm.rules), flows: strs(mm.flows), tags: strs(mm.tags) } };
  });
  const actions: CustomAction[] = (Array.isArray(b.actions) ? b.actions : []).map((a: any) => {
    const key = keyOf(a.key || a.label);
    if (!key || !String(a.label || '').trim()) throw new ValidationError('Every action needs a key and a label');
    if ((ACTIONS as readonly string[]).includes(key)) throw new ValidationError(`"${key}" is a system action`);
    const c = strs(a.capabilities);
    const bad = c.filter(x => !caps.includes(x));
    if (bad.length) throw new ValidationError(`Unknown capability: ${bad.join(', ')}`);
    if (!c.length) throw new ValidationError(`${a.label}: choose at least one capability`);
    return { key, label: String(a.label).trim().slice(0, 60), description: String(a.description || '').trim().slice(0, 300), capabilities: c as Capability[] };
  });
  for (const l of [areas, actions]) if (new Set(l.map(x => x.key)).size !== l.length) throw new ValidationError('Keys must be different');
  const removed: Removed[] = (Array.isArray(b.removed) ? b.removed : prev.removed).slice(-50);
  return { labels, areas, actions, removed };
}

/** Where an area or action is used (shown before removing it). */
export function usage(cfg: AccessConfig, kind: 'area' | 'action', key: string): string[] {
  const out: string[] = [];
  for (const t of cfg.teams) for (const [a, list] of Object.entries(t.rights || {})) {
    if (kind === 'area' && a === key && (list || []).length) out.push(`${t.name}: ${(list || []).join(', ')}`);
    if (kind === 'action' && ((list || []) as string[]).includes(key)) out.push(`${t.name} on ${a}`);
  }
  if (kind === 'area') { const a = cfg.model.areas.find(x => x.key === key); if (a) for (const [k, v] of Object.entries(a.members)) if (v.length) out.push(`${k}: ${v.join(', ')}`); }
  return out;
}

/** Teams that may both submit and approve on the same area (warned, not blocked). */
export function submitApproveOverlaps(teams: Team[]): string[] {
  const out: string[] = [];
  for (const t of teams) for (const [a, l] of Object.entries(t.rights || {})) if ((l || []).includes('submit') && (l || []).includes('approve')) out.push(`${t.name} can submit and approve in ${a}`);
  return out;
}

const V: Action[] = ['view'];
/**
 * A team's rights in an area. `data` (words, lists of values, reasons, data sets) came later than the other areas: a team
 * saved before it keeps what it could do, which was to change data when it changes products, shared rules or integration.
 */
export function rightsIn(t: Pick<Team, 'rights'>, area: string): Action[] {
  const own = (t.rights as any)?.[area];
  if (Array.isArray(own)) return own;
  if (area !== 'data') return [];
  const any = (x: Action) => (['products', 'shared_rules', 'integration'] as Area[]).some(a => (t.rights?.[a] || []).includes(x));
  return [...(any('view') || any('edit') ? ['view' as Action] : []), ...(any('edit') ? ['edit' as Action] : [])];
}
/** Teams work in every project unless an admin limited them; viewing is decided by who can open the project. */
const inProject = (t: Team, action: string, projectId?: string) => action === 'view' || !projectId || !t.projects?.length || t.projects.includes(projectId);
/** The starting matrix an admin can load and then change. */
export function defaultTeams(): Team[] {
  const t = (id: string, name: string, rights: Team['rights']): Team => ({ id, name, ssoGroups: [], members: [], products: [], rights: { audit: [], ...rights } });
  return [
    t('risk-modeling', 'Risk Modeling', { models: ['view', 'edit', 'submit'], shared_rules: V, products: V, data: V, integration: V, release: V, live_params: V }),
    t('model-validation', 'Model Validation', { models: ['view', 'validate'], shared_rules: V, products: V, data: V, integration: V, release: V, live_params: V }),
    t('credit-policy', 'Credit Policy', { models: V, shared_rules: ['view', 'edit', 'submit'], products: ['view', 'edit', 'submit'], data: ['view', 'edit'], integration: V, release: V, live_params: ['view', 'propose'] }),
    // rollbacks are requested by Ops / Release and signed off by the policy approver (someone other than the requester)
    t('policy-approver', 'Policy Approver', { models: ['view', 'approve'], shared_rules: ['view', 'approve'], products: ['view', 'approve'], data: V, integration: V, release: ['view', 'approve'], live_params: ['view', 'approve'] }),
    t('architecture', 'Architecture', { models: V, shared_rules: V, products: V, data: ['view', 'edit'], integration: ['view', 'edit', 'submit', 'approve'], release: V, live_params: V }),
    t('ops-release', 'Ops / Release', { models: V, shared_rules: V, products: V, data: V, integration: ['view', 'approve'], release: ['view', 'release'], live_params: V }),
    t('audit-management', 'Audit / Management', { models: V, shared_rules: V, products: V, data: V, integration: V, release: V, live_params: V, audit: V }),
  ];
}

export async function getConfig(workspaceId: string): Promise<AccessConfig> {
  const w = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const a = (w?.settings as any)?.access;
  const m = a?.model || {};
  return { enabled: !!a?.enabled, teams: Array.isArray(a?.teams) ? a.teams : [],
    model: { labels: m.labels || {}, areas: Array.isArray(m.areas) ? m.areas : [], actions: Array.isArray(m.actions) ? m.actions : [], removed: Array.isArray(m.removed) ? m.removed : [] } };
}

function clean(t: any, model: AccessModel = emptyModel()): Team {
  const id = String(t.id || t.name || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id || !String(t.name || '').trim()) throw new ValidationError('Every team needs a name');
  const rights: Team['rights'] = {};
  const acts = actionKeys(model);
  for (const a of areaKeys(model)) (rights as any)[a] = (Array.isArray(t.rights?.[a]) ? t.rights[a] : rightsIn({ rights: t.rights || {} }, a)).filter((x: any) => acts.includes(x));
  const list = (v: any) => (Array.isArray(v) ? v : []).map((x: any) => String(x).trim()).filter(Boolean);
  return { id, name: String(t.name).trim(), description: String(t.description || '').trim().slice(0, 300), ssoGroups: list(t.ssoGroups), members: list(t.members), products: list(t.products), projects: list(t.projects), rights };
}

/** Products in the organization (from topics), each with its topics: what a team's product scope can name. */
export async function productsIn(workspaceId: string) {
  const projectIds = (await prisma.project.findMany({ where: { workspaceId }, select: { id: true } })).map(p => p.id);
  const topics = await prisma.topic.findMany({ where: { projectId: { in: projectIds }, deletedAt: null, product: { not: null } }, select: { name: true, product: true }, orderBy: { name: 'asc' } });
  const m = new Map<string, string[]>();
  for (const t of topics) { const k = String(t.product).trim(); if (!k) continue; m.set(k, [...(m.get(k) || []), t.name]); }
  return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, topics]) => ({ name, topics }));
}

/** What a custom area can hold: projects, products, topics, rules (not in a topic) and flows of the organization. */
export async function resourcesIn(workspaceId: string, user?: AuthUser) {
  const projects = await prisma.project.findMany({ where: { workspaceId }, select: { id: true, name: true }, orderBy: { name: 'asc' } });
  const ids = projects.map(p => p.id);
  const [topics, flows, rules] = await Promise.all([
    prisma.topic.findMany({ where: { projectId: { in: ids }, deletedAt: null }, select: { id: true, name: true, projectId: true }, orderBy: { name: 'asc' }, take: 500 }),
    prisma.flow.findMany({ where: { projectId: { in: ids } }, select: { id: true, name: true, projectId: true }, orderBy: { name: 'asc' }, take: 500 }),
    prisma.rule.findMany({ where: { projectId: { in: ids } }, select: { id: true, name: true, projectId: true }, orderBy: { name: 'asc' }, take: 1000 }),
  ]);
  // an administrator assigns all of them to areas; for the others the names of what they may view (no user: all)
  const { onlySeen } = await import('./view.js');
  return { projects, topics: await onlySeen('topic', topics, user), flows: await onlySeen('flow', flows, user), rules: await onlySeen('rule', rules, user) };
}

/** What a save changes in the teams, for the audit trail: teams that came and went, rights before and after, and who joined or left. */
async function changesOfTeams(before: Team[], after: Team[]) {
  const gone = before.filter(t => !after.some(x => x.id === t.id)), pairs = [...after.map(t => [before.find(x => x.id === t.id), t] as const), ...gone.map(t => [t, undefined] as const)];
  const known = (l: string[]) => l.filter(x => x !== 'use');                                       // an action of older versions that never had an effect
  const rights = pairs.flatMap(([a, b]) => Array.from(new Set([...Object.keys(a?.rights || {}), ...Object.keys(b?.rights || {})])).map(area => ({ team: (b || a)!.name, area, from: a ? known(rightsIn(a, area)) : [], to: b ? rightsIn(b, area) : [] })).filter(r => [...r.from].sort().join() !== [...r.to].sort().join()));
  const moved = pairs.map(([a, b]) => ({ team: (b || a)!.name, added: (b?.members || []).filter(m => !a?.members.includes(m)), removed: (a?.members || []).filter(m => !b?.members.includes(m)) })).filter(m => m.added.length || m.removed.length);
  const people = new Map((moved.length ? await prisma.user.findMany({ where: { id: { in: moved.flatMap(m => [...m.added, ...m.removed]) } }, select: { id: true, email: true } }) : []).map(u => [u.id, u.email])); const mail = (l: string[]) => l.map(id => people.get(id) || id);
  return { rights, added: after.filter(t => !before.some(x => x.id === t.id)).map(t => t.name), removed: gone.map(t => t.name), members: moved.map(m => ({ team: m.team, added: mail(m.added), removed: mail(m.removed) })) };
}

export async function saveConfig(workspaceId: string, body: any, user: AuthUser): Promise<AccessConfig> {
  const prev = await getConfig(workspaceId);
  const model = body?.model === undefined ? prev.model : cleanModel(body.model, prev.model);
  // stamp what this save removes (with the rights that used it) so Settings › Access model can undo it
  const now = new Date().toISOString();
  for (const kind of ['area', 'action'] as const) {
    const was = kind === 'area' ? prev.model.areas : prev.model.actions, is = kind === 'area' ? model.areas : model.actions;
    for (const item of was.filter((x: any) => !is.some((y: any) => y.key === x.key))) {
      const rights: Record<string, any> = {};
      for (const t of prev.teams) {
        if (kind === 'area' && (t.rights as any)[item.key]?.length) rights[t.id] = (t.rights as any)[item.key];
        if (kind === 'action') { const on = Object.entries(t.rights || {}).filter(([, l]) => ((l || []) as string[]).includes(item.key)).map(([k]) => k); if (on.length) rights[t.id] = on; }
      }
      model.removed = [...model.removed.filter(r => !(r.kind === kind && r.item.key === item.key)), { kind, item, removedAt: now, removedBy: user.email || user.userId, rights }].slice(-50);
    }
  }
  // what is back is no longer removed
  model.removed = model.removed.filter(r => !(r.kind === 'area' ? model.areas : model.actions).some((x: any) => x.key === r.item.key));
  const teams = (Array.isArray(body?.teams) ? body.teams : []).map((t: any) => clean(t, model));
  const known = (await productsIn(workspaceId)).map(p => p.name);
  for (const t of teams as Team[]) {
    const bad = t.products.filter(p => !known.includes(p));
    if (bad.length) throw new ValidationError(`${t.name}: ${bad.join(', ')} ${bad.length > 1 ? 'are not products' : 'is not a product'}. Products: ${known.join(', ')}`);
  }
  const projects = new Set((await prisma.project.findMany({ where: { workspaceId }, select: { id: true } })).map(p => p.id));
  // an unknown project is refused, not dropped: an empty list means every project. One deleted since stays on the team.
  for (const t of teams as Team[]) if (t.projects!.some(p => !projects.has(p) && !prev.teams.find(x => x.id === t.id)?.projects?.includes(p))) throw new ValidationError(`${t.name}: choose a project of this organization, or none for all projects`);
  if (new Set(teams.map((t: Team) => t.id)).size !== teams.length) throw new ValidationError('Team names must be different');
  const cur = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { settings: true } });
  const before = (cur?.settings as any)?.access;
  const access = { enabled: !!body?.enabled, teams, model };
  // a stage of the release path names its promoters by team: a new name goes along
  const st: any = { ...((cur?.settings as any) || {}) }; const named = new Map<string, string>(); for (const t of teams as Team[]) { const was = prev.teams.find(x => x.id === t.id)?.name; if (was && was !== t.name) named.set(was.toLowerCase(), t.name); }
  const renamed = (path: any) => (Array.isArray(path) ? path.map((s: any) => (!s?.promoters ? s : { ...s, promoters: String(s.promoters).split(/([,;\n])/).map(x => { const to = named.get(x.trim().toLowerCase()); return to ? x.replace(x.trim(), () => to) : x; }).join('') })) : path);
  if (named.size) { st.promotionPath = renamed(st.promotionPath); if (st.promotionPathByProject) st.promotionPathByProject = Object.fromEntries(Object.entries(st.promotionPathByProject).map(([k, v]) => [k, renamed(v)])); }
  await prisma.workspace.update({ where: { id: workspaceId }, data: { settings: { ...st, access } as any } });
  await prisma.auditLog.create({ data: { workspaceId, userId: user.userId, action: 'access.update', resource: 'member', resourceId: workspaceId,
    details: { enabled: access.enabled, ...(await changesOfTeams(prev.teams, teams)), teams: teams.map((t: Team) => ({ name: t.name, members: t.members.length, products: t.products, projects: t.projects, ssoGroups: t.ssoGroups })), wasEnabled: !!before?.enabled } } }).catch(() => {});
  if (body?.model !== undefined) {
    const d = (a: any[], b: any[]) => ({ added: b.filter(x => !a.some(y => y.key === x.key)).map(x => x.key), removed: a.filter(x => !b.some(y => y.key === x.key)).map(x => x.key),
      changed: b.filter(x => a.some(y => y.key === x.key && JSON.stringify(y) !== JSON.stringify(x))).map(x => x.key) });
    await prisma.auditLog.create({ data: { workspaceId, userId: user.userId, action: 'access.model', resource: 'member', resourceId: workspaceId,
      details: { areas: d(prev.model.areas, model.areas), actions: d(prev.model.actions, model.actions), labels: JSON.stringify(prev.model.labels) !== JSON.stringify(model.labels), after: { areas: model.areas, actions: model.actions, labels: model.labels } } as any } }).catch(() => {});
  }
  return { ...access, warnings: submitApproveOverlaps(teams) } as any;
}

/** The teams a user is in: assigned by an admin, or through a directory group carried on the login (user.groups). */
export async function teamsOf(workspaceId: string, user: AuthUser, cfg?: AccessConfig): Promise<Team[]> {
  const c = cfg || await getConfig(workspaceId);
  if (!c.enabled) return [];
  const groups: string[] = ((user as any).groups || []).map((g: string) => g.toLowerCase());
  return c.teams.filter(t => t.members.includes(user.userId) || t.ssoGroups.some(g => groups.includes(g.toLowerCase())));
}

export interface Ctx { workspaceId?: string; projectId?: string; product?: string | null; resourceType?: string; resourceId?: string; topicId?: string | null; tags?: string[] }

/** The custom area a resource is assigned to (most specific first: rule/flow, topic, tag, product, project), if any. */
export function customAreaFor(m: AccessModel, ctx: Ctx): CustomArea | undefined {
  if (!m.areas.length) return undefined;
  const id = ctx.resourceId, ty = ctx.resourceType;
  const tests: ((a: CustomArea) => boolean)[] = [
    a => !!id && ty === 'rule' && a.members.rules.includes(id),
    a => !!id && (ty === 'decision_flow' || ty === 'flow') && a.members.flows.includes(id),
    a => (!!ctx.topicId && a.members.topics.includes(ctx.topicId)) || (!!id && ty === 'topic' && a.members.topics.includes(id)),
    a => !!ctx.tags?.length && a.members.tags.some(t => ctx.tags!.includes(t)),
    a => !!ctx.product && a.members.products.includes(ctx.product),
    a => !!ctx.projectId && a.members.projects.includes(ctx.projectId),
  ];
  for (const t of tests) { const hit = m.areas.find(t); if (hit) return hit; }
  return undefined;
}

/** A scorecard: by its type, or a calculation of the library with a contract (platform/scorecards.ts). Risk Modeling owns it, wherever it is used. */
export const isCard = (r: any): boolean => String(r?.type).toUpperCase().includes('SCORECARD') || !!(r?.library && r.outputSchema?.['x-contract']);

const UNIT_AREA: Record<string, Area> = { product: 'products', scorecard: 'models', model: 'models', shared_rule: 'shared_rules', api_rule: 'products', integration: 'integration' };
/** Which area a governed object belongs to, and its product. */
export interface AreaRef { area: Area; projectId?: string; product?: string | null; topicId?: string | null; tags?: string[]; resourceType?: string; resourceId?: string }
// The area of a row that is read already; `product` = the product name of its topic. One place for areaOf and for whole lists (services/view.ts).
export const topicArea = (t: { id: string; projectId?: string; product?: string | null }): AreaRef => ({ area: 'products', projectId: t.projectId, product: t.product ?? null, topicId: t.id, resourceType: 'topic', resourceId: t.id });
export function ruleArea(r: any, product?: string | null): AreaRef {
  const ref = { projectId: r.projectId, tags: r.tags, resourceType: 'rule', resourceId: r.id };
  if (isCard(r)) return { area: 'models', ...ref };
  return r.topicId ? { area: 'products', product: product ?? null, topicId: r.topicId, ...ref } : { area: 'shared_rules', ...ref };
}
export function flowArea(f: any, product?: string | null): AreaRef {
  const ref = { projectId: f.projectId, tags: f.tags, resourceType: 'decision_flow', resourceId: f.id };
  // a decision flow that is a step of a product belongs to the people who own the product
  return f.topicId && f.kind === 'DECISION' ? { area: 'products', product: product ?? null, topicId: f.topicId, ...ref } : { area: 'integration', ...ref };
}
const productOf = async (topicId?: string | null) => (topicId ? (await prisma.topic.findUnique({ where: { id: topicId }, select: { product: true } }))?.product : null);
export async function areaOf(targetType: string, targetId: string, snapshot?: any): Promise<AreaRef> {
  // a request on a release unit is decided in the area of the unit (written on the request when it was made)
  if (targetType.startsWith('unit_')) {
    const r = await prisma.release.findUnique({ where: { id: targetId }, select: { projectId: true, manifest: true } });
    const unit = String(snapshot?.unit || (r?.manifest as any)?.unit || ''); const area = (AREAS as readonly string[]).includes(snapshot?.area) ? snapshot.area : UNIT_AREA[unit.split(':')[0]] || 'products';
    return { area, projectId: r?.projectId, product: unit.startsWith('product:') ? unit.slice(8) : null };
  }
  if (targetType === 'experiment') {
    const e = await prisma.experiment.findUnique({ where: { id: targetId }, select: { projectId: true, topicId: true } });
    return e ? { ...(await areaOf('topic', e.topicId)), projectId: e.projectId } : { area: 'products' };
  }
  if (targetType === 'split_change') return areaOf('rule', targetId);
  if (targetType === 'model_change') return areaOf('model', targetId);
  if (targetType === 'scorecard_version') { const v = await prisma.ruleVersion.findUnique({ where: { id: targetId }, select: { ruleId: true } }); return v ? areaOf('rule', v.ruleId) : { area: 'models' }; }
  if (targetType === 'adaptive_snapshot' || targetType === 'model_version') { const v = await prisma.modelVersion.findUnique({ where: { id: targetId }, select: { modelId: true } }); return v ? areaOf('model', v.modelId) : { area: 'models' }; }
  if (targetType === 'rule') {
    const r = await prisma.rule.findUnique({ where: { id: targetId }, select: { projectId: true, topicId: true, type: true, tags: true, library: true, outputSchema: true } });
    return r ? ruleArea({ ...r, id: targetId }, isCard(r) ? null : await productOf(r.topicId)) : { area: 'products' };
  }
  if (targetType === 'topic') { const t = await prisma.topic.findUnique({ where: { id: targetId }, select: { projectId: true, product: true } }); return topicArea({ ...t, id: targetId }); }
  if (targetType === 'model') { const m = await prisma.model.findUnique({ where: { id: targetId }, select: { projectId: true } }); return { area: 'models', projectId: m?.projectId }; }
  if (targetType === 'decision_flow') {
    const f = await prisma.flow.findUnique({ where: { id: targetId }, select: { projectId: true, tags: true, kind: true, topicId: true } });
    return flowArea({ ...f, id: targetId }, await productOf(f?.topicId));
  }
  if (targetType === 'api_spec') { const s = await prisma.apiSpec.findUnique({ where: { id: targetId }, select: { projectId: true } }); return { area: 'integration', projectId: s?.projectId }; }
  if (targetType === 'param_change') {
    const of = Array.from(new Set(((snapshot?.changes || []) as any[]).map(c => String(c?.product || '')).filter(Boolean)));
    return { area: 'live_params', projectId: targetId, product: of.length === 1 ? of[0] : null };
  }
  // a limit of a whole project is asked about for each of its products (governance.service.ts placesOf)
  if (targetType === 'limit') { const l = await prisma.decisionLimit.findUnique({ where: { id: targetId }, select: { projectId: true, topicId: true } }); return l?.topicId ? areaOf('topic', l.topicId) : { area: 'products', projectId: l?.projectId, product: null }; }
  if (['rollback', 'release', 'release_promote'].includes(targetType)) { const r = await prisma.release.findUnique({ where: { id: targetId }, select: { projectId: true } }); return { area: 'release', projectId: r?.projectId }; }
  return { area: 'products' };
}

async function workspaceOf(ctx: Ctx): Promise<string | undefined> {
  if (ctx.workspaceId) return ctx.workspaceId;
  if (ctx.projectId) return (await prisma.project.findUnique({ where: { id: ctx.projectId }, select: { workspaceId: true } }))?.workspaceId;
  return undefined;
}

function byRole(role: string, m: { canApprove?: boolean; canTune?: boolean }, area: Area, action: Action): boolean {
  if (role === 'OWNER' || role === 'ADMIN') return true;
  if (action === 'view') return true;
  if (action === 'approve' || action === 'validate') return !!m.canApprove;
  if (area === 'live_params') return action === 'propose' && !!m.canTune;
  if (area === 'release') return false;
  if (area === 'integration') return role === 'INTEGRATOR' && (action === 'edit' || action === 'submit');
  if (area === 'audit') return false;
  return (role === 'MEMBER' || role === 'EDITOR' || role === 'INTEGRATOR') && (action === 'edit' || action === 'submit');
}

export async function can(user: AuthUser, area: Area, action: Action, ctx: Ctx = {}): Promise<{ allowed: boolean; reason?: string; teams: string[] }> {
  const r = await canNormally(user, area, action, ctx);
  if (r.allowed) return r;
  // Testing mode (non-PROD, tenant owner turns it on): owners/admins and System Administrators may do everything
  const tm = await import('./testmode.service.js');
  const ws = await workspaceOf(ctx) || (user as any).tenant?.id || (await prisma.workspace.findUnique({ where: { slug: (user as any).tenantId || '' }, select: { id: true } }).catch(() => null))?.id;
  if (await tm.adminBypass(user, ws)) { tm.noteBypass(`${area}:${action}`); return { allowed: true, reason: 'Testing mode', teams: [...r.teams, 'Admin (testing mode)'] }; }
  return r;
}

async function canNormally(user: AuthUser, area: Area, action: Action, ctx: Ctx = {}): Promise<{ allowed: boolean; reason?: string; teams: string[] }> {
  if (ctx.resourceType && ctx.resourceId && (!ctx.projectId || ctx.topicId === undefined)) {
    const a = await areaOf(ctx.resourceType, ctx.resourceId); ctx = { ...ctx, projectId: ctx.projectId ?? a.projectId, product: ctx.product ?? a.product, topicId: ctx.topicId ?? a.topicId ?? null, tags: ctx.tags ?? a.tags };
  }
  const ws = await workspaceOf(ctx) || (user as any).tenantId || (user as any).tenant?.id;
  if (!ws) return { allowed: false, reason: 'No organization', teams: [] };
  const m = await prisma.workspaceMember.findFirst({ where: { workspaceId: ws, userId: user.userId } });
  if (!m) return { allowed: false, reason: 'Not a member of this organization', teams: [] };
  // System Administrator (break-glass) in an active fix session may do everything
  const fix = await (await import('./breakglass.service.js')).activeSession(ws, user.userId).catch(() => null);
  if (fix) return { allowed: true, reason: `Fix session: ${fix.reason}`, teams: ['System Administrator (fix session)'] };
  const cfg = await getConfig(ws);
  const teams = await teamsOf(ws, user, cfg);
  return decide(m as any, teams, cfg.model, area, action, ctx);
}

/** The decision itself, without the database: membership, the user's teams, the access model. */
export function decide(m: { role: string; canApprove?: boolean; canTune?: boolean }, teams: Team[], model: AccessModel, area: Area, action: Action, ctx: Ctx = {}): { allowed: boolean; reason?: string; teams: string[] } {
  const cfg = { model };
  // a resource in a custom area is checked against that area (release, live parameters and audit stay on their built-in areas)
  const custom = ['models', 'shared_rules', 'products', 'integration'].includes(area) ? customAreaFor(cfg.model, ctx) : undefined;
  if (custom) area = custom.key as Area;
  if (!teams.length) {
    const base = (cfg.model.areas.find(a => a.key === area)?.base || area) as Area;
    const ok = (ACTIONS as readonly string[]).includes(action) ? byRole(m.role, m as any, base, action) : false;
    return { allowed: ok, reason: ok ? undefined : `Your role (${m.role.toLowerCase()}) cannot ${action} in ${area.replace('_', ' ')}`, teams: [] };
  }
  const names = teams.map(t => t.name);
  const here = teams.filter(t => inProject(t, action, ctx.projectId));
  if (!here.length) return { allowed: false, reason: `${names.join(', ')} does not work in this project`, teams: names };
  // product scoping: a team limited to some products acts only on those
  const scopedArea = cfg.model.areas.find(a => a.key === area)?.base || area;
  // whoever may do something in an area may see it
  const has = (t: Team) => { const l = rightsIn(t, area); return l.includes(action) || (action === 'view' && l.length > 0); };
  const scoped = here.filter(t => has(t) && (!(scopedArea === 'products' || scopedArea === 'live_params') || !ctx.product || !t.products.length || t.products.includes(ctx.product)));
  if (scoped.length) return { allowed: true, teams: names };
  return { allowed: false, reason: `${names.join(', ')} cannot ${action} in ${area.replace('_', ' ')}${ctx.product ? ` for ${ctx.product}` : ''}`, teams: names };
}

export async function assertCan(user: AuthUser, area: Area, action: Action, ctx: Ctx = {}) {
  const r = await can(user, area, action, ctx);
  if (!r.allowed) throw new ForbiddenError(r.reason || 'Not allowed');
  return r;
}

/**
 * May the user use a system capability? `builtin` is today's check (it always applies). When a custom action maps to the
 * capability, a user in teams also needs one of those actions on the resource's area (custom area when assigned).
 * Break-glass (fix session) and testing mode pass as in can(); they are not configurable.
 */
export async function capable(user: AuthUser, cap: Capability, ctx: Ctx & { area?: Area }, builtin: () => Promise<boolean> | boolean = () => true): Promise<{ allowed: boolean; reason?: string }> {
  if (!(await builtin())) return { allowed: false, reason: 'Not allowed' };
  const ws = await workspaceOf(ctx) || (user as any).tenant?.id;
  if (!ws) return { allowed: true };
  const cfg = await getConfig(ws);
  const gates = cfg.model.actions.filter(a => a.capabilities.includes(cap));
  if (!gates.length || !cfg.enabled) return { allowed: true };
  if (!(await teamsOf(ws, user, cfg)).length) return { allowed: true };
  const area = ctx.area || 'products';
  for (const g of gates) if ((await can(user, area, g.key as Action, { ...ctx, workspaceId: ws })).allowed) return { allowed: true };
  const label = CAPABILITIES.find(c => c.key === cap)!.label.toLowerCase();
  return { allowed: false, reason: `You need ${gates.map(g => g.label).join(' or ')} to ${label}` };
}

/** May the user see the decision inputs of an execution (capability view_inputs, area of its rule / flow). */
export async function inputsVisible(user: AuthUser, e: { ruleId?: string | null; flowId?: string | null; lineage?: any }): Promise<boolean> {
  const topicId = e.lineage?.topicId;                                          // a product called by its id has no rule or flow
  const ty = e.ruleId ? 'rule' : e.flowId ? 'decision_flow' : topicId ? 'topic' : '';
  const id = (e.ruleId || e.flowId || topicId) as string | undefined;
  if (!ty || !id) return true;
  const a = await areaOf(ty, id);
  return (await capable(user, 'view_inputs', { area: a.area, projectId: a.projectId, product: a.product, topicId: a.topicId ?? null, tags: a.tags, resourceType: ty, resourceId: id })).allowed;
}

export async function assertCapable(user: AuthUser, cap: Capability, ctx: Ctx & { area?: Area }, builtin?: () => Promise<boolean> | boolean) {
  const r = await capable(user, cap, ctx, builtin);
  if (!r.allowed) throw new ForbiddenError(r.reason || 'Not allowed');
}

/** What the signed-in user may do, area by area (for menus and buttons). */
export async function mine(workspaceId: string, user: AuthUser) {
  const cfg = await getConfig(workspaceId);
  const teams = await teamsOf(workspaceId, user, cfg);
  // same answers as can() for every area and action, with the member, fix session and testing mode read once
  const m = await prisma.workspaceMember.findFirst({ where: { workspaceId, userId: user.userId } });
  const fix = m ? await (await import('./breakglass.service.js')).activeSession(workspaceId, user.userId).catch(() => null) : null;
  const all = !!fix || await (await import('./testmode.service.js')).adminBypass(user, workspaceId);
  const out: Record<string, Action[]> = {};
  for (const a of areaKeys(cfg.model)) out[a] = (actionKeys(cfg.model) as Action[]).filter(x => all || (!!m && decide(m as any, teams, cfg.model, a as Area, x, { workspaceId }).allowed));
  const capabilities: Record<string, boolean> = {};
  for (const c of CAPABILITIES) capabilities[c.key] = (await capable(user, c.key, { workspaceId })).allowed;
  // a fix session or an administrator in testing mode may do everything, whatever the teams say
  const everything = !!(await (await import('./breakglass.service.js')).activeSession(workspaceId, user.userId).catch(() => null)) || await (await import('./testmode.service.js')).adminBypass(user, workspaceId);
  return { enabled: cfg.enabled, everything, teams: teams.map(t => ({ id: t.id, name: t.name, products: t.products, projects: t.projects || [], rights: Object.fromEntries(areaKeys(cfg.model).map(a => [a, rightsIn(t, a)])) })), rights: out, capabilities,
    customAreas: teams.length ? cfg.model.areas.map(a => ({ key: a.key, base: a.base, members: a.members })) : [] };
}

/**
 * May the user change this? The project role first (assertProjectAccess, by the caller), then the team's right in the
 * area. People in no team keep what their project role allows, so an organization without teams works as before.
 */
export async function assertTeam(user: AuthUser, area: Area, action: Action, ctx: Ctx & { workspaceId: string }) {
  if ((await teamsOf(ctx.workspaceId, user)).length) await assertCan(user, area, action, ctx);
}

/** Team names of a user for audit entries. */
export async function teamNames(workspaceId: string, user: AuthUser): Promise<string[]> {
  return (await teamsOf(workspaceId, user).catch(() => [])).map(t => t.name);
}

/** Validation sign-off is a separate step before approval in an area when any team of the tenant holds "validate" there. */
export async function needsSignOff(workspaceId: string, area: Area, read?: AccessConfig): Promise<boolean> {
  const cfg = read ?? await getConfig(workspaceId);
  return !!cfg.enabled && cfg.teams.some(t => rightsIn(t, area).includes('validate'));
}
