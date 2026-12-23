'use client';
// Header bell: what this person can act on (approvals, releases, promotions, data requests: the same feed as My work),
// what happened to what they asked for, fix sessions in their projects, and alerts firing.
// The number is the approvals waiting for this person, the same as in the side menu, until they are decided. The dot says
// there is something; the number and "new" are in its name. Seen items are remembered in this browser.
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { mayDo, usePerms } from '@/lib/perms';
import { changesWaiting, fixNews, waitingOf } from '@/lib/work';

import { useOneOpen } from '@/lib/one-open';

const SEEN = 'xrules:notes-seen';
export function Notifications() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null); const perms = usePerms();
  const { data: h } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home'), refetchInterval: 60_000, retry: false });
  const { data: alerts } = useQuery({ queryKey: ['notes-alerts'], queryFn: () => api.get<any>('/platform/alerts/events?project_id=_all&size=10&f.status=FIRING').catch(() => null), refetchInterval: 120_000, retry: false });
  useEffect(() => { if (!open) return; const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('mousedown', off); return () => document.removeEventListener('mousedown', off); }, [open]);
  useOneOpen('notes', open, () => setOpen(false));
  const items: { id: string; text: string; href: string; at?: string }[] = [
    ...changesWaiting(h).map(r => ({ id: `a:${r.id}`, text: `Waiting for you: ${r.title}`, href: `/p/${r.projectId}/approvals?review=${r.id}`, at: r.createdAt })),
    ...((h?.myRequests || []) as any[]).filter(r => r.status === 'APPROVED' || r.status === 'REJECTED').map(r => ({ id: `m:${r.id}`, text: `${r.title} ${r.status === 'APPROVED' ? 'was approved' : 'was sent back'}`, href: `/p/${r.projectId}/approvals?review=${r.id}`, at: r.decidedAt })),
    ...((h?.toRelease || []) as any[]).map(r => ({ id: `r:${r.projectId}:${r.count}:${(r.items || []).join()}`, text: `Approved and not in a release: ${r.count} in ${r.project}`, href: `/p/${r.projectId}/releases?tab=ready` })),
    ...((h?.toPromote || []) as any[]).map(r => ({ id: `p:${r.releaseId}:${r.to}`, text: `${r.release} can go to ${r.to}`, href: `/p/${r.projectId}/releases?to=${encodeURIComponent(String(r.to || '').toUpperCase())}&release=${r.releaseId}`, at: r.createdAt })),
    ...((h?.dataRequests || []) as any[]).map(d => ({ id: `d:${d.id}`, text: `Data asked for: ${d.term}`, href: '/my-work', at: d.createdAt })),
    ...((h?.dataReady || []) as any[]).map(d => ({ id: `dr:${d.id}`, text: d.status === 'DECLINED' ? `${d.term} will not come: ${d.answer || 'no answer given'}` : `${d.term} is ready to use`, href: d.status === 'DECLINED' ? '/my-work' : `/p/${d.projectId}/vocabulary`, at: d.doneAt })),
    ...fixNews(h, projectId => mayDo(perms, 'audit', 'view', { projectId })),
    ...(((alerts as any)?.items || []) as any[]).map(a => ({ id: `al:${a.id}`, text: `Alert: ${a.rule?.name || a.message || 'fired'}`, href: '/monitor/alerts', at: a.startedAt })),
  ];
  let seen: string[] = []; try { seen = JSON.parse(localStorage.getItem(SEEN) || '[]'); } catch {}
  const waiting = waitingOf(h); const news = items.filter(i => !i.id.startsWith('a:') && !seen.includes(i.id)).length;
  const said = [waiting && `${waiting} waiting for you`, news && `${news} new`].filter(Boolean).join(', ');
  const markSeen = () => { try { localStorage.setItem(SEEN, JSON.stringify(items.map(i => i.id).slice(0, 500))); } catch {} };
  return (
    <div ref={ref} className="relative shrink-0">
      <button type="button" aria-label={`Notifications${said ? `, ${said}` : ''}`} title={said || undefined} aria-expanded={open} onClick={() => { setOpen(o => !o); if (!open) markSeen(); }}
        className="relative h-10 w-10 flex items-center justify-center rounded-lg text-white hover:bg-[#333333]">
        <svg viewBox="0 0 32 32" width="20" height="20" fill="currentColor" aria-hidden><path d="M28.7 19.3L26 16.6V13a10 10 0 00-9-9.9V1h-2v2.1A10 10 0 006 13v3.6l-2.7 2.7A1 1 0 003 20v3a1 1 0 001 1h7v.8a5.2 5.2 0 004.5 5.2A5 5 0 0021 25v-1h7a1 1 0 001-1v-3a1 1 0 00-.3-.7zM19 25a3 3 0 01-6 0v-1h6zm8-3H5v-1.6l2.7-2.7A1 1 0 008 17v-4a8 8 0 0116 0v4a1 1 0 00.3.7l2.7 2.7z"/></svg>
        {said && <span aria-hidden className="absolute top-[7px] right-[7px] h-2 w-2 rounded-full bg-[#fa4d56] ring-2 ring-[#161616]" />}
      </button>
      {open && <div className="pop absolute right-0 top-11 z-50 w-[360px] max-w-[calc(100vw-16px)] bg-white text-[#161616] max-h-[70vh] overflow-auto">
        <div className="h-10 px-4 flex items-center text-[14px] font-semibold border-b border-[#e0e0e0]">Notifications</div>
        {!items.length && <div className="px-4 py-5 text-[14px] text-[#525252]">Nothing new</div>}
        {items.map(i => <Link key={i.id} prefetch={false} href={i.href} onClick={() => setOpen(false)} className="block px-4 py-3 border-b border-[#e0e0e0] text-[14px] text-[#161616] hover:bg-[#e8e8e8] hover:no-underline">{i.text}{i.at && <span className="block text-[12px] text-[#6f6f6f]">{new Date(i.at).toLocaleString()}</span>}</Link>)}
        <Link prefetch={false} href="/my-work" onClick={() => setOpen(false)} className="sticky bottom-0 block h-10 leading-10 px-4 bg-white border-t border-[#e0e0e0] text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">See all</Link>
      </div>}
    </div>
  );
}
