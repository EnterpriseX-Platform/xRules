'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  LayoutDashboard, FolderKanban, FileText, Activity, KeyRound, Webhook, ScrollText, Settings, ChevronDown, Workflow, Zap,
  Database, Layers, Network, BookA, Rows3, GitCompare, BadgeCheck, Timer, ListChecks, Gauge, PieChart, HeartPulse, Bell, History,
  UserCog, Lock, Box, Trash2, Building2, Shield, ChevronLeft, Library, Table2, GitBranch, Search, Wrench, Users, Sparkles, MoreHorizontal, PanelLeftClose, PanelLeftOpen,
} from 'lucide-react';
import { useAuth, useProject } from '@/lib/store';
import { useQuery } from '@tanstack/react-query';
import { projectsApi, api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { usePerms } from '@/lib/perms';
import { useApps, appHref, appOfPath, navOf } from '@/lib/apps';
import { isAllProjects } from '@/lib/project-switch';

// one icon per page, by its path under the project or the organization
const NAV_ICON: Record<string, any> = { topics: FolderKanban, rules: FileText, library: Library, vocabulary: BookA, 'test-results': ListChecks, simulations: Rows3, compare: GitCompare, 'product-settings': Table2, 'data-sets': Layers, offers: Rows3, optimise: Gauge, why: Search, templates: FileText, drd: Network, tools: Wrench, access: Lock,
  models: Box, scorecards: Layers, adaptive: Activity, bulk: Rows3, bench: Gauge, approvals: BadgeCheck, apis: Zap, flows: Workflow, connections: Database, triggers: Timer, jobs: Timer, releases: ScrollText, environments: Network, 'go-live': ListChecks, 'live-parameters': Gauge, units: GitBranch, bundles: GitBranch,
  monitor: Gauge, 'monitor/decisions': PieChart, 'monitor/data-health': HeartPulse, 'monitor/alerts': Bell, 'monitor/traffic': Activity, 'monitor/explore': Search, dashboards: Gauge, 'audit-trail': History, 'evidence-pack': FileText, executions: History, projects: FolderKanban,
  settings: Building2, 'settings/members': Users, 'settings/safety': Lock, 'settings/ai-models': Sparkles, 'settings/audit': History, 'settings/teams': UserCog, 'settings/access-model': Shield, 'settings/identity': KeyRound, 'settings/api-keys': KeyRound, 'settings/webhooks': Webhook, 'settings/apps': LayoutDashboard, 'settings/deleted': Trash2 };
const iconOf = (path: string) => { const p = path.split('?')[0]; return NAV_ICON[p] || NAV_ICON[p.split('/')[0]] || FileText; };
const APP_ICON: Record<string, any> = { studio: FolderKanban, models: Box, approvals: BadgeCheck, integration: Workflow, release: ScrollText, monitor: Gauge, audit: History, admin: Settings };

/** `also`: other addresses of the same place, which light up this item */
interface NavItem { href: string; label: string; icon: any; count?: number; also?: string[] }

/** The menu folded to its icons. The person decides; no page folds it. Kept in this browser for each account. */
function useFolded(): [boolean, () => void] {
  const user = useAuth(s => s.user?.id || s.user?.email || '');
  const key = `xrules:menu-folded:${user}`;
  const [folded, setFolded] = useState(false);
  useEffect(() => { try { setFolded(localStorage.getItem(key) === '1'); } catch {} }, [key]);
  return [folded, () => setFolded(f => { try { if (f) localStorage.removeItem(key); else localStorage.setItem(key, '1'); } catch {} return !f; })];
}

export function Sidebar() {
  // phones: the menu is a drawer opened from the top bar
  const [navOpen, setNavOpen] = useState(false);
  const [foldedByPerson, toggleFold] = useFolded();
  const folded = foldedByPerson && !navOpen;      // the drawer on phones always shows the names
  useEffect(() => { const t = () => setNavOpen(o => !o); window.addEventListener('xrules:nav', t); return () => window.removeEventListener('xrules:nav', t); }, []);
  useEffect(() => { if (!navOpen) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [navOpen]);
  const pathname = usePathname();
  const router = useRouter();
  const project = useProject((s) => s.currentProjectId);
  const setProject = useProject((s) => s.setCurrentProject);

  const { data: projects } = useQuery({
    queryKey: ['projects'],
    queryFn: projectsApi.list,
    retry: false,
  });

  // Follow the project in the URL; drop a stored project that no longer exists
  useEffect(() => {
    if (!projects?.length) return;
    const fromUrl = pathname.match(/^\/p\/([^/]+)/)?.[1];
    const urlProject = fromUrl && projects.find((p: any) => p.id === fromUrl || p.slug === fromUrl);
    // an old link with the project's slug: show the CUID in the address bar instead
    if (urlProject && fromUrl !== urlProject.id) router.replace(pathname.replace(`/p/${fromUrl}`, `/p/${urlProject.id}`) + window.location.search);
    if (urlProject && urlProject.id !== project) { setProject(urlProject.id); return; }
    if (!project || !projects.some((p: any) => p.id === project)) setProject(projects[0].id);
  }, [projects, project, setProject, pathname]);

  const currentProject = projects?.find((p: any) => p.id === project);

  const perms = usePerms();

  // Which level the page belongs to: system (/admin), project (/p/<cuid>) or organization (everything else)
  const level: 'system' | 'project' | 'org' = pathname.startsWith('/admin') ? 'system' : pathname.startsWith('/p/') ? 'project' : 'org';
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api.get<any>('/auth/me'), staleTime: 60_000 });
  // approvals waiting, as a plain number beside the menu item (one per change, like the Approvals page counts them)
  const reviewScope = level === 'project' ? (currentProject?.id || project) : '_all';
  // the one count of approvals waiting (same source as home and the inbox)
  const { data: rc } = useQuery({ queryKey: ['reviews', 'counts', reviewScope], queryFn: () => api.get<any>(`/platform/reviews/counts?project_id=${reviewScope}`), enabled: level !== 'system' && !!reviewScope, staleTime: 30_000, refetchInterval: 60_000, retry: false });
  const pending = rc?.waiting ?? 0;

  const { apps: appsVisible } = useApps();
  const { data: pinnedViews = [] } = useQuery({ queryKey: ['pinned-views'], queryFn: () => api.get<any[]>('/platform/list-views/pinned'), retry: false, staleTime: 60_000 });
  const dashScope = currentProject?.id || project;
  const { data: pinnedDash = [] } = useQuery({ queryKey: ['pinned-dash', dashScope], queryFn: () => api.get<any[]>(`/platform/dashboards/pinned?project_id=${dashScope}`), enabled: !!dashScope && level === 'project', retry: false, staleTime: 60_000 });
  let areas: { id: string; label: string; items: NavItem[]; fold?: boolean }[] = [];
  let title = '';
  let foot: NavItem | null = null;
  if (level === 'system' && !(me as any)?.isSystemAdmin) {
    title = ''; areas = [];
  } else if (level === 'system') {
    title = 'Platform';
    areas = [{ id: 'sys', label: '', items: [
      { href: '/admin', label: 'Overview', icon: LayoutDashboard },
      { href: '/admin/tenants', label: 'Tenants', icon: Building2 },
      { href: '/admin/health', label: 'Health', icon: Activity },
      { href: '/admin/operators', label: 'Operators', icon: Shield },
      { href: '/admin/audit', label: 'Audit', icon: ScrollText },
      { href: '/admin/users', label: 'Users', icon: UserCog },
      { href: '/admin/settings', label: 'Settings', icon: Settings },
    ] }];
    foot = { href: '/projects', label: 'Back to app', icon: ChevronLeft };
  } else {
    // a page of no app (My work, the launcher) or of an app this person does not have: their work and their apps
    areas = [{ id: 'me', label: '', items: [{ href: '/my-work', label: 'My work', icon: ListChecks }] },
      { id: 'apps', label: 'Apps', items: appsVisible.map(a => ({ href: appHref(a.id), label: a.name, icon: APP_ICON[a.id] || FolderKanban })) }].filter(a => a.items.length);
    if (level === 'project') title = currentProject?.name || '';
  }
  // inside an app (Decision, Model Lab, …): that app's own 4-6 pages, filtered by the same rights
  const appHere = level !== 'system' ? appsVisible.find(a => a.id === appOfPath(pathname)) : undefined;
  if (appHere) {
    const pid = currentProject?.id || project;
    const nav = navOf(appHere, perms).filter(n => !n.project || pid);
    const at = (n: typeof nav[number], path: string) => (n.project ? `/p/${pid}/${path}` : `/${path}`);
    const item = (n: typeof nav[number]) => ({ href: at(n, n.path), label: n.label, icon: iconOf(n.path), also: n.also?.map(x => at(n, x)) });
    areas = [{ id: 'app', label: appHere.name, items: nav.filter(n => !n.more).map(item) }];
    // saved views pinned to this app's lists sit under its pages
    const LIST_PATH: Record<string, string> = { rules: 'rules', flows: 'flows', apis: 'apis', scorecards: 'scorecards', products: 'topics', tests: 'test-results' };
    const navPaths = navOf(appHere, perms).map(n => n.path.split('?')[0]);
    const views = (pinnedViews as any[]).filter(v => navPaths.includes(LIST_PATH[v.list]));
    // dashboards pinned to the side menu
    if (pinnedDash.length && pid) areas.push({ id: 'dash', label: 'Dashboards', items: pinnedDash.filter((x: any) => x.pins?.nav).map((x: any) => ({ href: `/p/${pid}/dashboards/${x.id}`, label: x.name, icon: Gauge })) });
    if (views.length) areas.push({ id: 'views', label: 'Views', items: views.map(v => { const n = navOf(appHere, perms).find(x => x.path.split('?')[0] === LIST_PATH[v.list])!; const base = n.project ? `/p/${pid}/${LIST_PATH[v.list]}` : `/${LIST_PATH[v.list]}`; return { href: `${base}?view=${v.id}`, label: v.name, icon: Search }; }) });
    const more = nav.filter(n => n.more).map(item);
    if (more.length) areas.push({ id: `more-${appHere.id}`, label: 'More', fold: true, items: more });
    // pages of all projects say so; the name of one project stands over pages and links of that project
    title = isAllProjects(pathname) ? 'All projects' : appHere.nav.some(n => n.project) ? (currentProject?.name || '') : '';
    foot = null;  // project switching lives in the header (project menu, All projects) and the launcher
  }
  areas.forEach(a => a.items.forEach(it => { if (/\/approvals$/.test(it.href)) it.count = pending; }));
  ALL_ITEMS = [];
  areas.forEach(a => a.items.forEach(it => ALL_ITEMS.push(it)));
  if (foot) ALL_ITEMS.push(foot);
  return (
    <>
    {navOpen && <div className="fixed inset-0 top-12 z-30 bg-[#161616]/40 sm:hidden" onClick={() => setNavOpen(false)} />}
    <aside aria-label="Menu" onClick={e => {
        // the link itself navigates; the drawer closes after it (closing in the same tick sometimes swallowed the navigation)
        if ((e.target as HTMLElement).closest('a')) setTimeout(() => setNavOpen(false), 0);
      }}
      className={cn('shrink-0 bg-[#f4f4f4] border-r border-[#e0e0e0] flex-col', folded ? 'w-[48px]' : 'w-[220px]',
        navOpen ? 'flex fixed top-12 bottom-0 left-0 z-40 sm:static' : 'hidden sm:flex')}>
      <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden">
      {title && !folded && <div className="sticky top-0 z-10 bg-[#f4f4f4] px-4 pt-4 pb-2 text-[14px] font-semibold text-[#161616] truncate" title={title}>{title}</div>}
      <div className="py-2">
        {areas.map((a, i) => (
          <div key={a.id} className={cn(i > 0 && (folded ? 'mt-2 pt-2 border-t border-[#e0e0e0]' : 'mt-3 pt-3 border-t border-[#e0e0e0] md:border-0 md:pt-0'))}>
            {a.fold ? <NavSection id={a.id} label={a.label} items={a.items} pathname={pathname} folded={folded} /> : <>
              {a.label && !folded && <div className="px-4 pb-1 text-[12px] text-[#6f6f6f]">{a.label}</div>}
              {a.items.map(it => <NavRow key={it.href} item={it} pathname={pathname} folded={folded} />)}</>}
          </div>
        ))}
      </div>
      </div>
      <div className="shrink-0 border-t border-[#e0e0e0]">
        {foot && <NavRow item={foot} pathname={pathname} folded={folded} />}
        <button type="button" aria-expanded={!folded} aria-label={folded ? 'Open menu' : 'Fold menu'} title={folded ? 'Open menu' : undefined} onClick={toggleFold}
          className={cn('w-full h-10 hidden sm:flex items-center gap-2.5 text-[14px] text-[#525252] hover:text-[#161616] hover:bg-[#e8e8e8]', folded ? 'justify-center' : 'px-4')}>
          {folded ? <PanelLeftOpen aria-hidden className="h-4 w-4 shrink-0" /> : <><PanelLeftClose aria-hidden className="h-4 w-4 shrink-0" />Fold menu</>}
        </button>
      </div>
    </aside>
    </>
  );
}

/** Pages used less: closed until opened, or until one of them is the page on screen. */
function NavSection({ id, label, items, pathname, folded }: { id: string; label: string; items: NavItem[]; pathname: string; folded: boolean }) {
  const here = items.some(it => bestHref(pathname) === it.href);
  const key = `xrules-nav-${id}`;
  const [open, setOpen] = useState(false);
  useEffect(() => { try { setOpen(here || localStorage.getItem(key) === '1'); } catch { setOpen(here); } }, [here, key]);
  const toggle = () => { try { localStorage.setItem(key, open ? '0' : '1'); } catch {} setOpen(!open); };
  return (
    <div>
      <button type="button" onClick={toggle} aria-expanded={open} aria-label={label} title={folded ? label : undefined} className={cn('w-full h-8 flex items-center text-[12px] text-[#6f6f6f] hover:text-[#161616] hover:bg-[#e8e8e8]', folded ? 'justify-center' : 'px-4 justify-between')}>
        {folded ? <MoreHorizontal aria-hidden className="h-4 w-4" /> : <><span>{label}</span><ChevronDown aria-hidden className={cn('h-3.5 w-3.5', !open && '-rotate-90')} /></>}
      </button>
      {open && items.map(it => <NavRow key={it.href} item={it} pathname={pathname} folded={folded} />)}
    </div>
  );
}

let ALL_ITEMS: NavItem[] = [];
function bestHref(pathname: string): string | null {
  const kind = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('kind') : null;
  let best: NavItem | null = null; let bestScore = -1;
  for (const it of ALL_ITEMS) {
    const [main, qs] = it.href.split('?');
    const path = [main, ...(it.also || [])].find(p => pathname === p || pathname.startsWith(p + '/'));
    if (!path) continue;
    const itKind = qs ? new URLSearchParams(qs).get('kind') : null;
    if (itKind && kind && itKind.toLowerCase() !== kind.toLowerCase()) continue;
    const score = path.length * 2 + (itKind && kind ? 1 : 0);
    if (score > bestScore) { best = it; bestScore = score; }
  }
  // pages inside the Integration hub without their own menu item (an API operation's flow) belong to REST APIs
  if (!best && pathname.startsWith('/apis/')) return '/apis';
  if (!best && pathname.startsWith('/settings')) return '/settings';
  if (!best && pathname.startsWith('/projects')) return '/projects';
  return best?.href ?? null;
}

function NavRow({ item, pathname, folded }: { item: NavItem; pathname: string; folded: boolean }) {
  if (!ALL_ITEMS.includes(item) && !ALL_ITEMS.some(i => i.href === item.href)) ALL_ITEMS.push(item);
  const active = bestHref(pathname) === item.href;
  const Icon = item.icon; const waiting = item.count ? `${item.count} waiting` : '';
  return (
    <Link prefetch={false} href={item.href} aria-current={active ? 'page' : undefined} title={folded ? [item.label, waiting].filter(Boolean).join(', ') : undefined} aria-label={folded ? [item.label, waiting].filter(Boolean).join(', ') : undefined}
      className={cn('nav-row', active && 'nav-row-active', folded && '!px-0 !gap-0.5 justify-center')}>
      <Icon aria-hidden className="h-4 w-4 shrink-0" />
      {!folded && <span className="flex-1 truncate">{item.label}</span>}
      {!!item.count && (folded ? <span aria-hidden className="text-[11px] tabular-nums">{item.count}</span> : <span className="text-[12px] tabular-nums" aria-label={waiting}>{item.count}</span>)}
    </Link>
  );
}
