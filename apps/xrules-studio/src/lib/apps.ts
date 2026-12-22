'use client';
// The eight apps of the studio (approved design: poc/aycap/ux-mocks/LAUNCHER.md).
// Which apps a person sees comes from their team rights (team × area × action); the mapping below is the default and a
// tenant admin can override it (Organization settings › Apps, stored in the tenant's settings as `apps`).
import { useQuery } from '@tanstack/react-query';
import { tenantApi } from './api';
import { usePerms, effectiveRights, type Perms } from './perms';

export type Need = [string, string[]][];           // any of: [area, any of actions]
/** more: used less, folded under More; admin: administrators only */
export interface NavItem { label: string; path: string; project?: boolean; need?: Need; more?: boolean; admin?: boolean }
export interface AppDef { id: string; name: string; purpose: string; path: string; need: Need; adminOnly?: boolean; nav: NavItem[] }

const ANY_AREA = ['products', 'shared_rules', 'models', 'integration', 'release', 'live_params'];

export const DEFAULT_APPS: AppDef[] = [
  { id: 'studio', name: 'Decision', purpose: 'Products, rules, scorecards, tests and simulation', path: 'studio',
    need: [['products', ['view', 'edit', 'approve']], ['shared_rules', ['view', 'edit', 'approve']]],
    nav: [
      { label: 'Products', path: 'topics', project: true },
      { label: 'Rules', path: 'rules', project: true },
      { label: 'Shared rules', path: 'library', project: true },
      { label: 'Data', path: 'vocabulary', project: true },
      { label: 'Test results', path: 'test-results', project: true },
      { label: 'Simulations', path: 'simulations', project: true },
      { label: 'Compare products', path: 'compare', project: true, more: true },
      { label: 'Settings', path: 'product-settings', project: true, more: true },
      { label: 'Data sets', path: 'data-sets', project: true, more: true },
      { label: 'Next best offer', path: 'offers', project: true, more: true },
      { label: 'Strategy optimiser', path: 'optimise', project: true, more: true },
      { label: 'Why this result', path: 'why', project: true, more: true },
      { label: 'Rule templates', path: 'templates', project: true, more: true },
      { label: 'Dependency map', path: 'drd', project: true, more: true },
      { label: 'Tools', path: 'tools', project: true, more: true },
      { label: 'Project settings', path: 'access', project: true, more: true, admin: true },
    ] },
  { id: 'models', name: 'Model Lab', purpose: 'Models, PMML, adaptive models, backtests and sign-off', path: 'models',
    need: [['models', ['view', 'edit', 'validate', 'approve']]],
    nav: [
      { label: 'Models', path: 'models', project: true },
      { label: 'Scorecards', path: 'scorecards', project: true },
      { label: 'Adaptive', path: 'adaptive', project: true },
      { label: 'Backtests', path: 'bulk', project: true },
      { label: 'Sign-off', path: 'approvals', project: true, need: [['models', ['validate', 'approve']]] },
      { label: 'Speed test', path: 'bench', project: true, more: true },
    ] },
  { id: 'approvals', name: 'Approvals', purpose: 'Changes waiting for review and approval', path: 'approvals',
    need: ANY_AREA.map(a => [a, ['approve', 'validate', 'submit', 'propose']] as [string, string[]]).concat([['audit', ['view']]]),
    nav: [
      { label: 'Waiting for me', path: 'approvals' },
      { label: 'Decided', path: 'approvals?tab=History' },
      { label: 'Test results', path: 'test-results' },
    ] },
  { id: 'integration', name: 'Integration', purpose: 'Flows, decision APIs, connections, events and keys', path: 'integration',
    need: [['integration', ['view', 'edit', 'approve']]],
    nav: [
      { label: 'Decision APIs', path: 'apis' },
      { label: 'Flows', path: 'flows?kind=DECISION', project: true },
      { label: 'Data sets', path: 'data-sets' },
      { label: 'Connections', path: 'connections' },
      { label: 'Triggers', path: 'triggers' },
      { label: 'API keys', path: 'settings/api-keys' },
      { label: 'Webhooks', path: 'settings/webhooks', more: true },
      { label: 'Jobs', path: 'jobs', project: true, more: true },
    ] },
  { id: 'release', name: 'Release Center', purpose: 'Releases, environments, promote, rollback and live parameters', path: 'release',
    need: [['release', ['release', 'approve']], ['live_params', ['view', 'propose', 'approve']]],
    nav: [
      { label: 'Releases', path: 'releases', project: true },
      { label: 'Environments', path: 'environments', project: true },
      { label: 'Ready to go live?', path: 'go-live', project: true },
      { label: 'Live settings', path: 'live-parameters', project: true },
      { label: 'Release units', path: 'units', project: true, more: true },
      { label: 'Export / Import', path: 'bundles', project: true, more: true },
    ] },
  { id: 'monitor', name: 'Monitor', purpose: 'Live decisions, drift and alerts', path: 'monitor',
    need: [['products', ['view']], ['models', ['view']], ['release', ['release']], ['integration', ['edit']]],
    nav: [
      { label: 'Overview', path: 'monitor' },
      { label: 'Live decisions', path: 'monitor/decisions' },
      { label: 'Dashboards', path: 'dashboards', project: true },
      { label: 'Drift', path: 'monitor/data-health' },
      { label: 'Alerts', path: 'monitor/alerts' },
      { label: 'API traffic', path: 'monitor/traffic' },
    ] },
  { id: 'audit', name: 'Audit', purpose: 'Change history, decision traces and evidence packs', path: 'audit',
    need: [['audit', ['view']]],
    nav: [
      { label: 'Change history', path: 'audit-trail', project: true },
      { label: 'Decision traces', path: 'monitor/explore' },
      { label: 'Evidence pack', path: 'evidence-pack', project: true },
      { label: 'Executions', path: 'executions' },
    ] },
  { id: 'admin', name: 'Admin', purpose: 'Teams, users, rights, sign-in and AI models', path: 'admin', need: [], adminOnly: true,
    nav: [
      { label: 'Organization', path: 'settings/tenant' },
      { label: 'Projects', path: 'projects' },
      { label: 'Teams', path: 'settings/teams' },
      { label: 'Access model', path: 'settings/access-model' },
      { label: 'Identity provider', path: 'settings/identity' },
      { label: 'Members', path: 'settings/members' },
      { label: 'API keys', path: 'settings/api-keys' },
      { label: 'Webhooks', path: 'settings/webhooks' },
      { label: 'AI models', path: 'settings/ai-models' },
      { label: 'Testing mode', path: 'settings/testing' },
      { label: 'Break-glass', path: 'settings/break-glass' },
      { label: 'Admin audit', path: 'settings/audit' },
      { label: 'Apps', path: 'settings/apps' },
      { label: 'Deleted items', path: 'settings/deleted' },
    ] },
];

const hasNeed = (rights: Record<string, string[]>, need: Need) => need.some(([area, acts]) => acts.some(a => rights[area]?.includes(a)));

/** Someone in no team who may change nothing can still read: the reading apps stay open to them. */
const rightsFor = (perms: Perms) => {
  const r = effectiveRights(perms);
  return perms.teams?.length || !perms.role || Object.values(r).some(l => l.length) ? r : { products: ['view'], shared_rules: ['view'], models: ['view'] };
};
/** The apps this person may open, in launcher order, with the tenant's overrides applied. */
export function visibleApps(perms: Perms, override?: Partial<Record<string, { need?: Need; hidden?: boolean }>>): AppDef[] {
  const rights = rightsFor(perms);
  return DEFAULT_APPS
    .map(a => ({ ...a, ...(override?.[a.id]?.need ? { need: override[a.id]!.need! } : {}) }))
    .filter(a => !override?.[a.id]?.hidden)
    .filter(a => perms.admin || (!a.adminOnly && hasNeed(rights, a.need)));
}
export function navOf(app: AppDef, perms: Perms): NavItem[] {
  const rights = rightsFor(perms);
  return app.nav.filter(n => perms.admin || (!n.admin && (!n.need || hasNeed(rights, n.need))));
}

export function useApps(): { apps: AppDef[]; loading: boolean } {
  const perms = usePerms();
  const { data, isLoading } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  return { apps: data ? visibleApps(perms, (data as any).apps) : [], loading: isLoading };
}

/** Which app a page belongs to, from its path (old URLs keep working and still light up their app). My work and the launcher belong to none. */
export function appOfPath(path: string): string | null {
  const p = path.replace(/^\/p\/[^/]+/, '').replace(/^\/projects\/(?!import|templates)[^/]+/, '') || '/';
  const first = p.split('/')[1] || ''; const inProject = path.startsWith('/p/');
  if (['studio', 'models', 'approvals', 'integration', 'release', 'monitor', 'audit', 'admin'].includes(first) && !inProject) return first === 'monitor' && p.startsWith('/monitor/explore') ? 'audit' : first;
  if (first === 'test-results' && !inProject) return 'approvals';
  if (first === 'data-sets') return inProject ? 'studio' : 'integration';
  if (['topics', 'rules', 'vocabulary', 'library', 'test-results', 'simulations', 'compare', 'product-settings', 'why', 'templates', 'drd', 'offers', 'optimise', 'tools', 'access'].includes(first)) return 'studio';
  if (['models', 'scorecards', 'adaptive', 'bulk', 'bench'].includes(first)) return 'models';
  if (first === 'approvals') return 'approvals';
  if (['apis', 'flows', 'connections', 'triggers', 'event-triggers', 'datasets', 'data-flows', 'integrations', 'api-docs', 'jobs'].includes(first) || path.startsWith('/settings/api-keys') || path.startsWith('/settings/webhooks')) return 'integration';
  if (['releases', 'environments', 'go-live', 'live-parameters', 'bundles', 'units'].includes(first)) return 'release';
  if (first === 'dashboards') return 'monitor';
  if (first === 'monitor') return p.startsWith('/monitor/explore') ? 'audit' : 'monitor';
  if (['audit-trail', 'audit', 'evidence-pack', 'executions'].includes(first)) return 'audit';
  if (first === 'settings' || path === '/projects' || path.startsWith('/projects/')) return 'admin';
  return null;
}

const LAST = 'xrules:last-app';
export const rememberApp = (id: string) => { try { localStorage.setItem(LAST, id); } catch {} };
export const lastApp = () => { try { return localStorage.getItem(LAST) || ''; } catch { return ''; } };
/** The app's own URL: /{tenant}/studio, /models, /approvals, /integration, /release, /monitor, /audit, /admin (the tenant is added by the link shim). */
// /admin without a tenant is the platform console, so the Admin app link goes through its entry route
export const appHref = (id: string) => id === 'admin' ? '/apps/admin' : `/${id}`;
