'use client';
// The eight apps of the studio.
// Which apps a person sees comes from their team rights (team × area × action); the mapping below is the default and a
// tenant admin can override it (Organization settings › Apps, stored in the tenant's settings as `apps`).
import { useQuery } from '@tanstack/react-query';
import { tenantApi } from './api';
import { usePerms, effectiveRights, seesAny, type Area, type Perms } from './perms';
import { pageAreas } from './page-view';

export type Need = [string, string[]][];           // any of: [area, any of actions]
/** more: used less, folded under More; admin: administrators only; also: other addresses of the same place, which light up this
 *  item; unless: left out for people with this right, who have the page in another app; view: in a team, shown to whoever sees one
 *  of these areas (without it: the areas of the page, lib/page-view) */
export interface NavItem { label: string; path: string; project?: boolean; need?: Need; more?: boolean; admin?: boolean; also?: string[]; unless?: Need; view?: Area[] }
export interface AppDef { id: string; name: string; purpose: string; path: string; need: Need; adminOnly?: boolean; nav: NavItem[] }

const DECISION: Need = [['products', ['view', 'edit', 'approve']], ['shared_rules', ['view', 'edit', 'approve']]];
// who keeps the data has its pages in two apps. Only teams give View on data and on releases, so nothing changes without teams
const DATA_KEEPERS: Need = [['data', ['view']]];
const HUB: Area[] = ['integration'];
const ANY_AREA = ['products', 'shared_rules', 'models', 'integration', 'release', 'live_params'];

export const DEFAULT_APPS: AppDef[] = [
  { id: 'studio', name: 'Decision', purpose: 'Products, rules, scorecards, tests and simulation', path: 'studio',
    need: [...DECISION, ...DATA_KEEPERS],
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
      { label: 'Rule templates', path: 'templates', project: true, more: true, view: ['products', 'shared_rules'] },
      { label: 'Dependency map', path: 'drd', project: true, more: true },
      // the speed test is opened from Tools
      { label: 'Tools', path: 'tools', project: true, more: true, also: ['bench'] },
      { label: 'Project settings', path: 'access', project: true, more: true, admin: true },
    ] },
  { id: 'models', name: 'Model Lab', purpose: 'Models, PMML, adaptive models, backtests and sign-off', path: 'models',
    need: [['models', ['view', 'edit', 'validate', 'approve']]],
    nav: [
      { label: 'Models', path: 'models', project: true },
      { label: 'Scorecards', path: 'scorecards', project: true },
      { label: 'Adaptive models', path: 'adaptive', project: true },
      { label: 'Backtests', path: 'bulk', project: true },
      { label: 'Sign-off', path: 'approvals', project: true, need: [['models', ['validate', 'approve']]] },
    ] },
  { id: 'approvals', name: 'Approvals', purpose: 'Changes waiting for review and approval', path: 'approvals',
    need: ANY_AREA.map(a => [a, ['approve', 'validate', 'submit', 'propose']] as [string, string[]]).concat([['audit', ['view']]]),
    nav: [
      // one place: what waits and what was decided are tabs of the page
      { label: 'Approvals', path: 'approvals' },
      { label: 'Test results', path: 'test-results', unless: [...DECISION, ...DATA_KEEPERS] },
    ] },
  { id: 'integration', name: 'Integration', purpose: 'Flows, decision APIs, connections, events and keys', path: 'integration',
    need: [['integration', ['view', 'edit', 'approve']], ...DATA_KEEPERS],
    nav: [
      { label: 'Decision APIs', path: 'apis', view: HUB },
      { label: 'Flows', path: 'flows?kind=DECISION', project: true, view: ['integration', 'products'] },
      { label: 'Data sets', path: 'data-sets' },
      { label: 'Data flows', path: 'data-flows', project: true },
      { label: 'Connections', path: 'connections' },
      { label: 'Triggers', path: 'triggers' },
      { label: 'API keys', path: 'settings/api-keys', view: HUB },
      { label: 'Webhooks', path: 'settings/webhooks', view: HUB },
      { label: 'Jobs', path: 'jobs', project: true, more: true },
    ] },
  { id: 'release', name: 'Release Center', purpose: 'Releases, environments, promote, rollback and live settings', path: 'release',
    need: [['release', ['view', 'release', 'approve']], ['live_params', ['view', 'propose', 'approve']]],
    nav: [
      { label: 'Releases', path: 'releases', project: true, also: ['environments'] },
      { label: 'Live settings', path: 'live-parameters', project: true },
      { label: 'Ready to go live?', path: 'go-live', project: true, more: true, view: ['products', 'release'] },
      { label: 'Release units', path: 'units', project: true, more: true, view: ['release'] },
      { label: 'Export / Import', path: 'bundles', project: true, more: true, view: ['release'] },
    ] },
  { id: 'monitor', name: 'Monitor', purpose: 'Live decisions, drift and alerts', path: 'monitor',
    need: [['products', ['view']], ['models', ['view']], ['release', ['release']], ['integration', ['edit']]],
    nav: [
      { label: 'Overview', path: 'monitor' },
      { label: 'Live decisions', path: 'monitor/decisions' },
      { label: 'Dashboards', path: 'dashboards', project: true },
      { label: 'Data health', path: 'monitor/data-health' },
      { label: 'Alerts', path: 'monitor/alerts' },
      { label: 'API traffic', path: 'monitor/traffic' },
      // rule executions of every project, not changes; the name "Change log" waits for an audit query over the organization
      { label: 'Executions across projects', path: 'settings/audit', more: true, admin: true },
    ] },
  { id: 'audit', name: 'Audit', purpose: 'Change history, decision traces and evidence packs', path: 'audit',
    need: [['audit', ['view']]],
    nav: [
      { label: 'Change history', path: 'audit-trail', project: true },
      { label: 'Decision traces', path: 'monitor/explore' },
      { label: 'Evidence pack', path: 'evidence-pack', project: true },
      { label: 'All calls', path: 'executions' },
    ] },
  { id: 'admin', name: 'Admin', purpose: 'Teams, users, rights, sign-in and AI models', path: 'admin', need: [], adminOnly: true,
    nav: [
      { label: 'Projects', path: 'projects' },
      { label: 'People', path: 'settings/members', also: ['settings/roles'] },
      { label: 'Teams', path: 'settings/teams' },
      { label: 'Sign-in', path: 'settings/identity' },
      { label: 'Safety', path: 'settings/safety', also: ['settings/testing', 'settings/break-glass'] },
      { label: 'AI models', path: 'settings/ai-models' },
      { label: 'Organization', path: 'settings', more: true },
      { label: 'Areas and actions', path: 'settings/access-model', more: true },
      { label: 'Apps', path: 'settings/apps', more: true },
      { label: 'Deleted items', path: 'settings/deleted', more: true },
    ] },
];

const hasNeed = (rights: Record<string, string[]>, need: Need) => need.some(([area, acts]) => acts.some(a => rights[area]?.includes(a)));

/** The apps this person may open, in launcher order, with the tenant's overrides applied. */
export function visibleApps(perms: Perms, override?: Partial<Record<string, { need?: Need; hidden?: boolean }>>): AppDef[] {
  const rights = effectiveRights(perms);
  return DEFAULT_APPS
    .map(a => ({ ...a, ...(override?.[a.id]?.need ? { need: override[a.id]!.need! } : {}) }))
    .filter(a => !override?.[a.id]?.hidden)
    .filter(a => (perms.admin || (!a.adminOnly && hasNeed(rights, a.need))) && navOf(a, perms).length > 0);
}
export function navOf(app: AppDef, perms: Perms): NavItem[] {
  const rights = effectiveRights(perms);
  const seen = (n: NavItem) => { const areas = n.view || pageAreas(n.path); return !areas || seesAny(perms, areas); };
  return app.nav.filter(n => seen(n) && (perms.admin || (!n.admin && (!n.need || hasNeed(rights, n.need)))) && !(n.unless && (perms.admin || hasNeed(rights, n.unless))));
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
  if (first === 'data-sets') return inProject ? 'studio' : 'integration';
  if (['topics', 'rules', 'vocabulary', 'library', 'test-results', 'simulations', 'compare', 'product-settings', 'why', 'templates', 'drd', 'offers', 'optimise', 'tools', 'bench', 'access'].includes(first)) return 'studio';
  if (['models', 'scorecards', 'adaptive', 'bulk'].includes(first)) return 'models';
  if (first === 'approvals') return 'approvals';
  if (['apis', 'flows', 'connections', 'triggers', 'event-triggers', 'datasets', 'data-flows', 'integrations', 'api-docs', 'jobs'].includes(first) || path.startsWith('/settings/api-keys') || path.startsWith('/settings/webhooks')) return 'integration';
  if (['releases', 'environments', 'go-live', 'live-parameters', 'bundles', 'units'].includes(first)) return 'release';
  if (first === 'dashboards' || path.startsWith('/settings/audit')) return 'monitor';
  if (first === 'monitor') return p.startsWith('/monitor/explore') ? 'audit' : 'monitor';
  if (['audit-trail', 'audit', 'evidence-pack', 'executions'].includes(first)) return 'audit';
  if (first === 'settings' || path === '/projects' || path.startsWith('/projects/')) return 'admin';
  return null;
}

/** The app whose menu stands beside a page. When the page belongs to an app this person does not have, it is the first of theirs
 *  that lists the page: test results stay in Approvals for a reviewer without Decision. */
export function appForPath(path: string, apps: AppDef[], perms: Perms): AppDef | undefined {
  const id = appOfPath(path); if (!id) return undefined;
  const page = path.replace(/^\/p\/[^/]+/, '').slice(1);
  return apps.find(a => a.id === id) || apps.find(a => navOf(a, perms).some(n => { const p = n.path.split('?')[0]; return page === p || page.startsWith(`${p}/`); }));
}

const LAST = 'xrules:last-app';
export const rememberApp = (id: string) => { try { localStorage.setItem(LAST, id); } catch {} };
export const lastApp = () => { try { return localStorage.getItem(LAST) || ''; } catch { return ''; } };
/** The app's own URL: /{tenant}/studio, /models, /approvals, /integration, /release, /monitor, /audit, /admin (the tenant is added by the link shim). */
// /admin without a tenant is the platform console, so the Admin app link goes through its entry route
export const appHref = (id: string) => id === 'admin' ? '/apps/admin' : `/${id}`;
