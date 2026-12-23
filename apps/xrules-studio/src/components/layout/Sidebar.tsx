'use client';

import Link from 'next/link';
import { useOneOpen } from '@/lib/one-open';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  LayoutDashboard, FolderKanban, FileText, Activity, KeyRound, Webhook, ScrollText, ChevronDown, ChevronRight, Workflow, Zap, Settings,
  Database, Layers, Network, BookA, Rows3, GitCompare, BadgeCheck, Timer, ListChecks, Gauge, PieChart, HeartPulse, Bell, History,
  UserCog, Lock, Box, Trash2, Building2, Shield, ChevronLeft, Library, Table2, GitBranch, Search, Wrench, Users, Sparkles, MoreHorizontal,
} from 'lucide-react';
import { useAuth, useProject } from '@/lib/store';
import { useQuery } from '@tanstack/react-query';
import { projectsApi, api } from '@/lib/api';
import { waitingOf } from '@/lib/work';
import { cn } from '@/lib/cn';
import { usePerms } from '@/lib/perms';
import { useApps, appForPath, appHref, navOf, rememberApp, type AppDef } from '@/lib/apps';
import { useMenuFold } from '@/lib/menu-fold';
import { AppIcon } from './AppIcon';

// one icon per page, by its path under the project or the organization
const NAV_ICON: Record<string, any> = { topics: FolderKanban, rules: FileText, library: Library, vocabulary: BookA, 'test-results': ListChecks, simulations: Rows3, compare: GitCompare, 'product-settings': Table2, 'data-sets': Layers, offers: Rows3, optimise: Gauge, why: Search, templates: FileText, drd: Network, tools: Wrench, access: Lock,
  models: Box, scorecards: Layers, adaptive: Activity, bulk: Rows3, bench: Gauge, approvals: BadgeCheck, apis: Zap, flows: Workflow, 'data-flows': Workflow, connections: Database, triggers: Timer, jobs: Timer, releases: ScrollText, environments: Network, 'go-live': ListChecks, 'live-parameters': Gauge, units: GitBranch, bundles: GitBranch,
  monitor: Gauge, 'monitor/decisions': PieChart, 'monitor/data-health': HeartPulse, 'monitor/alerts': Bell, 'monitor/traffic': Activity, 'monitor/explore': Search, dashboards: Gauge, 'audit-trail': History, 'evidence-pack': FileText, executions: History, projects: FolderKanban,
  settings: Building2, 'settings/members': Users, 'settings/safety': Lock, 'settings/ai-models': Sparkles, 'settings/audit': History, 'settings/teams': UserCog, 'settings/access-model': Shield, 'settings/identity': KeyRound, 'settings/api-keys': KeyRound, 'settings/webhooks': Webhook, 'settings/apps': LayoutDashboard, 'settings/deleted': Trash2 };
const iconOf = (path: string) => { const p = path.split('?')[0]; return NAV_ICON[p] || NAV_ICON[p.split('/')[0]] || FileText; };
const SYS_ICON: Record<string, any> = { '/admin': LayoutDashboard, '/admin/tenants': Building2, '/admin/health': Activity, '/admin/operators': Shield, '/admin/audit': ScrollText, '/admin/users': UserCog, '/admin/settings': Settings };
const iconFor = (href: string) => SYS_ICON[href] || (/\/dashboards\/./.test(href) ? Gauge : /[?]view=/.test(href) ? Search : iconOf(href.replace(/^\/p\/[^/]+\//, '').replace(/^\//, '')));

/** `also`: other addresses of the same place, which light up this item */
interface NavItem { href: string; label: string; count?: number; also?: string[] }
/** a named run of pages inside an app; `fold`: closed until opened */
interface Part { id: string; label: string; items: NavItem[]; fold?: boolean }
interface Group { app: Pick<AppDef, 'id' | 'name'>; parts: Part[]; items: NavItem[] }

export function Sidebar() {
  // phones: the menu is a drawer opened from the top bar
  const [navOpen, setNavOpen] = useState(false);
  const [foldedByPerson, toggleFold] = useMenuFold();
  const [find, setFind] = useState('');
  const folded = foldedByPerson && !navOpen;      // the drawer on phones always shows the names
  useEffect(() => { const t = () => setNavOpen(o => !o); window.addEventListener('xrules:nav', t); return () => window.removeEventListener('xrules:nav', t); }, []);
  useEffect(() => { if (!navOpen) return; const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setNavOpen(false); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [navOpen]);
  useOneOpen('menu', navOpen, () => setNavOpen(false));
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
  // approvals waiting for this person, as a plain number beside the menu item: the page opens on the same list, For me
  // from the same feed as the bell, so both always say the same number
  const { data: home } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home'), enabled: level !== 'system', refetchInterval: 60_000, retry: false });

  const { apps: appsVisible } = useApps();
  const { data: pinnedViews = [] } = useQuery({ queryKey: ['pinned-views'], queryFn: () => api.get<any[]>('/platform/list-views/pinned'), retry: false, staleTime: 60_000 });
  const dashScope = currentProject?.id || project;
  const { data: pinnedDash = [] } = useQuery({ queryKey: ['pinned-dash', dashScope], queryFn: () => api.get<any[]>(`/platform/dashboards/pinned?project_id=${dashScope}`), enabled: !!dashScope && level === 'project', retry: false, staleTime: 60_000 });
  const system = level === 'system';
  const sysItems: NavItem[] = [
    { href: '/admin', label: 'Overview' }, { href: '/admin/tenants', label: 'Tenants' }, { href: '/admin/health', label: 'Health' },
    { href: '/admin/operators', label: 'Operators' }, { href: '/admin/audit', label: 'Audit' }, { href: '/admin/users', label: 'Users' }, { href: '/admin/settings', label: 'Settings' },
  ];
  const appHere = system ? undefined : appForPath(pathname, appsVisible, perms);
  useEffect(() => { if (appHere) rememberApp(appHere.id); }, [appHere?.id]);
  const pid = currentProject?.id || project;
  // every app this person has, with its pages, filtered by the same rights
  const groups: Group[] = system ? ((me as any)?.isSystemAdmin ? [{ app: { id: 'admin', name: 'Platform' }, parts: [{ id: 'pages', label: '', items: sysItems }], items: sysItems }] : []) : appsVisible.map(a => {
    const nav = navOf(a, perms).filter(n => !n.project || pid);
    const at = (n: typeof nav[number], path: string) => (n.project ? `/p/${pid}/${path}` : `/${path}`);
    // on a project's own page of an item that opens for all projects, the item is that page, with that project's number
    const item = (n: typeof nav[number]): NavItem => { const own = `/p/${pid}/${n.path}`; const href = pathname === own || pathname.startsWith(`${own}/`) ? own : at(n, n.path); return { href, label: n.label, also: n.also?.map(x => at(n, x)), count: /\/approvals$/.test(href) ? waitingOf(home, href.match(/^\/p\/([^/]+)/)?.[1]) : undefined }; };
    const parts: Part[] = [{ id: 'pages', label: '', items: nav.filter(n => !n.more).map(item) }];
    if (a.id === appHere?.id) {
      // dashboards and saved views pinned to this app's lists stand under its pages
      const LIST_PATH: Record<string, string> = { rules: 'rules', flows: 'flows', apis: 'apis', scorecards: 'scorecards', products: 'topics', tests: 'test-results' };
      const views = (pinnedViews as any[]).filter(v => nav.some(n => n.path.split('?')[0] === LIST_PATH[v.list]));
      const dash = pid ? (pinnedDash as any[]).filter(x => x.pins?.nav) : [];
      if (dash.length) parts.push({ id: 'dash', label: 'Dashboards', items: dash.map(x => ({ href: `/p/${pid}/dashboards/${x.id}`, label: x.name })) });
      if (views.length) parts.push({ id: 'views', label: 'Views', items: views.map(v => { const n = nav.find(x => x.path.split('?')[0] === LIST_PATH[v.list])!; return { href: `${at(n, LIST_PATH[v.list])}?view=${v.id}`, label: v.name }; }) });
    }
    const more = nav.filter(n => n.more).map(item);
    if (more.length) parts.push({ id: `more-${a.id}`, label: 'More', fold: true, items: more });
    return { app: a, parts, items: parts.flatMap(x => x.items) };
  }).filter(g => g.items.length);
  const hereId = system ? 'admin' : appHere?.id;
  const here = groups.find(g => g.app.id === hereId);
  const work: NavItem = system ? { href: '/projects', label: 'Back to work' } : { href: '/my-work', label: 'My work' };
  // the page on screen is lit in its own app only: a page that two apps list is not lit twice
  const lit = bestHref(pathname, [...(system ? [] : [work]), ...(here?.items || [])]);
  // the menu holds the pages of the app on screen; what is typed in its search box finds pages of every app
  const wanted = folded ? '' : find.trim().toLowerCase();
  const hit = (it: NavItem) => it.label.toLowerCase().includes(wanted);
  const found = !wanted ? [] : groups.map(g => g.app.name.toLowerCase().includes(wanted) ? g
    : { ...g, parts: g.parts.map(x => ({ ...x, items: x.items.filter(hit) })).filter(x => x.items.length), items: g.items.filter(hit) }).filter(g => g.items.length);
  const row = (it: NavItem) => <NavRow key={it.href} item={it} active={lit === it.href} folded={folded} />;
  const parts = (g: Group) => g.parts.map(x => x.fold && !wanted ? <NavMore key={x.id} part={x} lit={lit} row={row} folded={folded} unfold={toggleFold} />
    : <div key={x.id}>{x.label && !folded && <div className="nav-label">{x.label}</div>}{x.items.map(row)}</div>);
  return (
    <>
    {navOpen && <div className="fixed inset-0 top-14 z-30 bg-[#161616]/40 sm:hidden" onClick={() => setNavOpen(false)} />}
    <aside aria-label="Menu" onClick={e => {
        // the link itself navigates; the drawer closes after it (closing in the same tick sometimes swallowed the navigation)
        if ((e.target as HTMLElement).closest('a')) { setTimeout(() => setNavOpen(false), 0); setFind(''); }
      }}
      className={cn('shrink-0 bg-white border-r border-[#e0e0e0] flex-col', folded ? 'w-[56px]' : 'w-[252px]',
        navOpen ? 'flex fixed top-14 bottom-0 left-0 z-40 sm:static' : 'hidden sm:flex')}>
      <nav aria-label="Pages" className={cn('nav-body flex-1 min-h-0 overflow-y-auto overflow-x-hidden', folded ? 'px-[7px] py-3' : 'p-3')}>
        {!folded && !system && <div className="relative mb-2"><Search aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#6f6f6f]" />
          <input type="search" aria-label="Search menu" placeholder="Search menu" value={find} onChange={e => setFind(e.target.value)} className="input w-full !pl-9" /></div>}
        {!wanted && <NavHead item={work} name={work.label} icon={system ? <ChevronLeft aria-hidden strokeWidth={1.7} className="h-[18px] w-[18px]" /> : <ListChecks aria-hidden strokeWidth={1.7} className="h-[18px] w-[18px]" />} on={lit === work.href} folded={folded} />}
        {wanted && !found.length && <div className="px-2.5 py-2 text-[13px] text-[#6f6f6f]">No page with this name</div>}
        {found.map(g => <div key={g.app.id}><div className="nav-label">{g.app.name}</div>{parts(g)}</div>)}
        {/* the app on screen and its pages; on a page of no app (My work) the apps this person has */}
        {!wanted && here && <>
          {folded ? <div className="my-2 border-t border-[#e0e0e0]" /> : <div className="nav-here"><AppIcon name={here.app.id} size={18} /><span className="truncate">{here.app.name}</span></div>}
          {parts(here)}</>}
        {!wanted && !here && !system && <>
          {groups.length > 0 && (folded ? <div className="my-2 border-t border-[#e0e0e0]" /> : <div className="nav-label">Apps</div>)}
          {groups.map(g => <NavHead key={g.app.id} item={{ href: appHref(g.app.id), label: g.app.name, count: g.items.reduce((n, it) => n + (it.count || 0), 0) }} name={g.app.name} icon={<AppIcon name={g.app.id} size={folded ? 20 : 18} />} on={false} folded={folded} />)}</>}
      </nav>
      {/* the menu's last row: always in sight, over nothing */}
      <button type="button" onClick={toggleFold} aria-expanded={!folded} aria-label={folded ? 'Expand menu' : 'Collapse menu'} title={folded ? 'Expand menu' : undefined}
        className={cn('hidden sm:flex shrink-0 h-11 items-center gap-2 border-t border-[#e0e0e0] text-[13px] text-[#525252] hover:bg-[#f4f4f4] hover:text-[#161616]', folded ? 'justify-center' : 'px-[22px]')}>
        {folded ? <ChevronRight aria-hidden className="h-[18px] w-[18px]" /> : <><ChevronLeft aria-hidden className="h-[18px] w-[18px]" />Collapse</>}</button>
    </aside>
    </>
  );
}

const Waiting = ({ n }: { n?: number }) => n ? <span className="nav-count" aria-label={`${n} waiting for you`}>{n > 99 ? '99+' : n}</span> : null;

/** A place that is one link: My work, and each app on a page that belongs to none. */
function NavHead({ item, name, icon, on, folded }: { item: NavItem; name: string; icon: React.ReactNode; on: boolean; folded: boolean }) {
  const said = [name, item.count ? `${item.count} waiting for you` : ''].filter(Boolean).join(', ');
  return (
    <Link prefetch={false} href={item.href} aria-current={on ? 'page' : undefined} title={folded ? said : undefined} aria-label={folded ? said : undefined}
      className={cn('nav-app', folded && 'nav-rail', on && 'nav-on')}>
      {icon}{!folded && <><span className="flex-1 truncate">{name}</span><Waiting n={item.count} /></>}
      {folded && !!item.count && <span aria-hidden className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[#da1e28]" />}
    </Link>);
}

/** Pages used less: closed until opened, or until one of them is the page on screen. In the folded menu one button opens the menu. */
function NavMore({ part, lit, row, folded, unfold }: { part: Part; lit: string | null; row: (it: NavItem) => React.ReactNode; folded: boolean; unfold: () => void }) {
  const here = part.items.some(it => it.href === lit);
  const key = `xrules-nav-${part.id}`;
  const [open, setOpen] = useState(false);
  useEffect(() => { try { setOpen(here || localStorage.getItem(key) === '1'); } catch { setOpen(here); } }, [here, key]);
  const toggle = () => { try { localStorage.setItem(key, open ? '0' : '1'); } catch {} setOpen(!open); };
  if (folded) return <>{part.items.filter(it => it.href === lit).map(row)}
    <button type="button" aria-label="More pages" title="More pages" onClick={() => { setOpen(true); unfold(); }} className="nav-row nav-rail"><MoreHorizontal aria-hidden strokeWidth={1.7} className="h-[18px] w-[18px]" /></button></>;
  return (
    <div>
      <button type="button" onClick={toggle} aria-expanded={open} className="nav-row">
        <MoreHorizontal aria-hidden strokeWidth={1.7} className="h-[18px] w-[18px] shrink-0" /><span className="flex-1">{part.label}</span><ChevronDown aria-hidden className={cn('h-3.5 w-3.5 text-[#6f6f6f]', !open && '-rotate-90')} /></button>
      {open && part.items.map(row)}
    </div>
  );
}

function bestHref(pathname: string, items: NavItem[]): string | null {
  const kind = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('kind') : null;
  let best: NavItem | null = null; let bestScore = -1;
  for (const it of items) {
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

function NavRow({ item, active, folded }: { item: NavItem; active: boolean; folded: boolean }) {
  const Icon = iconFor(item.href); const said = [item.label, item.count ? `${item.count} waiting for you` : ''].filter(Boolean).join(', ');
  return (
    <Link prefetch={false} href={item.href} aria-current={active ? 'page' : undefined} title={folded ? said : undefined} aria-label={folded ? said : undefined} className={cn('nav-row', folded && 'nav-rail', active && 'nav-on')}>
      <Icon aria-hidden strokeWidth={1.7} className="h-[18px] w-[18px] shrink-0" />
      {!folded && <><span className="flex-1 truncate" title={item.label.length > 24 ? item.label : undefined}>{item.label}</span><Waiting n={item.count} /></>}
      {folded && !!item.count && <span aria-hidden className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[#da1e28]" />}
    </Link>
  );
}
