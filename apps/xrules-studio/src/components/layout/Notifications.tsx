'use client';
// Header bell: what happened to you — approvals assigned to you, your requests approved or sent back, alerts firing.
// The count is plain text (no coloured badge). Seen items are remembered in this browser.
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';

const SEEN = 'xrules:notes-seen';
export function Notifications() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { data: h } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home'), refetchInterval: 60_000, retry: false });
  const { data: alerts } = useQuery({ queryKey: ['notes-alerts'], queryFn: () => api.get<any>('/platform/alerts/events?project_id=_all&size=10&f.status=FIRING').catch(() => null), refetchInterval: 120_000, retry: false });
  useEffect(() => { if (!open) return; const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); }; document.addEventListener('mousedown', off); return () => document.removeEventListener('mousedown', off); }, [open]);
  const items: { id: string; text: string; href: string; at?: string }[] = [
    ...((h?.toApprove || []) as any[]).map(r => ({ id: `a:${r.id}`, text: `Waiting for you: ${r.title}`, href: `/p/${r.projectId}/approvals?review=${r.id}`, at: r.createdAt })),
    ...((h?.myRequests || []) as any[]).filter(r => r.status === 'APPROVED' || r.status === 'REJECTED').map(r => ({ id: `m:${r.id}`, text: `${r.title} ${r.status === 'APPROVED' ? 'was approved' : 'was sent back'}`, href: `/p/${r.projectId}/approvals?review=${r.id}`, at: r.decidedAt })),
    ...(((alerts as any)?.items || []) as any[]).map(a => ({ id: `al:${a.id}`, text: `Alert: ${a.rule?.name || a.message || 'fired'}`, href: '/monitor/alerts', at: a.startedAt })),
  ];
  let seen: string[] = []; try { seen = JSON.parse(localStorage.getItem(SEEN) || '[]'); } catch {}
  const unseen = items.filter(i => !seen.includes(i.id)).length;
  const markSeen = () => { try { localStorage.setItem(SEEN, JSON.stringify(items.map(i => i.id).slice(0, 500))); } catch {} };
  return (
    <div ref={ref} className="relative h-full">
      <button type="button" aria-label={`Notifications${unseen ? `, ${unseen} new` : ''}`} aria-expanded={open} onClick={() => { setOpen(o => !o); if (!open) markSeen(); }}
        className="h-12 px-3 flex items-center gap-1 text-white hover:bg-[#262626]">
        <svg viewBox="0 0 32 32" width="20" height="20" fill="currentColor" aria-hidden><path d="M28.7 19.3L26 16.6V13a10 10 0 00-9-9.9V1h-2v2.1A10 10 0 006 13v3.6l-2.7 2.7A1 1 0 003 20v3a1 1 0 001 1h7v.8a5.2 5.2 0 004.5 5.2A5 5 0 0021 25v-1h7a1 1 0 001-1v-3a1 1 0 00-.3-.7zM19 25a3 3 0 01-6 0v-1h6zm8-3H5v-1.6l2.7-2.7A1 1 0 008 17v-4a8 8 0 0116 0v4a1 1 0 00.3.7l2.7 2.7z"/></svg>
        {unseen > 0 && <span className="text-[12px] tabular-nums">{unseen}</span>}
      </button>
      {open && <div className="absolute right-0 top-12 z-50 w-[360px] bg-white text-[#161616] shadow-[0_2px_6px_rgba(0,0,0,0.3)] max-h-[70vh] overflow-auto">
        <div className="h-10 px-4 flex items-center text-[14px] font-semibold border-b border-[#e0e0e0]">Notifications</div>
        {!items.length && <div className="px-4 py-5 text-[14px] text-[#525252]">Nothing new</div>}
        {items.map(i => <Link key={i.id} prefetch={false} href={i.href} onClick={() => setOpen(false)} className="block px-4 py-3 border-b border-[#e0e0e0] text-[14px] text-[#161616] hover:bg-[#e8e8e8] hover:no-underline">{i.text}{i.at && <span className="block text-[12px] text-[#6f6f6f]">{new Date(i.at).toLocaleString()}</span>}</Link>)}
      </div>}
    </div>
  );
}
