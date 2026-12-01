'use client';
// Home by role: what needs this person now. Business: topics and failing tests. Approver: changes to decide.
// Developer: data requests and API errors. Everyone: their own approval requests.
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, fmtTime } from '@/components/pipeline/ui';
import { usePerms, effectiveRights } from '@/lib/perms';
import { useAuth } from '@/lib/store';
import { Status } from '@/components/ui/frame';
import { NewerVersion } from '@/components/topic/Library';

function Section({ title, count, children, empty }: { title: string; count?: number; children: React.ReactNode; empty: string }) {
  const has = (count ?? 0) > 0;
  return (
    <section>
      <div className="flex items-baseline gap-2 mb-2"><h2 className="text-[16px] text-[#161616]">{title}</h2>{count ? <span className="text-[13px] text-[#6f6f6f] tabular-nums">{count}</span> : null}</div>
      <div className="bg-white border border-[#e0e0e0]">{has ? children : <div className="px-5 py-6 text-[14px] text-[#525252]">{empty}</div>}</div>
    </section>
  );
}
const Row = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <Link prefetch={false} href={href} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-5 py-3.5 border-b border-[#e0e0e0] last:border-b-0 hover:bg-[#f4f4f4]">{children}</Link>
);

export default function HomePage() {
  const perms = usePerms();
  const rights = effectiveRights(perms);
  const user = useAuth((s: any) => s.user);
  const qc = useQueryClient();
  const { data: h } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home') });
  const close = useMutation({ meta: { silent: true }, mutationFn: (id: string) => api.post(`/platform/data-requests/${id}/close`, { status: 'DONE' }), onSuccess: () => qc.invalidateQueries({ queryKey: ['home'] }) });
  if (!h) return (
    <div className="page-pad max-w-[1200px]" aria-busy="true">
      <div className="h-9 w-48 bg-[#e0e0e0] mb-6" />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">{[0, 1].map(i => <div key={i} className="space-y-px">{[0, 1, 2, 3, 4].map(j => <div key={j} className="h-12 bg-white" />)}</div>)}</div>
    </div>
  );
  const me = user?.email;
  const dev = perms.integrate;
  const myData = (h.dataRequests as any[]).filter(d => d.requestedBy === me);
  const dataRows = dev ? h.dataRequests : myData;

  // one per change, like the Approvals badge and list count them
  const waitingN = new Set((h.toApprove as any[]).map(r => `${r.targetType}:${r.targetId}`)).size;
  const STATE: Record<string, string> = { live: 'Live', draft: 'Draft', review: 'Waiting for approval', empty: 'Empty' };
  const needs: { key: string; title: string; sub?: string; href: string; act: string; bad?: boolean }[] = [
    ...(perms.write ? h.failingTests.map((c: any) => ({ key: `f${c.id}`, title: c.count > 1 ? `${c.count} cases fail` : 'A case fails', sub: c.count > 1 ? `${c.target}${c.project ? ` · ${c.project}` : ''}` : `${c.target} · ${c.name}`, href: c.targetType === 'rule' ? `/p/${c.projectId}/rules/${c.targetId}/tests` : c.targetType === 'topic' ? `/p/${c.projectId}/topics/${c.targetId}?step=cases` : `/p/${c.projectId}/flows/${c.targetId}`, act: 'Open', bad: true })) : []),
    ...((perms.approve || Object.values(rights).some(l => l.includes('validate'))) && waitingN ? [{ key: 'approve', title: `${waitingN} waiting for ${Object.values(rights).some(l => l.includes('validate')) && !Object.values(rights).some(l => l.includes('approve')) ? 'your sign-off' : 'you'}`, href: '/approvals', act: 'Open inbox' }] : []),
    ...(h.dataReady || []).map((d: any) => ({ key: `d${d.id}`, title: `"${d.term}" is ready from IT`, sub: `You asked for it on ${fmtTime(d.createdAt)}`, href: `/p/${d.projectId}/vocabulary`, act: 'Use it' })),
    ...(h.myRequests as any[]).filter(r => r.status === 'APPROVED' || r.status === 'REJECTED').slice(0, 3).map(r => ({ key: `m${r.id}`, title: `${r.title} ${r.status === 'APPROVED' ? 'approved' : 'sent back'}`, sub: r.decisionNote || undefined, href: '/approvals', act: 'Open', bad: r.status === 'REJECTED' })),
  ];
  // group by project: a product name appears once per project
  const groups = new Map<string, any[]>();
  for (const t of h.topics as any[]) { const k = t.project || 'Other'; groups.set(k, [...(groups.get(k) || []), t]); }
  const stTone = (t: any) => t.state === 'live' ? 'pass' : t.state === 'review' ? 'attn' : 'draft';

  return (
    <div className="page-pad max-w-[1200px]">
      <PageHead title="My work" />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
        {(perms.teams?.length ? ['products', 'shared_rules'].some(a => (rights[a] || []).some(x => ['edit', 'approve', 'submit'].includes(x))) : (perms.write || perms.approve)) ? (
          <section>
            <h2 className="text-[16px] text-[#161616] mb-2">My products</h2>
            <div className="bg-white border border-[#e0e0e0]">
              <div className="grid grid-cols-[minmax(0,1fr)_200px_90px] px-5 h-10 items-center text-[12px] font-semibold text-[#525252] bg-[#e0e0e0]"><span>Product</span><span>State</span><span className="text-right">Tests passed</span></div>
              {Array.from(groups).map(([proj, ts]) => (<div key={proj}>
                <div className="px-5 h-8 flex items-center text-[12px] text-[#525252] bg-[#f4f4f4] border-b border-[#e0e0e0]">{proj}</div>
                {ts.map((t: any) => (
                <Link prefetch={false} key={t.id} href={`/p/${t.projectId}/topics/${t.id}`} className="grid grid-cols-[minmax(0,1fr)_200px_90px] items-center px-5 py-3 border-b border-[#e0e0e0] last:border-b-0 hover:bg-[#f4f4f4] hover:no-underline">
                  <span className="min-w-0"><span className="block text-[15px] text-[#161616]">{t.name}</span>{t.goal && <span className="block text-[12px] text-[#525252] truncate">{t.goal}</span>}</span>
                  <span><Status tone={stTone(t)}>{STATE[t.state] || ''}{t.changes ? ` · ${t.changes} not live yet` : ''}</Status></span>
                  <span className={`text-right text-[14px] tabular-nums ${t.tests?.fail ? 'text-[#da1e28]' : 'text-[#161616]'}`}>{t.tests?.total ? `${t.tests.pass} / ${t.tests.total}` : ''}</span>
                </Link>))}
              </div>))}
              {!h.topics.length && <div className="px-5 py-6 text-[14px] text-[#525252]">No products yet</div>}
            </div>
          </section>
        ) : <div />}
        <section>
          <h2 className="text-[16px] text-[#161616] mb-2">Needs you</h2>
          <div className="bg-white border border-[#e0e0e0]">
            {needs.map(n => (
              <div key={n.key} className="flex items-start gap-4 px-5 py-3 border-b border-[#e0e0e0] last:border-b-0">
                <div className="flex-1 min-w-0"><Link prefetch={false} href={n.href} className={`text-[14px] hover:underline ${n.bad ? 'text-[#da1e28]' : 'text-[#0f62fe]'}`}>{n.title}</Link>{n.sub && <div className="text-[12px] text-[#525252] truncate">{n.sub}</div>}</div>
              </div>))}
            {perms.write && (h.libraryBehind || []).map((b: any) => (
              <div key={`l${b.ruleId}`} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-5 py-3 border-b border-[#e0e0e0] last:border-b-0">
                <div className="flex-1 min-w-[180px]"><div className="text-[14px] text-[#161616]">{b.name} v{b.latest} is approved</div><div className="text-[12px] text-[#525252] truncate">{b.product || b.topic} stays on v{b.pin}</div></div>
                <NewerVersion row={b} onDone={() => qc.invalidateQueries({ queryKey: ['home'] })} />
              </div>))}
            {!needs.length && !(perms.write && (h.libraryBehind || []).length) && <div className="px-5 py-6 text-[14px] text-[#525252]">Nothing needs you</div>}
          </div>
        </section>
      </div>
      <div className="grid gap-8 lg:grid-cols-2 mt-8">
        {(dev || myData.length > 0) && (
          <Section title={dev ? 'Data requests' : 'Your data requests'} count={dataRows.length} empty="No open data requests">
            {dataRows.map((d: any) => (
              <div key={d.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-5 py-3.5 border-b border-[#e0e0e0] last:border-b-0">
                <div className="flex-1 min-w-[200px]"><div className="text-[15px]">{d.term}</div>{d.note && <div className="text-[12px] text-[#525252]">{d.note}</div>}</div>
                <span className="text-[13px] text-[#525252]">{dev ? d.requestedBy : d.project}</span>
                <span className="text-[12px] text-[#6f6f6f] w-[140px]">{fmtTime(d.createdAt)}</span>
                {dev && <button className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => close.mutate(d.id)}>Mark done</button>}
              </div>))}
          </Section>
        )}
        {dev && (
          <Section title="API errors, last 7 days" count={new Set((h.apiErrors as any[]).map((e: any) => `${e.kind}:${e.targetId}`)).size} empty="No errors">
            {Object.values((h.apiErrors as any[]).reduce((g: Record<string, any>, e: any) => { const k = `${e.kind}:${e.targetId}`; g[k] = g[k] ? { ...g[k], n: g[k].n + 1 } : { ...e, n: 1 }; return g; }, {})).map((e: any) => (
              <Row key={e.id} href={e.kind === 'rule' ? `/p/${e.projectId}/rules/${e.targetId}` : `/p/${e.projectId}/flows/${e.targetId}`}>
                <div className="flex-1 min-w-[200px]"><div className="text-[15px]">{e.name}{e.n > 1 ? <span className="text-[13px] text-[#525252]"> · {e.n} errors</span> : null}</div><div className="text-[12px] text-[#a2191f] truncate">{e.error}</div></div>
                <span className="text-[12px] text-[#6f6f6f] w-[140px]">{fmtTime(e.at)}</span>
              </Row>))}
          </Section>
        )}
      </div>
    </div>
  );
}
