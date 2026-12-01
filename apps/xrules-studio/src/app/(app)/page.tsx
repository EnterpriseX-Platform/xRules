'use client';
// Launcher (/{tenant}): the apps this person's team rights allow, each with its open work as plain text.
// One app only → straight into it. The last app used is named first. Approved design: ux-mocks/launcher.html.
import Link from 'next/link';
import { useEffect } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useApps, lastApp, rememberApp, appHref, type AppDef } from '@/lib/apps';
import { AppIcon } from '@/components/layout/AppIcon';
import { usePerms } from '@/lib/perms';

function openWork(app: AppDef, h: any): string {
  if (!h) return '';
  const waiting = new Set((h.toApprove || []).map((r: any) => `${r.targetType}:${r.targetId}`)).size;
  const drafts = (h.topics || []).filter((t: any) => t.state === 'draft' || t.state === 'empty').length;
  const failing = (h.failingTests || []).length;
  const errors = new Set((h.apiErrors || []).map((e: any) => `${e.kind}:${e.targetId}`)).size;
  const n = (k: number, one: string, many = one + 's') => k ? `${k} ${k === 1 ? one : many}` : '';
  switch (app.id) {
    case 'studio': return [n(drafts, 'draft'), n(failing, 'failing test')].filter(Boolean).join(' · ') || 'No open items';
    case 'approvals': return n(waiting, 'waiting', 'waiting') || 'No open items';
    case 'integration': return n(errors, 'API with errors', 'APIs with errors') || 'No open items';
    case 'models': return n((h.toApprove || []).filter((r: any) => r.targetType === 'model' || /scorecard/i.test(r.title || '')).length, 'sign-off due', 'sign-offs due') || 'No open items';
    default: return 'No open items';
  }
}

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
  return (
    <div className="page-pad max-w-[1200px]">
      <div className="page-head">
        <h1 className="text-[28px] leading-9 font-normal text-[#161616]">Apps</h1>
        <div className="text-[14px] text-[#525252] mt-1">{perms.teams?.length ? perms.teams.map(t => t.name).join(' · ') : perms.role ? perms.role[0] + perms.role.slice(1).toLowerCase() : ''}{lastDef ? ` · Last used: ${lastDef.name}` : ''}</div>
      </div>
      {noAccess && <div className="mb-4 bg-white border-l-[3px] border-[#f1c21b] px-4 py-3 text-[14px]">No access to {noAccess}. Your teams do not have the rights it needs.</div>}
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
              <div className="mt-3 text-[13px] text-[#161616]">{openWork(a, h)}</div>
            </Link>
          ))}
        </div>
      )}
      {(pinned as any[]).length > 0 && <div className="mt-8"><h2 className="text-[16px] text-[#161616] mb-2">Dashboards</h2>
        <div className="grid gap-px bg-[#e0e0e0] border border-[#e0e0e0] sm:grid-cols-2 lg:grid-cols-4">{(pinned as any[]).map(d => <Link key={d.id} href={`/p/${d.projectId}/dashboards/${d.id}`} prefetch={false} className="bg-white p-4 hover:bg-[#e8e8e8] hover:no-underline text-[#161616]"><div className="text-[14px]">{d.name}</div><div className="text-[13px] text-[#525252]">{d.project}</div></Link>)}</div></div>}
      <div className="mt-6 text-[14px]"><Link href="/my-work">My work</Link></div>
    </div>
  );
}
