'use client';
// Organization settings: the page content on the left, a grouped menu on the right (one URL per item).
// On narrow screens the menu becomes the system dropdown above the content.
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';
import { Select } from '@/components/ui/Select';
import { useQuery } from '@tanstack/react-query';
import { tenantApi } from '@/lib/api';

const GROUPS: { title: string; items: { key: string; href: string }[] }[] = [
  { title: 'Organization', items: [
    { key: 'General', href: '/settings' },
    { key: 'Members', href: '/settings/members' },
    { key: 'Roles', href: '/settings/roles' },
    { key: 'Teams', href: '/settings/teams' },
    { key: 'Access model', href: '/settings/access-model' },
    { key: 'Identity provider', href: '/settings/identity' },
  ] },
  { title: 'Integration', items: [
    { key: 'API Keys', href: '/settings/api-keys' },
    { key: 'Webhooks', href: '/settings/webhooks' },
    { key: 'AI models', href: '/settings/ai-models' },
  ] },
  { title: 'Governance', items: [
    { key: 'Testing mode', href: '/settings/testing' },
    { key: 'Break-glass', href: '/settings/break-glass' },
    { key: 'Audit', href: '/settings/audit' },
  ] },
];
const ITEMS = GROUPS.flatMap(g => g.items);

function useActive() {
  const path = usePathname() || '';
  const tab = useSearchParams()?.get('tab') || '';
  if (/\/integrations\/api-keys/.test(path)) return 'API Keys';
  if (/\/integrations\/webhooks/.test(path)) return 'Webhooks';
  if (/\/audit$/.test(path)) return 'Audit';
  return ITEMS.find(t => t.href !== '/settings' && path.startsWith(t.href))?.key
    ?? (tab === 'Members' || tab === 'Roles' ? tab : path === '/settings' || path === '/settings/tenant' ? 'General' : '');
}

function Inner({ title, children, actions, tabs }: { title?: string; children?: ReactNode; actions?: ReactNode; tabs?: ReactNode }) {
  const active = useActive();
  const router = useRouter();
  // every settings page is headed by the organization's name
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  return (
    <div>
      {/* the page's own name (Teams, Identity provider…), with its actions in the sticky header */}
      <div className="page-head">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-[24px] leading-8 text-[#161616] flex-1">{active === 'General' ? ((t as any)?.name || title || 'Organization') : active || title || 'Organization'}</h1>
          {actions && <div className="page-actions flex items-center gap-2">{actions}</div>}
        </div>
        {tabs && <div className="mt-2">{tabs}</div>}
      </div>
      <div className="sm:hidden mb-4 max-w-[320px]">
        <Select value={ITEMS.find(i => i.key === active)?.href || ''} onChange={(e: any) => router.push(e.target.value)} aria-label="Settings section">
          {GROUPS.map(g => g.items.map(i => <option key={i.href} value={i.href}>{`${g.title} · ${i.key}`}</option>))}
        </Select>
      </div>
      <div className="flex gap-8 items-start">
        <div className="flex-1 min-w-0">{children}</div>
        <nav aria-label="Settings" className="hidden lg:block w-[220px] shrink-0 sticky top-4 order-last">
          {GROUPS.map(g => (
            <div key={g.title} className="mb-5">
              <div className="text-[12px] text-[#525252] px-4 mb-1">{g.title}</div>
              {g.items.map(i => (
                <Link key={i.key} href={i.href} aria-current={active === i.key ? 'page' : undefined}
                  className={`h-8 flex items-center px-4 text-[14px] border-l-[3px] ${active === i.key ? 'border-[#0f62fe] bg-[#e0e0e0] text-[#161616] font-semibold' : 'border-transparent text-[#525252] hover:bg-[#e8e8e8] hover:text-[#161616]'}`}>
                  {i.key}
                </Link>
              ))}
            </div>
          ))}
        </nav>
      </div>
    </div>
  );
}

/** Wrap an organization settings page: <OrgTabs title={…}>page</OrgTabs>. off = render the page alone (project-level use of a shared page). */
export function OrgTabs(props: { title?: string; children?: ReactNode; off?: boolean; actions?: ReactNode; tabs?: ReactNode }) {
  if (props.off) return <>{props.children}</>;
  return <Suspense><Inner {...props} /></Suspense>;
}
