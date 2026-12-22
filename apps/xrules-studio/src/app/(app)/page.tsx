'use client';
// Launcher (/{tenant}): My work first, then the apps this person's team rights allow, each with its open work as plain text.
// One app only → straight into it. The last app used is named first. Approved design: ux-mocks/launcher.html.
import Link from 'next/link';
import { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useApps, lastApp, rememberApp, appHref } from '@/lib/apps';
import { needsOf, openWork } from '@/lib/work';
import { AppIcon } from '@/components/layout/AppIcon';
import { usePerms } from '@/lib/perms';

export default function Launcher() {
  const router = useRouter();
  const sp = useSearchParams();
  const perms = usePerms();
  const { apps, loading } = useApps();
  const { data: h } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home'), retry: false });
  const { data: pinned = [] } = useQuery({ queryKey: ['home-dash'], queryFn: () => api.get<any[]>('/platform/dashboards/home'), retry: false });
  const last = lastApp();
  useEffect(() => { if (!loading && apps.length === 1 && !sp?.get('noaccess')) router.replace(appHref(apps[0].id)); }, [loading, apps.length]);
  const noAccess = sp?.get('noaccess');
  const lastDef = apps.find(a => a.id === last);
  const needs = needsOf(h).length + (h?.dataRequests?.length || 0);
  return (
    <div className="page-pad max-w-[1200px]">
      <div className="page-head">
        <h1 className="text-[28px] leading-9 font-normal text-[#161616]">Apps</h1>
        <div className="text-[14px] text-[#525252] mt-1">{perms.teams?.length ? perms.teams.map(t => t.name).join(' · ') : perms.role ? perms.role[0] + perms.role.slice(1).toLowerCase() : ''}{lastDef ? ` · Last used: ${lastDef.name}` : ''}</div>
      </div>
      {noAccess && <div className="mb-4 bg-white border-l-[3px] border-[#f1c21b] px-4 py-3 text-[14px]">No access to {noAccess}. Your teams do not have the rights it needs.</div>}
      <Link href="/my-work" prefetch={false} className="mb-4 flex items-baseline gap-4 bg-white border border-[#e0e0e0] px-4 py-3 text-[#161616] hover:bg-[#e8e8e8] hover:no-underline">
        <span className="text-[16px]">My work</span><span className="text-[14px] text-[#525252]">{!h ? '' : needs ? `${needs} ${needs === 1 ? 'item needs' : 'items need'} you` : 'Nothing needs you'}</span>
      </Link>
      {loading ? (
        <div className="grid gap-px bg-[#e0e0e0] sm:grid-cols-2 lg:grid-cols-4">{Array.from({ length: 8 }).map((_, i) => <div key={i} className="h-40 bg-white" />)}</div>
      ) : (
        <div className="grid gap-px bg-[#e0e0e0] border border-[#e0e0e0] sm:grid-cols-2 lg:grid-cols-4">
          {apps.map(a => (
            <Link key={a.id} href={appHref(a.id)} prefetch={false} onClick={() => rememberApp(a.id)}
              className="bg-white p-4 min-h-[160px] flex flex-col hover:bg-[#e8e8e8] hover:no-underline text-[#161616]">
              <AppIcon name={a.id} size={32} />
              <div className="mt-4 text-[16px] text-[#161616]">{a.name}</div>
              <div className="mt-1 text-[13px] text-[#525252] flex-1">{a.purpose}</div>
              <div className="mt-3 text-[13px] text-[#161616]">{openWork(a.id, h)}</div>
            </Link>
          ))}
        </div>
      )}
      {(pinned as any[]).length > 0 && <div className="mt-8"><h2 className="text-[16px] text-[#161616] mb-2">Dashboards</h2>
        <div className="grid gap-px bg-[#e0e0e0] border border-[#e0e0e0] sm:grid-cols-2 lg:grid-cols-4">{(pinned as any[]).map(d => <Link key={d.id} href={`/p/${d.projectId}/dashboards/${d.id}`} prefetch={false} className="bg-white p-4 hover:bg-[#e8e8e8] hover:no-underline text-[#161616]"><div className="text-[14px]">{d.name}</div><div className="text-[13px] text-[#525252]">{d.project}</div></Link>)}</div></div>}
    </div>
  );
}
