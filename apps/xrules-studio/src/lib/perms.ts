'use client';
// What the signed-in user may do in the active tenant (from GET /tenant). Screens hide what is not allowed;
// the API enforces the same rules.
import { useQuery } from '@tanstack/react-query';
import { tenantApi } from './api';

export interface TeamRights { id: string; name: string; products: string[]; projects?: string[]; rights?: Record<string, string[]> }
export interface Perms { admin: boolean; integrate: boolean; write: boolean; approve: boolean; tune: boolean; role?: string; release?: boolean; models?: boolean; audit?: boolean;
  /** teams the user is in (Organization settings > Teams) and what they may do per area; empty teams = tenant role decides */
  teams?: TeamRights[]; rights?: Record<string, string[]>;
  /** areas an admin made for chosen projects, products, rules or flows: an item in one is checked against it */
  customAreas?: { key: string; base: string; members: Record<string, string[]> }[];
  /** fix session, or an administrator in testing mode: nothing is refused */
  everything?: boolean;
  /** system capabilities the API grants this user (access model custom actions map to them) */
  capabilities?: Record<string, boolean> }
const NONE: Perms = { admin: false, integrate: false, write: false, approve: false, tune: false };

export function usePerms(): Perms {
  const { data } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  return data?.perms ? { tune: false, ...data.perms, role: data.role, teams: data.access?.teams || [], rights: data.access?.rights || {}, capabilities: data.access?.capabilities || {}, customAreas: data.access?.customAreas || [], everything: !!data.access?.everything } : NONE;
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
  // capabilities appear as the area 'cap' so a menu item can ask for one: need: [['cap', ['view_monitoring']]]
  if (p.teams?.length) return { ...(p.rights || {}), cap: Object.keys(p.capabilities || {}).filter(k => p.capabilities![k]) };
  const r: Record<string, string[]> = {};
  const add = (area: string, ...acts: string[]) => { r[area] = Array.from(new Set([...(r[area] || []), ...acts])); };
  if (p.write) { add('products', 'edit', 'submit'); add('shared_rules', 'edit', 'submit'); add('models', 'edit', 'submit'); add('data', 'edit'); add('live_params', 'propose'); }
  if (p.approve) { add('products', 'approve'); add('shared_rules', 'approve'); add('models', 'approve'); add('integration', 'approve'); add('live_params', 'approve'); }
  if (p.integrate) add('integration', 'edit', 'submit');
  if (p.release || p.admin) add('release', 'release');
  if (p.audit || p.admin) add('audit', 'view');
  return r;
}

export type Area = 'products' | 'shared_rules' | 'models' | 'data' | 'integration' | 'release' | 'live_params' | 'audit';
export type Act = 'view' | 'use' | 'edit' | 'submit' | 'validate' | 'approve' | 'release' | 'propose';
export interface Where { projectId?: string; product?: string | null; topicId?: string | null; ruleId?: string; flowId?: string; tags?: string[] }

/** May this person do this here? The same decision as the API (services/access.service decide), for buttons and fields. */
export function mayDo(p: Perms, area: Area, action: Act = 'edit', at: Where = {}): boolean {
  if (p.everything) return true;
  if (!p.teams?.length) return p.admin || !!effectiveRights(p)[area]?.includes(action) || action === 'view' || action === 'use';
  let key: string = area;
  if (['models', 'shared_rules', 'products', 'integration'].includes(area)) {
    const m = (k: string, v?: string | null) => (v ? p.customAreas?.find(a => a.members?.[k]?.includes(v)) : undefined);
    key = (m('rules', at.ruleId) || m('flows', at.flowId) || m('topics', at.topicId) || (at.tags || []).map(t => m('tags', t)).find(Boolean) || m('products', at.product) || m('projects', at.projectId))?.key || area;
  }
  const byProduct = area === 'products' || area === 'live_params';
  return p.teams.some(t => (t.rights?.[key] || []).includes(action)
    && (action === 'view' || !at.projectId || !t.projects?.length || t.projects.includes(at.projectId))
    && (!byProduct || !at.product || !t.products?.length || t.products.includes(at.product)));
}
/** const can = useCan({ projectId }); can('products') · can('products', 'approve', { product }) */
export function useCan(base: Where = {}) {
  const p = usePerms();
  return (area: Area, action: Act = 'edit', at: Where = {}) => mayDo(p, area, action, { ...base, ...at });
}
