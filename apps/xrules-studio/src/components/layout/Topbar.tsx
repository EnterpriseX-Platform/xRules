'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { MessageSquare, Search, Settings, LogOut, Shield, ListChecks, HelpCircle, Menu as MenuIcon } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth, useProject } from '@/lib/store';
import { api, projectsApi } from '@/lib/api';
import { Logo } from '@/components/ui/Logo';
import { AppSwitcher } from './AppSwitcher';
import { ProjectPicker } from './ProjectPicker';
import { isAllProjects } from '@/lib/project-switch';
import { leave } from '@/lib/leave';
import { useOrganization } from './useOrganization';
import { usePerms, useEnvironment } from '@/lib/perms';
import { ActAsMenuItem, ActAsDialog } from './ActAs';
import { Notifications } from './Notifications';
import { useMenuFold } from '@/lib/menu-fold';
import { useOneOpen } from '@/lib/one-open';

export function Topbar() {
  const pathname = usePathname();
  const router = useRouter();
  const qc = useQueryClient();
  const user = useAuth((s) => s.user);
  const clear = useAuth((s) => s.clear);
  const projectId = useProject((s) => s.currentProjectId);
  const setProject = useProject((s) => s.setCurrentProject);
  const perms = usePerms();
  const { data: projects = [] } = useQuery({ queryKey: ['projects'], queryFn: projectsApi.list, retry: false });
  const current = (projects as any[]).find((p: any) => p.id === projectId);
  const [menu, setMenu] = useState(false);
  const [actAs, setActAs] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as any)) setMenu(false); };
    document.addEventListener('mousedown', h); return () => document.removeEventListener('mousedown', h);
  }, []);
  useOneOpen('account', menu, () => setMenu(false));
  const { data: me } = useQuery({ queryKey: ['me'], queryFn: () => api.get<any>('/auth/me'), staleTime: 60_000 });
  const isSys = !!(me as any)?.isSystemAdmin;
  const name = user?.name || user?.email?.split('@')[0] || '';
  const initials = name.slice(0, 2).toUpperCase() || 'A';
  const role = perms.role ? perms.role[0] + perms.role.slice(1).toLowerCase() : '';
  // pages of one project, and those that show every project's rows, have the project menu
  const byProject = pathname.startsWith('/p/') ? !!current : isAllProjects(pathname) && (projects as any[]).length > 0;
  const { name: envName, production: envProd } = useEnvironment();
  const [folded] = useMenuFold();
  const hasMenu = pathname !== '/';
  const orgName = useOrganization();

  return (
    <header className="relative z-[45] h-14 shrink-0 bg-[#161616] text-white flex items-center">
      {/* the app switcher and the logo stand over the side menu, as wide as the open menu is */}
      {hasMenu && <button type="button" aria-label="Menu" className="sm:hidden h-14 w-12 shrink-0 flex items-center justify-center hover:bg-[#262626]" onClick={() => window.dispatchEvent(new CustomEvent('xrules:nav'))}><MenuIcon aria-hidden className="h-5 w-5" /></button>}
      <div className={`h-full shrink-0 flex items-center sm:border-r border-[#393939] ${hasMenu && folded ? '' : 'sm:w-[252px]'}`}>
        {!pathname.startsWith('/admin') && <AppSwitcher />}
        <Link href="/" aria-label="All apps" title="All apps" className="h-full flex items-center gap-2.5 px-1 sm:pr-4 text-white hover:text-white hover:no-underline">
          <Logo className="shrink-0 h-[30px] w-[30px]" />
          <span className="hidden sm:inline text-[16px] font-semibold">xRules</span>
        </Link>
      </div>
      <nav className="h-full flex-1 flex items-center gap-2 pl-3 sm:pl-4 min-w-0" aria-label="Location">
        {pathname.startsWith('/admin') ? <Fact label="Console" value="Platform" />
          : byProject && <ProjectPicker projects={projects as any[]} current={current} onPick={(p) => setProject(p.id)} />}
        {envName && <Fact label="Environment" value={envName} warn={envProd} title={envProd ? 'Production: read-only except live settings and rollback' : undefined} />}
      </nav>

      <button type="button" onClick={openSearch} className="hidden min-[900px]:flex h-10 w-[min(380px,30vw)] shrink-0 ml-4 px-3 items-center gap-2.5 rounded-lg border border-[#525252] bg-[#262626] text-left text-[13px] text-[#c6c6c6] hover:bg-[#333333]">
        <Search aria-hidden className="h-4 w-4 shrink-0" /><span className="flex-1 truncate">Search rules, flows, APIs</span><kbd className="font-sans text-[12px]">⌘K</kbd></button>
      <div className="h-full shrink-0 flex items-center gap-1 pl-3">
        <button type="button" className={`${ICON} min-[900px]:hidden`} aria-label="Search" title="Search (⌘K)" onClick={openSearch}><Search aria-hidden className="h-5 w-5" strokeWidth={1.6} /></button>
        <Notifications />
        <button type="button" className={`${ICON} max-sm:hidden`} aria-label="Assistant" title="Assistant (⌘;)"
          onClick={() => window.dispatchEvent(new CustomEvent('xrules:toggle-assistant'))}><MessageSquare aria-hidden className="h-5 w-5" strokeWidth={1.6} /></button>
      </div>

      <div className="relative shrink-0 pl-1.5 pr-3 sm:pr-5" ref={ref}>
        <button type="button" onClick={() => setMenu(m => !m)} aria-haspopup="menu" aria-expanded={menu} aria-label={`Account: ${name}`} title={name}
          className="block h-9 w-9 rounded-full bg-[#d0e2ff] text-[#002d9c] text-[13px] font-semibold text-center">{initials}</button>
        {menu && (
          <div role="menu" className="absolute right-3 sm:right-5 top-11 z-50 w-64 bg-white text-[#161616]">
            <div className="px-4 py-3 border-b border-[#e0e0e0]">
              <div className="text-[14px] truncate">{name}</div>
              <div className="text-[12px] text-[#6f6f6f] truncate">{user?.email}</div>
              {(role || orgName) && <div className="text-[12px] text-[#6f6f6f] truncate">{[role, orgName].filter(Boolean).join(' · ')}</div>}
            </div>
            <button role="menuitem" type="button" onClick={() => { setMenu(false); leave(() => router.push('/my-work')); }} className="w-full flex items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><ListChecks className="h-4 w-4" />My work</button>
            <button role="menuitem" type="button" onClick={() => { setMenu(false); leave(() => router.push('/settings')); }} hidden={!perms.admin} className="w-full flex items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><Settings className="h-4 w-4" />Organization settings</button>
            <button role="menuitem" type="button" onClick={() => { setMenu(false); leave(() => router.push('/help')); }} className="w-full flex items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><HelpCircle className="h-4 w-4" />Help</button>
            <button role="menuitem" type="button" onClick={() => { setMenu(false); window.dispatchEvent(new CustomEvent('xrules:toggle-assistant')); }} className="w-full flex sm:hidden items-center gap-2 px-4 h-10 text-[14px] hover:bg-[#f4f4f4]"><MessageSquare className="h-4 w-4" />Assistant</button>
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

const ICON = 'relative h-10 w-10 shrink-0 flex items-center justify-center rounded-lg text-white hover:bg-[#333333]';
const openSearch = () => window.dispatchEvent(new CustomEvent('xrules:open-palette'));

/** A name over its value, in the frame of the project menu. */
function Fact({ label, value, warn, title }: { label: string; value: string; warn?: boolean; title?: string }) {
  return (
    <span title={title || value} className={`h-10 px-3 flex-col justify-center rounded-lg border min-w-0 whitespace-nowrap ${warn ? 'flex border-[#ff8389] text-[#ffb3b8]' : `${label === 'Environment' ? 'hidden lg:flex' : 'flex'} border-[#525252] bg-[#262626]`}`}>
      <span className="text-[11px] leading-[14px] text-[#c6c6c6]">{label}</span><span className="text-[13px] leading-[18px] font-semibold truncate max-w-[220px]">{value}</span></span>
  );
}
