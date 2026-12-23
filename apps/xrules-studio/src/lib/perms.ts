'use client';
// What the signed-in user may do in the active tenant (from GET /tenant). Screens hide what is not allowed;
// the API enforces the same rules.
import { useQuery } from '@tanstack/react-query';
import { projectsApi, tenantApi } from './api';

export interface TeamRights { id: string; name: string; products: string[]; projects?: string[]; rights?: Record<string, string[]> }
export interface Perms { admin: boolean; integrate: boolean; write: boolean; approve: boolean; tune: boolean; role?: string; release?: boolean; models?: boolean; audit?: boolean;
  /** teams the user is in (Organization settings > Teams) and what they may do per area; empty teams = tenant role decides */
  teams?: TeamRights[]; rights?: Record<string, string[]>;
  /** areas an admin made for chosen projects, products, rules or flows: an item in one is checked against it */
  customAreas?: { key: string; base: string; members: Record<string, string[]> }[];
  /** fix session, or an administrator in testing mode: nothing is refused */
  everything?: boolean;
  /** approval is off: nothing is sent, the same button puts the change live */
  approvalOff?: boolean;
  /** system capabilities the API grants this user (access model custom actions map to them) */
  capabilities?: Record<string, boolean> }
const NONE: Perms = { admin: false, integrate: false, write: false, approve: false, tune: false };

export function usePerms(): Perms {
  const { data } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  return data?.perms ? { tune: false, ...data.perms, role: data.role, teams: data.access?.teams || [], rights: data.access?.rights || {}, capabilities: data.access?.capabilities || {}, customAreas: data.access?.customAreas || [], everything: !!data.access?.everything, approvalOff: (data as any).requireApproval === false } : NONE;
}

/** The environment this studio runs in (QA, UAT, PRODUCTION). Production is read-only except live parameters and rollback. */
export function useEnvironment(): { name: string; production: boolean } {
  const { data } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  const raw = String((data as any)?.environment || '').toUpperCase();
  const production = raw === 'PROD' || raw === 'PRODUCTION';
  return { name: production ? 'PRODUCTION' : raw, production };
}

/** Rights per area for menus and pages. Team members: their teams' rights (union). Others: what their tenant role allows. */
export function effectiveRights(p: Perms): Record<string, string[]> {
  const r: Record<string, string[]> = {};
  const add = (area: string, ...acts: string[]) => { r[area] = Array.from(new Set([...(r[area] || []), ...acts])); };
  if (p.teams?.length) {
    // any right in an area includes View; an area an admin made opens the pages of the area it stands for
    for (const [area, acts] of Object.entries(p.rights || {})) if (acts.length) for (const a of [area, p.customAreas?.find(c => c.key === area)?.base]) if (a) add(a, 'view', ...acts);
    // capabilities appear as the area 'cap' so a menu item can ask for one: need: [['cap', ['view_monitoring']]]
    return { ...r, cap: Object.keys(p.capabilities || {}).filter(k => p.capabilities![k]) };
  }
  if (p.role) for (const a of ['products', 'shared_rules', 'models']) add(a, 'view');   // everyone of the organization may read these
  if (p.write) { add('products', 'edit', 'submit'); add('shared_rules', 'edit', 'submit'); add('models', 'edit', 'submit'); add('data', 'edit'); add('live_params', 'propose'); }
  if (p.approve) { add('products', 'approve'); add('shared_rules', 'approve'); add('models', 'approve'); add('integration', 'approve'); add('live_params', 'approve'); }
  if (p.integrate) add('integration', 'edit', 'submit');
  if (p.release || p.admin) add('release', 'release');
  if (p.audit || p.admin) add('audit', 'view');
  return r;
}

export type Area = 'products' | 'shared_rules' | 'models' | 'data' | 'integration' | 'release' | 'live_params' | 'audit';
export type Act = 'view' | 'edit' | 'submit' | 'validate' | 'approve' | 'release' | 'propose';
export interface Where { projectId?: string; product?: string | null; topicId?: string | null; ruleId?: string; flowId?: string; tags?: string[];
  /** the person's role in the project (ADMIN, EDITOR, VIEWER): it is checked first, a team never widens it */
  role?: string | null }

/** People in no team: the organization role, and for changes the project role (services/access.service byRole). Releases and
 *  changes to integration are also for the administrator of the project (platform/teams assertRight); sending for approval
 *  asks the organization role alone (services/governance.service submit), putting live without approval does not (assertPublisher). */
function byRole(p: Perms, area: Area, action: Act, role?: string | null): boolean {
  if (p.admin || action === 'view') return true;
  if (action === 'approve' || action === 'validate') return p.approve;
  if (area === 'live_params') return action === 'propose' && p.tune;
  if (area === 'release') return !!p.release || role === 'ADMIN';
  if (area === 'audit' || (action !== 'edit' && action !== 'submit')) return false;
  if (area === 'integration') return p.integrate || (role === 'ADMIN' && (action === 'edit' || !!p.approvalOff));
  if (action === 'submit' && !p.approvalOff) return p.write;
  return role ? role !== 'VIEWER' : p.write;
}

/** Whoever may do something in an area may see it. */
const has = (acts: string[] | undefined, action: Act) => !!acts && (acts.includes(action) || (action === 'view' && acts.length > 0));
/** May the person see one of these areas at all? The same answer as the API (services/view), an administrator in a team included.
 *  People in no team are not limited by it. */
export function seesAny(p: Perms, areas: Area[]): boolean {
  if (p.everything || !p.teams?.length) return true;
  const keys: string[] = [...areas, ...(p.customAreas || []).filter(c => areas.includes(c.base as Area)).map(c => c.key)];
  return p.teams.some(t => keys.some(k => has(t.rights?.[k], 'view')));
}

/** May this person do this here? The same decision as the API (services/access.service decide), for buttons and fields. */
export function mayDo(p: Perms, area: Area, action: Act = 'edit', at: Where = {}): boolean {
  if (at.role === 'VIEWER' && !['view', 'approve', 'validate'].includes(action)) return false;
  if (p.everything) return true;
  if (!p.teams?.length) return byRole(p, area, action, at.role);
  let key: string = area;
  if (['models', 'shared_rules', 'products', 'integration'].includes(area)) {
    const m = (k: string, v?: string | null) => (v ? p.customAreas?.find(a => a.members?.[k]?.includes(v)) : undefined);
    key = (m('rules', at.ruleId) || m('flows', at.flowId) || m('topics', at.topicId) || (at.tags || []).map(t => m('tags', t)).find(Boolean) || m('products', at.product) || m('projects', at.projectId))?.key || area;
  }
  const byProduct = area === 'products' || area === 'live_params';
  return p.teams.some(t => has(t.rights?.[key], action)
    && (action === 'view' || !at.projectId || !t.projects?.length || t.projects.includes(at.projectId))
    && (!byProduct || !at.product || !t.products?.length || t.products.includes(at.product)));
}
/** const can = useCan({ projectId }); can('products') · can('products', 'approve', { product }) */
export function useCan(base: Where = {}) {
  const p = usePerms();
  const pid = base.projectId && base.projectId !== '_all' ? base.projectId : undefined;
  // the address may hold the project's short name; teams list ids, and the project role limits what a team may change
  const { data: pr } = useQuery({ queryKey: ['project', pid], queryFn: () => projectsApi.get(pid!), enabled: !!pid, staleTime: 60_000 });
  return (area: Area, action: Act = 'edit', at: Where = {}) => {
    const here = !at.projectId || at.projectId === base.projectId || at.projectId === pr?.id;
    return mayDo(p, area, action, { ...base, ...at, projectId: here ? pr?.id || pid : at.projectId, role: at.role ?? (here ? pr?.myRole : undefined) });
  };
}
/** Flows and their runs. In a team: that team's right on the flow. In no team: the project role decides, as in the API (services/flows.service);
 *  only sending one for approval asks for the area of the flow (services/governance.service submit). */
export function useCanFlow(projectId: string) {
  const p = usePerms(); const can = useCan({ projectId });
  return (flow: FlowRef, action: 'edit' | 'submit' = 'edit', product?: string | null) =>
    can(flowAreaFor(p, flow, action), action, { product, topicId: flow.topicId || undefined, flowId: flow.id, tags: flow.tags || [] });
}
type FlowRef = { id?: string; kind?: string | null; topicId?: string | null; tags?: string[] };
export const flowAreaFor = (p: Perms, f: FlowRef, action: 'edit' | 'submit' = 'edit'): Area => (p.teams?.length || (action === 'submit' && !p.approvalOff) ? flowArea(f) : 'products');
/** Test events go to a real stream: in no team that takes the organization role, not only the project's (routes/events.routes). For people who may edit the trigger. */
export const sendsEvents = (p: Perms): boolean => p.integrate || !!p.everything || !!p.teams?.length;
/** Putting a model version live is an approval in teams; in no team whoever works on models does it, as before. */
export const publishModelAct = (p: Perms): Act => (p.teams?.length ? 'approve' : 'edit');
/** The area a rule is decided in: scorecards with the models, a rule in a product with the product, else shared rules. */
export const ruleArea = (r: { type?: string | null; topicId?: string | null }): Area => /SCORECARD/i.test(String(r?.type || '')) ? 'models' : r?.topicId ? 'products' : 'shared_rules';
/** A decision flow that is a step of a product belongs to the product; every other flow to integration. */
export const flowArea = (f: { kind?: string | null; topicId?: string | null }): Area => f?.topicId && String(f.kind || '').toUpperCase() === 'DECISION' ? 'products' : 'integration';
