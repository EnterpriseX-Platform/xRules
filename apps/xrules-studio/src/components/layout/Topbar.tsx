'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { Sparkles, Search, Sun, Moon, ChevronDown, ChevronRight, Settings, LogOut, Shield, Check, ListChecks, HelpCircle, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme, useAuth, useProject } from '@/lib/store';
import { api, projectsApi } from '@/lib/api';
import { Logo } from '@/components/ui/Logo';
import { ProjectPicker } from './ProjectPicker';
import { isAllProjects } from '@/lib/project-switch';
import { leave } from '@/lib/leave';
import { TenantSwitcher } from './TenantSwitcher';
import { usePerms, useEnvironment } from '@/lib/perms';
import { useDevMode } from '@/lib/devmode';
import { ActAsMenuItem, ActAsDialog } from './ActAs';
import { AppSwitcher } from './AppSwitcher';
import { Notifications } from './Notifications';
import { useMenuFold } from '@/lib/menu-fold';

export function Topbar() {
  const pathname = usePathname();
  const router = useRouter();
  const qc = useQueryClient();
  const theme = useTheme((s) => s.theme);
  const toggle = useTheme((s) => s.toggle);
  const user = useAuth((s) => s.user);
  const clear = useAuth((s) => s.clear);
  const projectId = useProject((s) => s.currentProjectId);
  const setProject = useProject((s) => s.setCurrentProject);
  const perms = usePerms();
  void useDevMode;
  const { data: projects = [] } = useQuery({ queryKey: ['projects'], queryFn: projectsApi.list, retry: false });
  const current = (projects as any[]).find((p: any) => p.id === projectId);
  const [menu, setMenu] = useState(false);
  const [actAs, setActAs] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as any)) setMenu(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, []);
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api.get<any>('/auth/me'), staleTime: 60_000 });
  const isSys = !!(me as any)?.isSystemAdmin;
  const name = user?.name || user?.email?.split('@')[0] || '';
  const initials = name.slice(0, 2).toUpperCase() || 'A';
  const role = perms.role ? perms.role[0] + perms.role.slice(1).toLowerCase() : '';
  // pages of one project, and those that show every project's rows, have the project menu
  const byProject = pathname.startsWith('/p/') ? !!current : isAllProjects(pathname) && (projects as any[]).length > 0;
  const { name: envName, production: envProd } = useEnvironment();
  const [folded, toggleFold] = useMenuFold();
  const hasMenu = pathname !== '/';

  return (
    <header className="relative z-40 h-14 shrink-0 bg-white text-[#525252] flex items-center border-b border-[#e0e0e0] shadow-[0_1px_3px_rgba(22,22,22,0.06)]">
      {/* brand block lines up with the sidebar column */}
      <button type="button" aria-label="Menu" className="sm:hidden h-14 w-12 shrink-0 flex items-center justify-center text-[#161616] hover:bg-[#f4f4f4]" onClick={() => window.dispatchEvent(new CustomEvent('xrules:nav'))}>☰</button>
      <div className={`h-full shrink-0 flex items-center gap-1 pr-1 sm:px-2 sm:border-r border-[#e0e0e0] ${hasMenu && !folded ? 'sm:w-[260px]' : ''}`}>
        <AppSwitcher />
        <Link href="/" className="h-9 min-w-0 flex-1 flex items-center gap-2.5 px-2 rounded text-[#161616] hover:bg-[#f4f4f4] hover:no-underline" aria-label="xRules apps">
          <Logo className="h-6 w-6 shrink-0" />
          <span className="hidden sm:inline text-[17px] font-semibold tracking-tight">xRules</span>
        </Link>
        {hasMenu && <button type="button" aria-expanded={!folded} aria-label={folded ? 'Open menu' : 'Fold menu'} title={folded ? 'Open menu' : 'Fold menu'} onClick={toggleFold}
          className="hidden sm:flex h-9 w-9 shrink-0 items-center justify-center rounded text-[#525252] hover:text-[#161616] hover:bg-[#f4f4f4]">
          {folded ? <ChevronsRight aria-hidden className="h-4 w-4" /> : <ChevronsLeft aria-hidden className="h-4 w-4" />}</button>}
      </div>
      <nav className="h-full flex items-center gap-2 pl-1 sm:pl-4 min-w-0 shrink" aria-label="Location">
        {pathname.startsWith('/admin') ? <span className="h-9 px-2 flex items-center text-[14px] font-semibold text-[#161616]">Platform</span> : <TenantSwitcher />}
        {byProject && <>
          <ProjectPicker projects={projects as any[]} current={current} onPick={(p) => setProject(p.id)} />
        </>}
        {envName && <span className={`h-10 px-3 flex-col justify-center rounded border text-[13px] leading-[18px] whitespace-nowrap ${envProd ? 'flex border-[#da1e28] text-[#a2191f]' : 'hidden sm:flex border-[#e0e0e0] text-[#161616]'}`} title={envProd ? 'Production: read-only except live settings and rollback' : undefined}><span className="text-[11px] leading-[14px] text-[#6f6f6f]">Environment</span>{envName}</span>}
      </nav>

      <div className="flex-1 min-w-0 flex justify-center px-1 sm:px-4">
        <button
          className="relative w-full max-w-[440px] hidden md:flex items-center pl-9 pr-12 text-left h-9 rounded bg-white border border-[#e0e0e0] hover:border-[#a8a8a8]"
          onClick={() => window.dispatchEvent(new CustomEvent('xrules:open-palette'))}
        >
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#6f6f6f]" />
          <span className="text-[#6f6f6f] text-[13px] truncate whitespace-nowrap">Search rules, flows, APIs</span>
          <kbd className="absolute right-2 top-1/2 -translate-y-1/2 px-1.5 h-5 flex items-center text-[11px] text-[#6f6f6f] border border-[#e0e0e0] rounded font-sans">⌘K</kbd>
        </button>
      </div>

      <button className="md:hidden h-9 w-9 mr-2 shrink-0 flex items-center justify-center rounded-full border border-[#e0e0e0] hover:bg-[#f4f4f4]" aria-label="Search"
        onClick={() => window.dispatchEvent(new CustomEvent('xrules:open-palette'))}><Search className="h-4 w-4" /></button>

      <Notifications />
      <button className="hidden sm:flex h-9 w-9 mr-2 shrink-0 items-center justify-center rounded-full border border-[#e0e0e0] text-[#525252] hover:bg-[#f4f4f4] hover:text-[#161616]" aria-label="Assistant" title="Assistant (⌘;)"
        onClick={() => window.dispatchEvent(new CustomEvent('xrules:toggle-assistant'))}><Sparkles aria-hidden className="h-4 w-4" /></button>

      <div className="relative h-full" ref={ref}>
        <button type="button" onClick={() => setMenu(m => !m)} aria-haspopup="menu" aria-expanded={menu}
          className="h-full flex items-center gap-2 pl-0 sm:pl-2 pr-2 sm:pr-4 hover:bg-[#f4f4f4] text-left">
          <span className="h-9 w-9 shrink-0 rounded-full bg-[#d0e2ff] text-[#002d9c] text-[13px] font-semibold flex items-center justify-center">{initials}</span>
          <span className="hidden xl:block leading-tight">
            <span className="block text-[13px] text-[#161616] max-w-[140px] truncate">{name}</span>
            {role && <span className="block text-[12px] text-[#6f6f6f]">{role}</span>}
          </span>
          <ChevronDown className="hidden sm:block h-3.5 w-3.5" />
        </button>
        {menu && (
          <div role="menu" className="absolute right-2 top-[52px] z-50 w-64 bg-white text-[#161616]">
            <div className="px-4 py-3 border-b border-[#e0e0e0]">
              <div className="text-[14px] truncate">{name}</div>
              <div className="text-[12px] text-[#6f6f6f] truncate">{user?.email}</div>
            </div>
            <button role="menuitem" type="button" onClick={() => { setMenu(false); leave(() => router.push('/my-work')); }} className="w-full flex items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><ListChecks className="h-4 w-4" />My work</button>
            <button role="menuitem" type="button" onClick={() => { setMenu(false); leave(() => router.push('/settings')); }} hidden={!perms.admin} className="w-full flex items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><Settings className="h-4 w-4" />Organization settings</button>
            <button role="menuitem" type="button" onClick={() => { setMenu(false); leave(() => router.push('/help')); }} className="w-full flex items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><HelpCircle className="h-4 w-4" />Help</button>
            <button role="menuitem" type="button" onClick={() => { setMenu(false); window.dispatchEvent(new CustomEvent('xrules:toggle-assistant')); }} className="w-full flex sm:hidden items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><Sparkles className="h-4 w-4" />Assistant</button>
            <ActAsMenuItem onPick={() => { setMenu(false); setActAs(true); }} />
            {isSys && <button role="menuitem" type="button" onClick={() => { setMenu(false); leave(() => router.push('/admin')); }} className="w-full flex items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><Shield className="h-4 w-4" />System admin</button>}
            <button role="menuitem" type="button" onClick={() => { clear(); qc.clear(); window.location.href = `${process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000'}/auth/sso/logout`; }} className="w-full flex items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><LogOut className="h-4 w-4" />Sign out</button>
          </div>
        )}
      </div>
      {actAs && <ActAsDialog onClose={() => setActAs(false)} />}
    </header>
  );
}
