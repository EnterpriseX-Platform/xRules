'use client';
// What the signed-in user may do in the active tenant (from GET /tenant). Screens hide what is not allowed;
// the API enforces the same rules.
import { useQuery } from '@tanstack/react-query';
import { tenantApi } from './api';

export interface Perms { admin: boolean; integrate: boolean; write: boolean; approve: boolean; tune: boolean; role?: string; release?: boolean; models?: boolean; audit?: boolean;
  /** teams the user is in (Organization settings > Teams) and what they may do per area; empty teams = tenant role decides */
  teams?: { id: string; name: string; products: string[] }[]; rights?: Record<string, string[]>;
  /** system capabilities the API grants this user (access model custom actions map to them) */
  capabilities?: Record<string, boolean> }
const NONE: Perms = { admin: false, integrate: false, write: false, approve: false, tune: false };

export function usePerms(): Perms {
  const { data } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  return data?.perms ? { tune: false, ...data.perms, role: data.role, teams: data.access?.teams || [], rights: data.access?.rights || {}, capabilities: data.access?.capabilities || {} } : NONE;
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
  if (p.write) { add('products', 'edit', 'submit'); add('shared_rules', 'edit', 'submit'); add('models', 'edit', 'submit'); add('live_params', 'propose'); }
  if (p.approve) { add('products', 'approve'); add('shared_rules', 'approve'); add('models', 'approve'); add('integration', 'approve'); add('live_params', 'approve'); }
  if (p.integrate) add('integration', 'edit', 'submit');
  if (p.release || p.admin) add('release', 'release');
  if (p.audit || p.admin) add('audit', 'view');
  return r;
}
