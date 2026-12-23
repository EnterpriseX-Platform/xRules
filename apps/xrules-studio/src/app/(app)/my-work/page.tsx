'use client';
// My work: what waits for this person now. The first item stands on its own with its button, the others follow as a list, one
// row per real item (lib/work-order has the order). All of it comes from one feed (GET /platform/home) that holds only what
// they can act on. Below: what came of their own requests, and their products with something open.
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Modal, Notice, PageHead, Table, Td, TextArea, fmtTime } from '@/components/pipeline/ui';
import { usePerms, useCan, effectiveRights, seesAny } from '@/lib/perms';
import { appHref, useApps } from '@/lib/apps';
import { Empty, Status } from '@/components/ui/frame';
import { NewerVersion } from '@/components/topic/Library';
import { myRequestsOf, needsOf, openProducts, type Need } from '@/lib/work';
import { doWord, inOrder, waited, whyOf } from '@/lib/work-order';

const link = 'text-[#0f62fe] hover:underline';
const rowBtn = 'h-8 px-3 rounded text-[13px] text-[#0f62fe] whitespace-nowrap hover:bg-[#e8e8e8]';
type Row = Need & { data?: any; behind?: any };

/** A row that opens its item. The name is the link, for the keyboard; a press anywhere else in the row does the same. */
function OpenRow({ href, children }: { href: string; children: React.ReactNode }) {
  const router = useRouter();
  return <tr className="cursor-pointer hover:bg-[#e8e8e8]" onClick={e => { if (!(e.target as HTMLElement).closest('a, button, [role="dialog"]')) router.push(href); }}>{children}</tr>;
}
/** The name is never cut: it takes the lines it needs, and what is said about it stands under it. */
const Name = ({ href, title, sub }: { href: string; title: string; sub?: string }) => (
  <Td className="!whitespace-normal py-2 break-words"><Link prefetch={false} href={href} className={link}>{title}</Link>{sub && <span className="block text-[13px] text-[#525252]">{sub}</span>}</Td>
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
  const head = <PageHead title="My work" actions={apps.some(a => a.id === 'studio') && seesAny(perms, ['products']) ? <Link prefetch={false} href={appHref('studio')} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">All products</Link> : undefined} />;
  if (!h) return (
    <div className="page-pad">
      {head}
      {error ? <><Notice kind="error">{String((error as any).message || error)}</Notice><Btn kind="tertiary" className="mt-4" onClick={() => refetch()}>Try again</Btn></>
        : <div className="space-y-px" aria-busy="true">{[0, 1, 2, 3, 4, 5].map(i => <div key={i} className="h-11 bg-[#f4f4f4]" />)}</div>}
    </div>
  );
  const acts = Object.values(rights);
  const signOff = acts.some(l => l.includes('validate')) && !acts.some(l => l.includes('approve'));
  const mayEdit = can('products') || can('shared_rules');
  const rows: Row[] = inOrder<Row>([
    ...needsOf(h, signOff),
    ...((h.dataRequests || []) as any[]).map((d): Row => ({ key: `q${d.id}`, type: 'Data', title: d.term, sub: d.note || undefined, project: d.project, from: d.requestedBy, since: d.createdAt, data: d,
      // who keeps the data answers from the list of fields, also when the rule that asks is not theirs to view
      href: d.ruleId && seesAny(perms, ['products', 'shared_rules', 'models']) ? `/p/${d.projectId}/rules/${d.ruleId}` : d.topicId && seesAny(perms, ['products']) ? `/p/${d.projectId}/topics/${d.topicId}` : `/p/${d.projectId}/vocabulary` })),
    ...(mayEdit ? (h.libraryBehind || []) as any[] : []).map((b): Row => ({ key: `l${b.ruleId}`, type: 'Shared rule', title: `${b.name} v${b.latest} is approved`, sub: `${b.product || b.topic} stays on v${b.pin}`, project: b.project, behind: b, href: `/p/${b.projectId}/rules/${b.ruleId}` })),
  ]);
  const [first, ...rest] = rows;
  const mine = myRequestsOf(h);
  const mayProducts = ['products', 'shared_rules'].some(a => perms.admin || (rights[a] || []).some(x => ['edit', 'approve', 'submit'].includes(x)));
  const products = mayProducts ? openProducts(h) : [];
  const again = () => qc.invalidateQueries({ queryKey: ['home'] });
  const ask = (d: any, status: 'DONE' | 'DECLINED') => { close.reset(); setAnswer({ d, status, text: '' }); };

  return (
    <div className="page-pad">
      {head}
      <h2 className="text-[16px] text-[#161616] mb-2">Waiting for you{rows.length > 0 && <span className="ml-2 text-[14px] text-[#525252] tabular-nums">{rows.length}</span>}</h2>
      {!first && <Empty boxed>Nothing is waiting for you</Empty>}
      {first && (
        <section aria-label="First to do" className="list-box !bg-[#edf5ff] !border-[#a6c8ff] px-4 py-4 flex flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex-1 min-w-[min(100%,280px)]">
            <Link prefetch={false} href={first.href} className="text-[16px] font-semibold text-[#161616] break-words hover:underline">{first.title}</Link>
            {whyOf(first) && <div className="mt-0.5 text-[14px] text-[#161616] break-words">{whyOf(first)}</div>}
            <div className="mt-0.5 text-[13px] text-[#525252]" title={first.since ? fmtTime(first.since) : undefined}>{[first.project, waited(first.since) && `Waiting ${waited(first.since)}`].filter(Boolean).join(' · ')}</div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {first.data ? <><Btn kind="tertiary" aria-label={`Decline ${first.data.term}`} onClick={() => ask(first.data, 'DECLINED')}>Decline</Btn><Btn aria-label={`${first.data.term} is ready`} onClick={() => ask(first.data, 'DONE')}>Mark as ready</Btn></>
              : <>{first.behind && <span className="mr-2"><NewerVersion row={first.behind} onDone={again} /></span>}
                <Link prefetch={false} href={first.href} aria-label={`${doWord(first.type)}: ${first.title}`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline">{doWord(first.type)}</Link></>}
          </div>
        </section>
      )}
      {rest.length > 0 && <div className="mt-4">
        <Table search={rest.length > 12} head={['What', { label: 'Project', width: '18%' }, { label: 'Waiting', width: '120px' }, { label: '', width: rest.some(r => r.behind) ? '250px' : '180px' }]}>
          {rest.map(r => (
            <OpenRow key={r.key} href={r.href}>
              <Name href={r.href} title={r.title} sub={whyOf(r)} />
              <Td className="!whitespace-normal">{r.project || '—'}</Td>
              <Td><span title={r.since ? fmtTime(r.since) : undefined}>{waited(r.since) || '—'}</span></Td>
              <Td className="!px-2">{r.data ? (
                <span className="flex justify-end">
                  <button type="button" aria-label={`${r.data.term} is ready`} className={rowBtn} onClick={() => ask(r.data, 'DONE')}>Mark as ready</button>
                  <button type="button" aria-label={`Decline ${r.data.term}`} className={rowBtn} onClick={() => ask(r.data, 'DECLINED')}>Decline</button>
                </span>) : r.behind ? <span className="flex justify-end px-2" onClick={e => e.stopPropagation()}><NewerVersion row={r.behind} onDone={again} /></span>
                : <span className="flex justify-end"><Link prefetch={false} href={r.href} aria-label={`${doWord(r.type)}: ${r.title}`} className={`${rowBtn} inline-flex items-center hover:no-underline`}>{doWord(r.type)}</Link></span>}</Td>
            </OpenRow>))}
        </Table>
      </div>}

      {(mine.length > 0 || products.length > 0) && (
        <div className="grid gap-8 mt-8">
          {mine.length > 0 && (
            <section className="min-w-0">
              <h2 className="text-[16px] text-[#161616] mb-2">Your requests</h2>
              <Table search={false} head={['What', { label: 'State', width: '200px' }, { label: 'Project', width: '18%' }]}>
                {mine.map(r => (
                  <OpenRow key={r.key} href={r.href}>
                    <Name href={r.href} title={r.title} sub={r.note} />
                    <Td><span title={fmtTime(r.at)}><Status tone={r.tone}>{r.state}</Status></span></Td>
                    <Td className="!whitespace-normal">{r.project || '—'}</Td>
                  </OpenRow>))}
              </Table>
            </section>)}
          {products.length > 0 && (
            <section className="min-w-0">
              <h2 className="text-[16px] text-[#161616] mb-2">Your products with open work</h2>
              <Table search={false} head={['Product', { label: 'State', width: '200px' }, { label: 'Failing cases', width: '18%' }]}>
                {products.map((t: any) => { const href = `/p/${t.projectId}/topics/${t.id}`; const fail = t.tests?.fail || 0; return (
                  <OpenRow key={t.id} href={href}>
                    <Name href={href} title={t.name} sub={t.project} />
                    <Td>{t.state === 'review' ? <Status tone="attn">In review</Status> : t.changes ? <Status tone="draft">{t.changes} not approved yet</Status> : t.state === 'live' ? <Status tone="pass">Approved</Status> : t.state === 'empty' ? <Status tone="draft">No rules yet</Status> : <Status tone="draft">Draft</Status>}</Td>
                    <Td>{fail ? <Link prefetch={false} href={`${href}?step=cases&failing=1`} aria-label={`${fail} failing cases of ${t.name}`} className="text-[#da1e28] hover:underline">{fail} of {t.tests.total}</Link> : <span className="text-[#525252]">{t.tests?.total ? 'None' : 'No cases'}</span>}</Td>
                  </OpenRow>); })}
              </Table>
            </section>)}
        </div>
      )}
      {answer && (
        <Modal title={answer.status === 'DONE' ? `${answer.d.term} is ready` : `Decline ${answer.d.term}`} onClose={() => setAnswer(null)} onSubmit={() => close.mutate(answer)} submitLabel={answer.status === 'DONE' ? 'Mark as ready' : 'Decline request'} danger={answer.status === 'DECLINED'}
          submitDisabled={close.isPending || (answer.status === 'DECLINED' && !answer.text.trim())} error={close.error ? String((close.error as any).message) : null}>
          <TextArea id="dr-answer" rows={4} mono={false} label={answer.status === 'DONE' ? `Answer to ${answer.d.requestedBy} (optional)` : `Why it cannot come, for ${answer.d.requestedBy}`} value={answer.text} onChange={(text: string) => setAnswer({ ...answer, text })} />
        </Modal>
      )}
    </div>
  );
}
