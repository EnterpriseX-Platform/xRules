'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  LayoutDashboard, FolderKanban, FileText, Brain, FlaskConical,
  Activity, KeyRound, Plug, Webhook, ScrollText, Settings,
  ChevronDown, Workflow, Briefcase, ListTree, Zap,
  Database, Layers, Network, BookA, Rows3, GitCompare, BadgeCheck, Timer, ListChecks, Gauge, PieChart, HeartPulse, Bell, History,
  UserCog, Lock, Box, Trash2, Building2, Shield, ChevronLeft, Library, Table2, GitBranch, Search,
} from 'lucide-react';
import { MODULES, TEAM_MENU } from '@/lib/modules';
import { Logo } from '@/components/ui/Logo';
import { useProject } from '@/lib/store';
import { useQuery } from '@tanstack/react-query';
import { projectsApi, api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { usePerms, effectiveRights } from '@/lib/perms';
import { useApps, appOfPath, navOf } from '@/lib/apps';
import { useDevMode } from '@/lib/devmode';

const ICONS: Record<string, any> = { LayoutDashboard, FolderKanban, FileText, Library, Table2, BookA, ListTree, ListChecks, Layers, Box, FlaskConical, Rows3, GitCompare, Zap, Workflow, Database, Timer, BadgeCheck, ScrollText, Gauge, GitBranch, Network, Activity, PieChart, HeartPulse, Bell, History, Search };

interface NavItem { href: string; label: string; icon: any; count?: number }

// Persisted collapse state — survives reloads.
const COLLAPSE_KEY = 'xrules:sidebar:collapsed';
function readCollapsed(): Record<string, boolean> {
  if (typeof window === 'undefined') return {};
  try { return JSON.parse(localStorage.getItem(COLLAPSE_KEY) || '{}'); } catch { return {}; }
}
function writeCollapsed(v: Record<string, boolean>) {
  try { localStorage.setItem(COLLAPSE_KEY, JSON.stringify(v)); } catch {}
}

export function Sidebar() {
  // phones: the menu is a drawer opened from the top bar
  const [navOpen, setNavOpen] = useState(false);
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
  const projBase = `/p/${currentProject?.id || project || '_'}`;

  const perms = usePerms();
  void useDevMode;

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
  // what this person's teams may do (union); admins see all
  const rightsAll = effectiveRights(perms);
  const has = (area: string, acts: string[]) => perms.admin || acts.some(a => rightsAll[area]?.includes(a));
  let areas: { id: string; label: string; items: NavItem[] }[] = [];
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
  } else if (level === 'project') {
    title = currentProject?.name || '';
    // business users see Decisions, Data & vocabulary, Testing, Release & governance (and Monitor when permitted);
    // developer items show in developer view or for integrators
    // developer view is the user's switch (on by default for integrators); business view is five places
    // one menu source: TEAM_MENU filtered by team rights (team × area × action). People in several teams see the union;
    // people without a team get the rights of their tenant role. Hidden, not disabled. Admins may switch to every page.
    const rights = effectiveRights(perms);
    const all = perms.admin;  // admins see every page by their rights; to see a team's view use View as team… in the profile menu
    areas = !all ? [{ id: 'team', label: perms.teams?.length ? perms.teams.map(t => t.name).join(' · ') : '', items: TEAM_MENU
        .filter(it => !it.need || it.need.some(([area, acts]) => acts.some(a => area === '*' ? Object.values(rights).some(l => l?.includes(a)) : rights[area]?.includes(a))))
        .map(it => ({ href: it.org ? it.path : `${projBase}/${it.path}`, label: it.label, icon: ICONS[it.icon] || FileText })) }]
      : MODULES.map(m => ({ id: m.id, label: m.label, items: m.items
        .map(it => ({ href: `${projBase}/${it.path}`, label: it.label, icon: ICONS[it.icon] || FileText })) }))
      .filter(a => a.items.length);
    areas = [
      ...areas,
      ...(perms.admin ? [{ id: 'pset', label: '', items: [{ href: `${projBase}/access`, label: 'Project settings', icon: Lock }] }] : []),
    ];
    foot = { href: '/projects', label: 'Organization', icon: ChevronLeft };
  } else {
    title = '';
    areas = [
      { id: 'home', label: '', items: [
        { href: '/projects', label: 'Projects', icon: FolderKanban },
        { href: '/', label: 'Home', icon: LayoutDashboard },
      ] },
      ...(!has('integration', ['edit', 'approve']) ? [] : [{ id: 'shared', label: 'Shared', items: [
        { href: '/apis',        label: 'REST APIs',   icon: Zap },
        { href: '/triggers',    label: 'Triggers',    icon: Timer },
        { href: '/data-sets',   label: 'Data sets',   icon: Layers },
        { href: '/connections', label: 'Connections', icon: Database },
      ] }]),
      ...(!(has('models', ['edit', 'approve', 'validate']) || has('products', ['edit', 'approve']) || has('integration', ['edit'])) ? [] : [{ id: 'testing', label: 'Testing', items: [
        { href: '/test-results', label: 'Test results', icon: ListChecks },
        { href: '/simulations', label: 'Simulations', icon: Rows3 },
      ] }]),
      ...(!(['models', 'products', 'shared_rules', 'integration', 'release', 'live_params'].some(a => has(a, ['submit', 'approve', 'validate', 'propose'])) || has('audit', ['view'])) ? [] : [{ id: 'approvals', label: '', items: [
        { href: '/approvals', label: 'Approvals', icon: BadgeCheck },
      ] }]),
      ...(!(has('release', ['release']) || has('integration', ['edit']) || has('models', ['edit', 'approve'])) ? [] : [{ id: 'monitor', label: 'Monitor', items: [
        { href: '/monitor',             label: 'Overview',    icon: Gauge },
        { href: '/monitor/traffic',     label: 'API traffic', icon: Activity },
        { href: '/monitor/explore',     label: 'Explore',     icon: Search },
        { href: '/monitor/decisions',   label: 'Decisions',   icon: PieChart },
        { href: '/monitor/data-health', label: 'Data health', icon: HeartPulse },
        { href: '/monitor/alerts',      label: 'Alerts',      icon: Bell },
        { href: '/executions',          label: 'Executions',  icon: History },
      ] }])
    ];
    if (perms.admin) foot = { href: '/settings', label: 'Organization settings', icon: Settings };
  }
  // inside an app (Decision, Model Lab, …): that app's own 4-6 pages, filtered by the same rights
  const appHere = level !== 'system' ? appsVisible.find(a => a.id === appOfPath(pathname)) : undefined;
  if (appHere) {
    const NAV_ICON: Record<string, any> = { topics: FolderKanban, rules: FileText, vocabulary: BookA, 'test-results': ListChecks, simulations: Rows3, models: Box, scorecards: Layers, adaptive: Activity, bulk: Rows3, approvals: BadgeCheck, apis: Zap, flows: Workflow, connections: Database, triggers: Timer, releases: ScrollText, environments: Network, 'go-live': ListChecks, 'live-parameters': Gauge, monitor: Gauge, 'audit-trail': History, 'evidence-pack': FileText, executions: History, settings: Settings, projects: FolderKanban,
      'settings/tenant': Building2, 'settings/teams': UserCog, 'settings/access-model': Shield, 'settings/identity': KeyRound, 'settings/apps': LayoutDashboard, 'settings/deleted': Trash2 };
    const pid = currentProject?.id || project;
    areas = [{ id: 'app', label: appHere.name, items: navOf(appHere, perms)
      .filter(n => !n.project || pid)
      .map(n => ({ href: n.project ? `/p/${pid}/${n.path}` : `/${n.path}`, label: n.label, icon: NAV_ICON[n.path] || NAV_ICON[n.path.split(/[/?]/)[0] === 'monitor' && n.path !== 'monitor' ? 'monitor' : n.path.split(/[/?]/)[0]] || NAV_ICON[n.path.split('/')[0]] || FileText })) }];
    // saved views pinned to this app's lists sit under its pages
    const LIST_PATH: Record<string, string> = { rules: 'rules', flows: 'flows', apis: 'apis', scorecards: 'scorecards', products: 'topics', tests: 'test-results' };
    const navPaths = navOf(appHere, perms).map(n => n.path.split('?')[0]);
    const views = (pinnedViews as any[]).filter(v => navPaths.includes(LIST_PATH[v.list]));
    // dashboards pinned to the side menu
    if (pinnedDash.length && pid) areas.push({ id: 'dash', label: 'Dashboards', items: pinnedDash.filter((x: any) => x.pins?.nav).map((x: any) => ({ href: `/p/${pid}/dashboards/${x.id}`, label: x.name, icon: Gauge })) });
    if (views.length) areas.push({ id: 'views', label: 'Views', items: views.map(v => { const n = navOf(appHere, perms).find(x => x.path.split('?')[0] === LIST_PATH[v.list])!; const base = n.project ? `/p/${pid}/${LIST_PATH[v.list]}` : `/${LIST_PATH[v.list]}`; return { href: `${base}?view=${v.id}`, label: v.name, icon: Search }; }) });
    title = appHere.nav.some(n => n.project) ? (currentProject?.name || '') : '';
    foot = null;  // project switching lives in the header (project menu, All projects) and the launcher
  }
  areas.forEach(a => a.items.forEach(it => { if (/\/approvals$/.test(it.href)) it.count = pending; }));
  ALL_ITEMS = [];
  areas.forEach(a => a.items.forEach(it => ALL_ITEMS.push(it)));
  if (foot) ALL_ITEMS.push(foot);
  void me;
  // narrow screens: icons only
  return (
    <>
    {navOpen && <div className="fixed inset-0 top-12 z-30 bg-[#161616]/40 sm:hidden" onClick={() => setNavOpen(false)} />}
    <aside onClick={e => {
        // go first, then close: closing the drawer in the same tick sometimes swallowed the navigation
        const a = (e.target as HTMLElement).closest('a') as HTMLAnchorElement | null; if (!a) return;
        const href = a.getAttribute('href');
        if (href && href.startsWith('/') && !e.metaKey && !e.ctrlKey && !e.shiftKey && a.target !== '_blank') { e.preventDefault(); router.push(href); }
        setTimeout(() => setNavOpen(false), 0);
      }}
      className={cn('shrink-0 w-[220px] bg-[#f4f4f4] border-r border-[#e0e0e0] flex-col overflow-y-auto overflow-x-hidden',
        navOpen ? 'flex fixed top-12 bottom-0 left-0 z-40 sm:static' : 'hidden sm:flex')}>
      {title && <div className="sticky top-0 z-10 bg-[#f4f4f4] px-4 pt-4 pb-2 text-[14px] font-semibold text-[#161616] truncate" title={title}>{title}</div>}
      <div className="flex-1 py-2">
        {areas.map((a, i) => (
          <div key={a.id} className={cn(i > 0 && 'mt-3 pt-3 border-t border-[#e0e0e0] md:border-0 md:pt-0')}>
            {a.label && <div className="px-4 pb-1 text-[12px] text-[#6f6f6f]">{a.label}</div>}
            {a.items.map(it => <NavRow key={it.href} item={it} pathname={pathname} />)}
          </div>
        ))}
      </div>
      {foot && (
        <div className="py-2 border-t border-[#e0e0e0]">
          <NavRow item={foot} pathname={pathname} />
        </div>
      )}
    </aside>
    </>
  );
}

function NavSection({ id, label, items, pathname }: {
  id: string; label: string; items: NavItem[]; pathname: string;
}) {
  const here = items.some(it => it.href.split('?')[0] !== '/' && pathname.startsWith(it.href.split('?')[0]));
  const [open, setOpen] = useState<boolean>(() => {
    try { const v = localStorage.getItem(`xrules-nav-${id}`); return v === null ? true : v === '1'; } catch { return true; }
  });
  useEffect(() => { if (here) setOpen(true); }, [here]);
  if (!items.length) return null;
  const toggle = () => setOpen(o => { try { localStorage.setItem(`xrules-nav-${id}`, o ? '0' : '1'); } catch {} return !o; });
  return (
    <div className="space-y-0.5">
      <button type="button" onClick={toggle} aria-expanded={open}
        className="w-full px-4 pt-1 pb-0.5 flex items-center justify-between text-[12px] font-semibold text-[#525252] hover:text-[#161616]">
        <span>{label}</span>
        <ChevronDown className={cn('h-3.5 w-3.5 transition-transform', !open && '-rotate-90')} />
      </button>
      {open && <div className="px-2">{items.map((it) => <NavRow key={it.href} item={it} pathname={pathname} />)}</div>}
    </div>
  );
}

let ALL_ITEMS: NavItem[] = [];
function bestHref(pathname: string): string | null {
  const kind = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('kind') : null;
  let best: NavItem | null = null; let bestScore = -1;
  for (const it of ALL_ITEMS) {
    const [path, qs] = it.href.split('?');
    if (!(pathname === path || pathname.startsWith(path + '/'))) continue;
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

function NavRow({ item, pathname }: { item: NavItem; pathname: string }) {
  if (!ALL_ITEMS.includes(item) && !ALL_ITEMS.some(i => i.href === item.href)) ALL_ITEMS.push(item);
  const active = bestHref(pathname) === item.href;
  const Icon = item.icon;
  return (
    <Link prefetch={false} href={item.href} className={cn('nav-row', active && 'nav-row-active')}>
      <Icon className="h-4 w-4 shrink-0" />
      <span className="flex-1 truncate">{item.label}</span>
      {!!item.count && <span className="text-[12px] tabular-nums" aria-label={`${item.count} waiting`}>{item.count}</span>}
    </Link>
  );
}

export function ProjectPicker({ projects, current, onPick }: {
  projects: any[];
  current: any;
  onPick: (p: any) => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    if (open) { document.addEventListener('mousedown', onDoc); document.addEventListener('keydown', onKey); }
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [open]);

  function pick(p: any) {
    onPick(p);
    setOpen(false);
    router.push(`/p/${p.id}/topics`);
  }

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        className="w-full flex items-center gap-2 h-8 px-2 rounded-md border border-border/60 bg-surface hover:border-accent/50 transition-colors text-left"
        onClick={() => setOpen((v) => !v)}
      >
        <span
          className="h-2.5 w-2.5 rounded shrink-0"
          style={{ background: current?.color || 'rgb(var(--c-mint))' }}
        />
        <span className="font-medium text-[13px] truncate">{current?.name || 'No project'}</span>
        <ChevronDown className={cn('ml-auto h-3 w-3 text-subtle transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="absolute z-30 left-0 right-0 mt-1 rounded-md border border-border/60 bg-surface shadow-lg max-h-72 overflow-y-auto">
          <button type="button" onClick={() => { setOpen(false); router.push('/projects'); }} className="w-full flex items-center px-2 h-9 text-left text-[14px] text-[#0f62fe] border-b border-[#e0e0e0] hover:bg-[#e8e8e8]">All projects</button>
          {projects.length === 0 && (
            <div className="px-3 py-2 text-xs text-subtle">No projects</div>
          )}
          {projects.map((p) => {
            const active = p.id === current?.id;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => pick(p)}
                className={cn(
                  'w-full flex items-center gap-2 px-2 py-1.5 text-left text-sm',
                  active ? 'bg-accent/10 text-accent' : 'hover:bg-muted/60',
                )}
              >
                <span
                  className="h-2.5 w-2.5 rounded-full shrink-0"
                  style={{ background: p.color || 'rgb(var(--c-mint))' }}
                />
                <span className="font-medium truncate">{p.name}</span>
                <span className="ml-auto font-mono text-[10px] text-subtle">{p.slug}</span>
              </button>
            );
          })}
          <div className="border-t border-border/60">
            <Link
              href={`/projects`}
              className="block px-2 py-1.5 text-xs text-accent hover:bg-muted/60"
              onClick={() => setOpen(false)}
            >
              Manage projects →
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
