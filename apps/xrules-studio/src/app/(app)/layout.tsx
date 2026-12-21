'use client';

import { useEffect, useState } from 'react';
import { AppShell } from '@/components/layout/AppShell';
import { useAuth } from '@/lib/store';
import { RootGate } from '@/components/auth/RootGate';
import { tenantOfPath, appPath, BASE } from '@/lib/tenant-path';

// Studio URLs start with the tenant (/{tenant}/p/...). Here, before any page renders:
//   /                       signed in → /{their tenant}; remembered tenant → /{tenant}/idp; else the e-mail step
//   /{tenant}/...           signed out → /{tenant}/idp; another tenant than the session's → Not found (nothing leaks)
//   /p/..., /settings, ...  (old URLs) → the same page under the session's tenant
//   /admin/idp              platform operators' sign-in
export default function AppLayout({ children }: { children: React.ReactNode }) {
  const token = useAuth((s) => s.token);
  const workspace = useAuth((s: any) => s.workspace);
  const [view, setView] = useState<'wait' | 'gate' | 'missing' | 'app'>('wait');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const { search } = window.location; const pathname = appPath(window.location.pathname);
    const go = (to: string) => window.location.replace(BASE + to);
    const signedIn = !!(localStorage.getItem('xrules_token') || token);
    const mine: string | null = workspace?.slug || null;
    const inUrl = tenantOfPath(pathname);
    let remembered: string | null = null; try { remembered = localStorage.getItem('xrules_last_tenant'); } catch {}
    const next = encodeURIComponent(pathname + search);
    if (pathname === '/admin/idp') { go(`/login?next=${encodeURIComponent('/admin')}`); return; }
    if (pathname === '/') {
      if (signedIn && mine) { go(`/${mine}`); return; }
      if (remembered) { go(`/${remembered}/idp`); return; }
      setView('gate'); return;
    }
    if (!signedIn) { go(inUrl ? `/${inUrl}/idp?next=${next}` : remembered ? `/${remembered}/idp?next=${encodeURIComponent(`/${remembered}${pathname}${search}`)}` : '/'); return; }
    if (pathname.startsWith('/admin')) { setView('app'); return; }
    if (!inUrl) { if (mine) { go(`/${mine}${pathname}${search}`); return; } setView('app'); return; }
    if (mine && inUrl !== mine) { setView('missing'); return; }
    try { localStorage.setItem('xrules_last_tenant', inUrl); } catch {}
    setView('app');
  }, [token, workspace?.slug]);

  if (view === 'wait') return null;
  if (view === 'gate') return <RootGate />;
  if (view === 'missing') return <div className="min-h-screen bg-white flex items-center justify-center p-6 text-[14px] text-[#525252]">Page not found</div>;
  // a page shown inside another (the rule editor in a flow step's panel) comes without the shell
  if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('embed') === '1') return <div className="min-h-screen bg-white">{children}</div>;
  return <AppShell>{children}</AppShell>;
}
