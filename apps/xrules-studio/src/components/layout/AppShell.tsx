'use client';

import { OperatorBanner } from '@/components/admin/Platform';
import { tenantOfPath } from '@/lib/tenant-path';
import { FixSessionBar } from './FixSessionBar';
import { ActAsBar } from './ActAs';
import { AccountChangedBar } from './AccountChangedBar';
import { Sidebar } from './Sidebar';
import { Topbar } from './Topbar';
import { CommandPalette } from './CommandPalette';
import { Shortcuts } from './Shortcuts';
import { AssistantPanel } from '@/components/assistant/AssistantPanel';
import { ScopeBar } from './ScopeBar';
import { FrameHead } from '@/components/ui/frame';
import { BesideProvider } from '@/components/links/Links';

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <BesideProvider>
    <div className="flex flex-col h-screen overflow-hidden bg-bg">
      <AccountChangedBar />
      <ActAsBar />
      <Topbar />
      <FixSessionBar />
      {typeof window !== 'undefined' && tenantOfPath(window.location.pathname) && <OperatorBanner />}
      <div className="flex-1 flex min-h-0">
        <Sidebar />
        <main className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden bg-bg relative">
          <ScopeBar />
          {children}
        </main>
      </div>
      <CommandPalette />
      <Shortcuts />
      <AssistantPanel />
    </div>
    </BesideProvider>
  );
}

export function PageHeader(p: {
  title: string; description?: string; actions?: React.ReactNode; status?: React.ReactNode; primary?: React.ReactNode;
  more?: any[]; lifecycle?: React.ReactNode; stats?: { label: string; value: string | number }[];
}) {
  // page titles carry no explanation line
  const { description: _d, ...rest } = p; void _d;
  return <FrameHead {...rest} />;
}

export function PageContent({ children }: { children: React.ReactNode }) {
  return <div className="page-pad max-w-[1600px] min-w-0">{children}</div>;
}
