'use client';
// My work: what waits for this person now, one row per real item, oldest first, and the row opens the item itself.
// All of it comes from one feed (GET /platform/home) that holds only what they can act on.
// Below: what came of their own requests, and their products with something open.
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Modal, Notice, PageHead, Table, Td, TextArea, fmtTime } from '@/components/pipeline/ui';
import { usePerms, useCan, effectiveRights, seesAny } from '@/lib/perms';
import { appHref, useApps } from '@/lib/apps';
import { Status } from '@/components/ui/frame';
import { NewerVersion } from '@/components/topic/Library';
import { myRequestsOf, needsOf, oldestFirst, openProducts, type Need } from '@/lib/work';

const link = 'text-[#0f62fe] hover:underline';
// long names are cut, the full text in the tooltip, so the columns keep their width
const cut = 'max-w-0 truncate';

/** A row that opens its item. The name is the link, for the keyboard; a press anywhere else in the row does the same. */
function OpenRow({ href, children }: { href: string; children: React.ReactNode }) {
  const router = useRouter();
  return <tr className="cursor-pointer hover:bg-[#e8e8e8]" onClick={e => { if (!(e.target as HTMLElement).closest('a, button, [role="dialog"]')) router.push(href); }}>{children}</tr>;
}
const Name = ({ href, title, sub, bad }: { href: string; title: string; sub?: string; bad?: boolean }) => (
  <Td className={cut}><span title={[title, sub].filter(Boolean).join(' · ')}><Link prefetch={false} href={href} className={bad ? 'text-[#da1e28] hover:underline' : link}>{title}</Link>{sub && <span className="ml-2 text-[13px] text-[#525252]">{sub}</span>}</span></Td>
);

export default function MyWorkPage() {
  const perms = usePerms();
  const rights = effectiveRights(perms);
  const can = useCan();
  const { apps } = useApps();
  const qc = useQueryClient();
  const { data: h, error, refetch } = useQuery({ queryKey: ['home'], queryFn: () => api.get<any>('/platform/home'), meta: { silent: true } });   // says itself that it could not be read
  const [answer, setAnswer] = useState<{ d: any; status: 'DONE' | 'DECLINED'; text: string } | null>(null);
  const close = useMutation({ meta: { silent: true }, mutationFn: (a: NonNullable<typeof answer>) => api.post(`/platform/data-requests/${a.d.id}/close`, { status: a.status, answer: a.text }), onSuccess: () => { setAnswer(null); qc.invalidateQueries({ queryKey: ['home'] }); qc.invalidateQueries({ queryKey: ['journey'] }); } });
  const head = <PageHead title="My work" actions={apps.some(a => a.id === 'studio') && seesAny(perms, ['products']) ? <Link prefetch={false} href={appHref('studio')} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">All products</Link> : undefined} />;
  if (!h) return (
    <div className="page-pad">
      {head}
      {error ? <><Notice kind="error">{String((error as any).message || error)}</Notice><Btn kind="tertiary" className="mt-4" onClick={() => refetch()}>Try again</Btn></>
        : <div className="space-y-px" aria-busy="true">{[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="h-10 bg-white" />)}</div>}
    </div>
  );
  const acts = Object.values(rights);
  const signOff = acts.some(l => l.includes('validate')) && !acts.some(l => l.includes('approve'));
  const mayEdit = can('products') || can('shared_rules');
  type Row = Need & { data?: any; behind?: any };
  const rows: Row[] = oldestFirst<Row>([
    ...needsOf(h, signOff),
    ...((h.dataRequests || []) as any[]).map((d): Row => ({ key: `q${d.id}`, type: 'Data', title: d.term, sub: d.note || undefined, project: d.project, from: d.requestedBy, since: d.createdAt, data: d,
      // who keeps the data answers from the list of fields, also when the rule that asks is not theirs to view
      href: d.ruleId && seesAny(perms, ['products', 'shared_rules', 'models']) ? `/p/${d.projectId}/rules/${d.ruleId}` : d.topicId && seesAny(perms, ['products']) ? `/p/${d.projectId}/topics/${d.topicId}` : `/p/${d.projectId}/vocabulary` })),
    ...(mayEdit ? (h.libraryBehind || []) as any[] : []).map((b): Row => ({ key: `l${b.ruleId}`, type: 'Shared rule', title: `${b.name} v${b.latest} is approved`, sub: `${b.product || b.topic} stays on v${b.pin}`, project: b.project, behind: b, href: `/p/${b.projectId}/rules/${b.ruleId}` })),
  ]);
  const hasActions = rows.some(r => r.data || r.behind);
  const mine = myRequestsOf(h);
  const mayProducts = ['products', 'shared_rules'].some(a => perms.admin || (rights[a] || []).some(x => ['edit', 'approve', 'submit'].includes(x)));
  const products = mayProducts ? openProducts(h) : [];
  const ask = (d: any, status: 'DONE' | 'DECLINED') => { close.reset(); setAnswer({ d, status, text: '' }); };

  return (
    <div className="page-pad">
      {head}
      <h2 className="text-[16px] text-[#161616] mb-2">Waiting for you{rows.length > 0 && <span className="ml-2 text-[14px] text-[#525252] tabular-nums">{rows.length}</span>}</h2>
      <Table search={rows.length > 12} head={[{ label: 'What', width: '40%' }, { label: 'To do', width: '110px' }, { label: 'Project', width: '14%' }, { label: 'From', width: '16%' }, { label: 'Since', width: '170px' }, ...(hasActions ? [{ label: '', width: rows.some(r => r.behind) ? '260px' : '170px' }] : [])]}
        empty={rows.length ? undefined : <div className="px-4 py-6 text-[14px] text-[#525252]">Nothing is waiting for you</div>}>
        {rows.map(r => (
          <OpenRow key={r.key} href={r.href}>
            <Name href={r.href} title={r.title} sub={r.sub} bad={r.bad} />
            <Td>{r.type}</Td>
            <Td className={cut}><span title={r.project}>{r.project || '—'}</span></Td>
            <Td className={cut}><span title={r.from}>{r.from || '—'}</span></Td>
            <Td className="text-[#525252]">{fmtTime(r.since)}</Td>
            {hasActions && <Td className="!px-2">{r.data ? (
              <span className="flex justify-end">
                <button type="button" aria-label={`${r.data.term} is ready`} className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#c6c6c6]" onClick={() => ask(r.data, 'DONE')}>Done</button>
                <button type="button" aria-label={`Decline ${r.data.term}`} className="h-8 px-3 text-[14px] text-[#da1e28] hover:bg-[#c6c6c6]" onClick={() => ask(r.data, 'DECLINED')}>Decline</button>
              </span>) : r.behind ? <span className="flex justify-end px-2 whitespace-normal" onClick={e => e.stopPropagation()}><NewerVersion row={r.behind} onDone={() => qc.invalidateQueries({ queryKey: ['home'] })} /></span> : null}</Td>}
          </OpenRow>))}
      </Table>

      {(mine.length > 0 || products.length > 0) && (
        <div className={`grid gap-8 mt-8 items-start ${mine.length && products.length ? 'xl:grid-cols-2' : ''}`}>
          {mine.length > 0 && (
            <section className="min-w-0">
              <h2 className="text-[16px] text-[#161616] mb-2">Your requests</h2>
              <Table search={false} head={[{ label: 'What', width: '58%' }, { label: 'State', width: '180px' }, { label: 'Project', width: '24%' }]}>
                {mine.map(r => (
                  <OpenRow key={r.key} href={r.href}>
                    <Name href={r.href} title={r.title} sub={r.note} />
                    <Td><span title={fmtTime(r.at)}><Status tone={r.tone}>{r.state}</Status></span></Td>
                    <Td className={cut}><span title={r.project}>{r.project || '—'}</span></Td>
                  </OpenRow>))}
              </Table>
            </section>)}
          {products.length > 0 && (
            <section className="min-w-0">
              <h2 className="text-[16px] text-[#161616] mb-2">Your products with open work</h2>
              <Table search={false} head={[{ label: 'Product', width: '52%' }, { label: 'State', width: '190px' }, { label: 'Failing cases', right: true, width: '120px' }]}>
                {products.map((t: any) => { const href = `/p/${t.projectId}/topics/${t.id}`; const fail = t.tests?.fail || 0; return (
                  <OpenRow key={t.id} href={href}>
                    <Name href={href} title={t.name} sub={t.project} />
                    <Td>{t.state === 'review' ? <Status tone="attn">In review</Status> : t.changes ? <Status tone="draft">{t.changes} not approved yet</Status> : t.state === 'live' ? <Status tone="pass">Approved</Status> : t.state === 'empty' ? <Status tone="draft">No rules yet</Status> : <Status tone="draft">Draft</Status>}</Td>
                    <Td className="text-right">{fail ? <Link prefetch={false} href={`${href}?step=cases&failing=1`} aria-label={`${fail} failing cases of ${t.name}`} className="text-[#da1e28] hover:underline">{fail} of {t.tests.total}</Link> : <span className="text-[#525252]">{t.tests?.total ? 'None' : 'No cases'}</span>}</Td>
                  </OpenRow>); })}
              </Table>
            </section>)}
        </div>
      )}
      {answer && (
        <Modal title={answer.status === 'DONE' ? `${answer.d.term} is ready` : `Decline ${answer.d.term}`} onClose={() => setAnswer(null)} onSubmit={() => close.mutate(answer)} submitLabel={answer.status === 'DONE' ? 'Done' : 'Decline'} danger={answer.status === 'DECLINED'}
          submitDisabled={close.isPending || (answer.status === 'DECLINED' && !answer.text.trim())} error={close.error ? String((close.error as any).message) : null}>
          <TextArea id="dr-answer" rows={4} mono={false} label={answer.status === 'DONE' ? `Answer to ${answer.d.requestedBy} (optional)` : `Why it cannot come, for ${answer.d.requestedBy}`} value={answer.text} onChange={(text: string) => setAnswer({ ...answer, text })} />
        </Modal>
      )}
    </div>
  );
}
