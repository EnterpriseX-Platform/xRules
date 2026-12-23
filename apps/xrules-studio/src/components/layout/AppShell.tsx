'use client';
import { useQuery } from '@tanstack/react-query';
import { tenantApi } from '@/lib/api';
import { setAppLocale } from '@/lib/locale';

import { useEffect, useRef } from 'react';
import { usePathname } from 'next/navigation';

import { OperatorBanner } from '@/components/admin/Platform';
import { tenantOfPath } from '@/lib/tenant-path';
import { FixSessionBar } from './FixSessionBar';
import { ActAsBar } from './ActAs';
import { AccountChangedBar } from './AccountChangedBar';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { CommandPalette } from './CommandPalette';
import { Shortcuts } from './Shortcuts';
import { ReadErrors } from './ReadErrors';
import { ViewGate } from './NoView';
import { AssistantPanel } from '@/components/assistant/AssistantPanel';
import { FrameHead, type FrameHeadProps } from '@/components/ui/frame';
import { watchHead } from '@/lib/frame-size';
import { BesideProvider } from '@/components/links/Links';

export function AppShell({ children }: { children: React.ReactNode }) {
  // the organization's locale and currency for dates and numbers
  const { data: tenantL } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current, staleTime: 60_000 });
  setAppLocale((tenantL as any)?.locale, (tenantL as any)?.currency);
  // remembers the scroll position per page (back to a list lands where you were)
  const pathname = usePathname();
  const mainRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const m = mainRef.current; if (!m) return;
    const key = `xrules:scroll:${pathname}`;
    let saved = 0; try { saved = Number(sessionStorage.getItem(key)) || 0; } catch {}
    if (saved) { let tries = 0; const t = setInterval(() => { if (m.scrollHeight > saved + m.clientHeight / 2 || ++tries > 20) { m.scrollTop = saved; clearInterval(t); } }, 100); }
    const on = () => { try { sessionStorage.setItem(key, String(m.scrollTop)); } catch {} };
    m.addEventListener('scroll', on, { passive: true });
    return () => m.removeEventListener('scroll', on);
  }, [pathname]);
  // the sticky head's height, measured here once for every page (--head-h), and the room left under it (--view-h):
  // column names, bulk bars and side panels stick under the head whatever it holds
  useEffect(() => (mainRef.current ? watchHead(mainRef.current) : undefined), []);
  return (
    <BesideProvider>
    <div className="flex flex-col h-screen overflow-hidden bg-bg">
      <AccountChangedBar />
      <ActAsBar />
      <Topbar />
      <FixSessionBar />
      {typeof window !== 'undefined' && tenantOfPath(window.location.pathname) && <OperatorBanner />}
      <div className="flex-1 flex min-h-0">
        {pathname !== "/" && <Sidebar />}
        <main ref={mainRef} className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden bg-bg relative">
          <ReadErrors page={mainRef} />
          <ViewGate>{children}</ViewGate>
        </main>
      </div>
      <CommandPalette />
      <Shortcuts />
      <AssistantPanel />
    </div>
    </BesideProvider>
  );
}

/** FrameHead for pages with a plain title: every prop of FrameHead (tabs, tab and onTab too); `description` is not shown. */
export function PageHeader(p: Omit<FrameHeadProps, 'title' | 'sub'> & { title: string; description?: string }) {
  // page titles carry no explanation line
  const { description: _d, ...rest } = p; void _d;
  return <FrameHead {...rest} />;
}

export function PageContent({ children }: { children: React.ReactNode }) {
  return <div className="page-pad max-w-[1600px] min-w-0">{children}</div>;
}
