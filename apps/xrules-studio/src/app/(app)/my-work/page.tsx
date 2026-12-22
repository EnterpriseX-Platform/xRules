'use client';
// My work: what needs this person now, from the one feed (GET /platform/home) that holds only what they can act on.
// Their products, data others asked them for, API errors, and what came of their own requests.
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Modal, PageHead, TextArea, fmtTime } from '@/components/pipeline/ui';
import { usePerms, useCan, effectiveRights } from '@/lib/perms';
import { Status, PassCount } from '@/components/ui/frame';
import { NewerVersion } from '@/components/topic/Library';
import { needsOf } from '@/lib/work';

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

export default function MyWorkPage() {
  const perms = usePerms();
  const rights = effectiveRights(perms);
  const can = useCan();
  const qc = useQueryClient();
  const { data: h } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home') });
  const [answer, setAnswer] = useState<{ d: any; status: 'DONE' | 'DECLINED'; text: string } | null>(null);
  const close = useMutation({ meta: { silent: true }, mutationFn: (a: NonNullable<typeof answer>) => api.post(`/platform/data-requests/${a.d.id}/close`, { status: a.status, answer: a.text }), onSuccess: () => { setAnswer(null); qc.invalidateQueries({ queryKey: ['home'] }); qc.invalidateQueries({ queryKey: ['journey'] }); } });
  if (!h) return (
    <div className="page-pad max-w-[1200px]" aria-busy="true">
      <div className="h-9 w-48 bg-[#e0e0e0] mb-6" />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">{[0, 1].map(i => <div key={i} className="space-y-px">{[0, 1, 2, 3, 4].map(j => <div key={j} className="h-12 bg-white" />)}</div>)}</div>
    </div>
  );
  const requests = (h.dataRequests || []) as any[], errors = (h.apiErrors || []) as any[], behind = (h.libraryBehind || []) as any[];
  const acts = Object.values(rights);
  const needs = needsOf(h, acts.some(l => l.includes('validate')) && !acts.some(l => l.includes('approve')));
  const mayEdit = can('products') || can('shared_rules');
  const it = can('integration');
  const STATE: Record<string, string> = { live: 'Approved', draft: 'Draft', review: 'In review', empty: 'Empty' };
  // group by project: a product name appears once per project
  const groups = new Map<string, any[]>();
  for (const t of h.topics as any[]) { const k = t.project || 'Other'; groups.set(k, [...(groups.get(k) || []), t]); }
  const stTone = (t: any) => t.state === 'live' ? 'pass' : t.state === 'review' ? 'attn' : 'draft';

  return (
    <div className="page-pad max-w-[1200px]">
      <PageHead title="My work" />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_360px]">
        {['products', 'shared_rules'].some(a => perms.admin || (rights[a] || []).some(x => ['edit', 'approve', 'submit'].includes(x))) ? (
          <section>
            <h2 className="text-[16px] text-[#161616] mb-2">My products</h2>
            <div className="bg-white border border-[#e0e0e0]">
              <div className="grid grid-cols-[minmax(0,1fr)_200px_190px] px-5 h-10 items-center text-[12px] font-semibold text-[#525252] bg-[#e0e0e0]"><span>Product</span><span>State</span><span className="text-right">Tests passed</span></div>
              {Array.from(groups).map(([proj, ts]) => (<div key={proj}>
                <div className="px-5 h-8 flex items-center text-[12px] text-[#525252] bg-[#f4f4f4] border-b border-[#e0e0e0]">{proj}</div>
                {ts.map((t: any) => (
                <Link prefetch={false} key={t.id} href={`/p/${t.projectId}/topics/${t.id}`} className="grid grid-cols-[minmax(0,1fr)_200px_190px] items-center px-5 py-3 border-b border-[#e0e0e0] last:border-b-0 hover:bg-[#f4f4f4] hover:no-underline">
                  <span className="min-w-0"><span className="block text-[15px] text-[#161616]">{t.name}</span>{t.goal && <span className="block text-[12px] text-[#525252] truncate">{t.goal}</span>}</span>
                  <span><Status tone={stTone(t)}>{STATE[t.state] || ''}{t.changes ? ` · ${t.changes} not approved yet` : ''}</Status></span>
                  <span className="text-right text-[14px] tabular-nums">{t.tests?.total ? <PassCount pass={t.tests.pass} total={t.tests.total} /> : ''}</span>
                </Link>))}
              </div>))}
              {!h.topics.length && <div className="px-5 py-6 text-[14px] text-[#525252]">No products yet. <Link href="/projects" className="text-[#0f62fe]">Open a project</Link></div>}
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
            {mayEdit && behind.map((b: any) => (
              <div key={`l${b.ruleId}`} className="flex flex-wrap items-start gap-x-4 gap-y-1 px-5 py-3 border-b border-[#e0e0e0] last:border-b-0">
                <div className="flex-1 min-w-[180px]"><div className="text-[14px] text-[#161616]">{b.name} v{b.latest} is approved</div><div className="text-[12px] text-[#525252] truncate">{b.product || b.topic} stays on v{b.pin}</div></div>
                <NewerVersion row={b} onDone={() => qc.invalidateQueries({ queryKey: ['home'] })} />
              </div>))}
            {!needs.length && !(mayEdit && behind.length) && <div className="px-5 py-6 text-[14px] text-[#525252]">Nothing needs you</div>}
          </div>
        </section>
      </div>
      <div className="grid gap-8 lg:grid-cols-2 mt-8">
        {(it || requests.length > 0) && (
          <Section title="Data asked for" count={requests.length} empty="No open data requests">
            {requests.map((d: any) => (
              <div key={d.id} className="flex flex-wrap items-center gap-x-6 gap-y-1 px-5 py-3.5 border-b border-[#e0e0e0] last:border-b-0">
                <div className="flex-1 min-w-[200px]"><div className="text-[15px]">{d.term}</div><div className="text-[12px] text-[#525252]">{[d.note, d.project].filter(Boolean).join(' · ')}</div></div>
                <span className="text-[13px] text-[#525252]">{d.requestedBy}</span>
                <span className="text-[12px] text-[#6f6f6f] w-[140px]">{fmtTime(d.createdAt)}</span>
                <span className="flex">
                  <button type="button" aria-label={`${d.term} is ready`} className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { close.reset(); setAnswer({ d, status: 'DONE', text: '' }); }}>Done</button>
                  <button type="button" aria-label={`Decline ${d.term}`} className="h-8 px-3 text-[14px] text-[#da1e28] hover:bg-[#e8e8e8]" onClick={() => { close.reset(); setAnswer({ d, status: 'DECLINED', text: '' }); }}>Decline</button>
                </span>
              </div>))}
          </Section>
        )}
        {(h.myDataRequests || []).length > 0 && (
          <Section title="Data you asked for" count={h.myDataRequests.length} empty="">
            {(h.myDataRequests as any[]).map((d: any) => (
              <Row key={d.id} href={`/p/${d.projectId}/vocabulary`}><div className="flex-1 min-w-[200px] text-[15px]">{d.term}</div><span className="text-[13px] text-[#525252]">{d.project}</span><span className="text-[12px] text-[#6f6f6f] w-[140px]">{fmtTime(d.createdAt)}</span></Row>))}
          </Section>
        )}
        {(it || errors.length > 0) && (
          <Section title="API errors, last 7 days" count={new Set(errors.map((e: any) => `${e.kind}:${e.targetId}`)).size} empty="No errors">
            {Object.values(errors.reduce((g: Record<string, any>, e: any) => { const k = `${e.kind}:${e.targetId}`; g[k] = g[k] ? { ...g[k], n: g[k].n + 1 } : { ...e, n: 1 }; return g; }, {})).map((e: any) => (
              <Row key={e.id} href={e.kind === 'rule' ? `/p/${e.projectId}/rules/${e.targetId}` : `/p/${e.projectId}/flows/${e.targetId}`}>
                <div className="flex-1 min-w-[200px]"><div className="text-[15px]">{e.name}{e.n > 1 ? <span className="text-[13px] text-[#525252]"> · {e.n} errors</span> : null}</div><div className="text-[12px] text-[#a2191f] truncate">{e.error}</div></div>
                <span className="text-[12px] text-[#6f6f6f] w-[140px]">{fmtTime(e.at)}</span>
              </Row>))}
          </Section>
        )}
      </div>
      {answer && (
        <Modal title={answer.status === 'DONE' ? `${answer.d.term} is ready` : `Decline ${answer.d.term}`} onClose={() => setAnswer(null)} onSubmit={() => close.mutate(answer)} submitLabel={answer.status === 'DONE' ? 'Done' : 'Decline'} danger={answer.status === 'DECLINED'}
          submitDisabled={close.isPending || (answer.status === 'DECLINED' && !answer.text.trim())} error={close.error ? String((close.error as any).message) : null}>
          <TextArea id="dr-answer" rows={4} mono={false} label={answer.status === 'DONE' ? `Answer to ${answer.d.requestedBy} (optional)` : `Why it cannot come, for ${answer.d.requestedBy}`} value={answer.text} onChange={(text: string) => setAnswer({ ...answer, text })} />
        </Modal>
      )}
    </div>
  );
}
