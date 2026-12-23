'use client';
// Scorecards: the list on the left, the chosen card beside it. Its tabs: what it takes and gives, its versions (Model
// Validation signs off, then an approver decides), the products that use it with the effect of a new version, and a try-out.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lastVersion, rememberVersion } from '@/lib/carry';
import { api } from '@/lib/api';
import { seesAny, useCan, usePerms } from '@/lib/perms';
import { listState } from '@/lib/rule-status';
import { useTerms } from '@/lib/terms';
import { Empty, Status, TabRow } from '@/components/ui/frame';
import { Btn, Input, Modal, Notice, PageHead, Table, Td, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { InputFields } from '@/components/test/FieldsEditor';
import { useVersionDecision } from '@/components/models/useVersionDecision';

const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const r2 = (x: any) => (typeof x === 'number' ? Math.round(x * 100) / 100 : x ?? '—');
const link = 'text-[#0f62fe] hover:underline';
const toneOfVersion = (s: string) => (s === 'Approved' ? 'pass' : /^Waiting/.test(s) ? 'attn' : /Sent back/.test(s) ? 'fail' : 'draft') as any;
const H3 = ({ children }: { children: React.ReactNode }) => <h3 className="m-0 mb-2 text-[14px] font-semibold text-[#161616]">{children}</h3>;

export default function ScorecardsPage() {
  const { projectId } = useParams<{ projectId: string }>(); const router = useRouter();
  const search = useSearchParams(); const qc = useQueryClient(); const can = useCan({ projectId }); const { label } = useTerms(projectId);
  const { data: list = [], isSuccess: listed, error: listErr } = useQuery({ queryKey: ['scorecards', projectId], queryFn: () => api.get<any[]>(`/platform/scorecards?project_id=${projectId}`) });
  // a scorecard made inside one product is a scorecard too; it opens as the rule it is
  const { data: scRules = [], isSuccess: ruled } = useQuery({ queryKey: ['rules', projectId, 'scorecards'], queryFn: () => api.get<any[]>(`/rules?project_id=${projectId}`).then(rs => rs.filter((r: any) => String(r.type).toUpperCase() === 'SCORECARD')) });
  const inProducts = (scRules as any[]).filter(r => !(list as any[]).some(x => x.id === r.id));
  const id = search.get('sel') || search.get('id') || (list as any[])[0]?.id || '';
  const tab = ['versions', 'products', 'try'].includes(search.get('tab') || '') ? search.get('tab')! : 'about';
  const at = (sel: string, t = tab) => `/p/${projectId}/scorecards?sel=${sel}${t === 'about' ? '' : `&tab=${t}`}`;
  const { data: sc, error: loadErr } = useQuery({ queryKey: ['scorecard', id], queryFn: () => api.get<any>(`/platform/scorecards/${id}`), enabled: !!id });
  const refresh = () => { qc.invalidateQueries({ queryKey: ['scorecards', projectId] }); qc.invalidateQueries({ queryKey: ['scorecard', id] }); };

  const [making, setMaking] = useState(false); const [note, setNote] = useState('');
  const newVersion = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/scorecards/${id}/versions`, { note }), onSuccess: () => { setNote(''); setMaking(false); refresh(); router.replace(at(id, 'versions'), { scroll: false }); } });
  const waiting = (sc?.versions || []).find((v: any) => /^Waiting/.test(v.status));
  const turn = useVersionDecision({ v: waiting, name: sc?.name || '', url: `/platform/scorecards/${id}/versions/${waiting?.version}/decide`, mayValidate: can('models', 'validate', { ruleId: id }), onDone: refresh });
  const make = sc?.canEdit && sc.draftChanged ? <Btn kind={turn.primary ? 'tertiary' : undefined} onClick={() => { newVersion.reset(); setMaking(true); }}>Make a version</Btn> : null;

  if (listed && ruled && !(list as any[]).length && !inProducts.length) return (
    <div className="page-pad"><PageHead title="Scorecards" primary={can('models') && <Link data-kind="primary" href={`/p/${projectId}/rules?new=1&type=SCORECARD`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline">New scorecard</Link>} />
      <Empty boxed>No scorecards yet</Empty></div>
  );
  const err = (listErr || loadErr) as any;
  const row = (on: boolean) => `block px-4 py-3 border-l-2 hover:no-underline ${on ? 'border-[#0f62fe] bg-[#e8e8e8]' : 'border-transparent hover:bg-[#f4f4f4]'}`;
  return (
    <div className="page-pad">
      <PageHead title="Scorecards" actions={turn.primary ? <>{make}{turn.sendBack}</> : undefined} primary={turn.primary || make || undefined} />
      {turn.dialog}
      {making && <Modal title={`New version of ${sc.name}`} onClose={() => setMaking(false)} onSubmit={() => newVersion.mutate()} submitLabel="Make version" submitDisabled={newVersion.isPending || !note.trim()} error={newVersion.error ? String((newVersion.error as any).message) : null}>
        <Input id="sc-note" label="What changed" value={note} onChange={setNote} />
      </Modal>}
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}
      <div className="grid gap-4 lg:grid-cols-[260px_minmax(0,1fr)] items-start">
        <nav aria-label="Scorecards" className="list-box overflow-hidden">
          {(list as any[]).map(x => <Link key={x.id} href={at(x.id)} scroll={false} aria-current={x.id === id ? 'true' : undefined} className={row(x.id === id)}>
            <div className="text-[14px] text-[#161616] break-words">{x.name}</div>
            <div className="text-[12px] text-[#525252]">{x.versions?.some((v: any) => /^Waiting/.test(v.status)) ? 'Waiting · ' : ''}{x.latestApproved ? `version ${x.latestApproved}` : 'not approved yet'} · {x.products.length} product{x.products.length === 1 ? '' : 's'}</div>
          </Link>)}
          {inProducts.length > 0 && <><div className="px-4 pt-3 pb-1 text-[12px] text-[#525252]">Used in one product</div>
            {inProducts.map(r => <Link key={r.id} href={`/p/${projectId}/rules/${r.id}`} className={row(false)}><div className="text-[14px] text-[#161616] break-words">{r.name}</div><div className="text-[12px] text-[#525252]">{listState(r).words}</div></Link>)}</>}
        </nav>

        {sc && <div className="list-box min-w-0">
          <div className="px-4 pt-4">
            <h2 className="m-0 text-[18px] leading-7 font-semibold text-[#161616]">{sc.name}</h2>
            <div className="mt-1 text-[14px] text-[#525252]">Owner {sc.ownerTeam} · {sc.latestApproved ? `version ${sc.latestApproved} is approved` : 'no approved version yet'}{sc.draftChanged ? ' · the draft has changes that are in no version' : ''}</div>
            {waiting && <div className="mt-2 text-[14px]"><Status tone="attn">Version {waiting.version}: {waiting.status.charAt(0).toLowerCase() + waiting.status.slice(1)}</Status>
              {waiting.review?.signedOffAt && <span className="text-[#525252]"> · signed off by {waiting.review.signedOffBy}, {fmtTime(waiting.review.signedOffAt)}</span>}
              {turn.why && <span className="text-[#525252]"> · {turn.why}</span>}</div>}
          </div>
          <div className="mt-2 border-b border-[#e0e0e0]"><TabRow tab={tab} tabs={[{ key: 'about', label: 'What it does', href: at(sc.id, 'about') }, { key: 'versions', label: 'Versions', count: sc.versions.length, href: at(sc.id, 'versions') },
            { key: 'products', label: 'Products', count: sc.products.length, href: at(sc.id, 'products') }, { key: 'try', label: 'Try it', href: at(sc.id, 'try') }]} /></div>
          {tab === 'about' && <About sc={sc} projectId={projectId} label={label} />}
          {tab === 'versions' && <div className="p-4"><Table head={['Version', 'Status', 'What changed', 'Made', 'Signed off', 'Approved']} empty={!sc.versions.length ? <Empty>No versions yet</Empty> : null}>
            {sc.versions.map((v: any) => <tr key={v.version}>
              <Td>{v.version}</Td><Td><Status tone={toneOfVersion(v.status)}>{v.status}</Status></Td><Td className="max-w-[320px]"><div className="truncate" title={v.note}>{v.note}</div></Td><Td>{fmtTime(v.at)}</Td>
              <Td>{v.review?.signedOffAt ? <>{v.review.signedOffBy}<div className="text-[12px] text-[#525252]">{fmtTime(v.review.signedOffAt)}</div></> : '—'}</Td>
              <Td>{v.status === 'Approved' && v.approvedBy ? <>{v.approvedBy}<div className="text-[12px] text-[#525252]">{fmtTime(v.approvedAt)}</div></> : '—'}</Td>
            </tr>)}
          </Table></div>}
          {tab === 'products' && <Products key={sc.id} sc={sc} projectId={projectId} onAdopted={refresh} />}
          {tab === 'try' && <TryIt key={sc.id} sc={sc} label={label} />}
        </div>}
      </div>
    </div>
  );
}

/** What it reads and what it gives back; the points and formulas are for the team that owns it. */
function About({ sc, projectId, label }: { sc: any; projectId: string; label: (p: string) => string }) {
  const gives: [string, string][] = [['Score', sc.outputs.score], ['Band', sc.outputs.band], ['Reasons', (sc.outputs.reasons || []).map(label).join(', ')]];
  return (
    <div className="p-4 grid gap-8 md:grid-cols-2 text-[14px]">
      <section><H3>Data it reads ({sc.inputs.length})</H3>
        <ul className="m-0 p-0 list-none">{sc.inputs.map((w: string) => <li key={w} title={w} className="py-1 break-words">{label(w)}</li>)}</ul></section>
      <div className="space-y-6">
        <section><H3>What it gives</H3>
          <dl className="m-0">{gives.map(([k, v]) => <div key={k} className="grid grid-cols-[96px_minmax(0,1fr)] py-1"><dt className="text-[#525252]">{k}</dt><dd className="m-0 break-words" title={k === 'Reasons' ? undefined : v}>{!v ? '—' : k === 'Reasons' ? v : label(v)}</dd></div>)}</dl></section>
        {sc.segments?.length > 0 && <section><H3>Segments</H3>
          {sc.segments.map((s: any, i: number) => <div key={i} className="py-1 break-words">{s.label}{s.version ? ` (version ${s.version})` : ''}<div className="font-mono text-[13px] text-[#525252]">{s.when}</div></div>)}</section>}
        <section><H3>Points and formulas</H3>
          {sc.canEdit && sc.internals ? <Link className={link} href={`/p/${projectId}/rules/${sc.id}`}>Open the points ({sc.internals.lines} lines)</Link> : <div className="text-[#525252]">Only {sc.ownerTeam} sees and changes them</div>}</section>
        <section><H3>Address for other systems</H3><div className="font-mono text-[13px] break-all">POST {sc.api}</div></section>
      </div>
    </div>
  );
}

/** Who uses which version, and what a newer one would change on that product's own cases before it is taken. */
function Products({ sc, projectId, onAdopted }: { sc: any; projectId: string; onAdopted: () => void }) {
  const can = useCan({ projectId }); const perms = usePerms();
  // a version that was sent back or withdrawn is not one a product could take
  const newest = sc.versions.find((v: any) => !/^(Sent back|Withdrawn)$/.test(v.status))?.version; const approved = sc.versions.filter((v: any) => v.status === 'Approved').map((v: any) => v.version);
  const [on, setOn] = useState<any>(null);
  const impact = useMutation({ meta: { silent: true }, mutationFn: (u: any) => api.post<any>(`/platform/scorecards/${sc.id}/impact`, { topicId: u.topicId, version: newest }) });
  const adopt = useMutation({ meta: { silent: true }, mutationFn: (u: any) => api.post<any>(`/platform/scorecards/${sc.id}/adopt`, { topicId: u.topicId, version: newest }), onSuccess: onAdopted });
  const d = impact.data; const moved = (d?.rows || []).filter((r: any) => r.changed || r.scoreBefore !== r.scoreAfter);
  const err = (impact.error || adopt.error) as any;
  if (!sc.products.length) return <Empty action={seesAny(perms, ['products']) && <Link href={`/p/${projectId}/topics`} className="h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline">Open products</Link>}>No product uses this scorecard yet. Open a product, choose New rule there and take it from the library</Empty>;
  return (
    <div className="p-4">
      <Table head={['Product', 'Uses version', '']}>
        {sc.products.map((u: any) => <tr key={u.ruleId} aria-current={on?.ruleId === u.ruleId ? 'true' : undefined}>
          <Td><Link href={`/p/${projectId}/topics/${u.topicId}`} className={link}>{u.product}</Link>{u.topic && u.topic !== u.product && <div className="text-[12px] text-[#525252]">{u.topic}</div>}</Td>
          <Td>{u.pin === 'latest' ? 'The latest' : u.pin}{u.behind ? <span className="text-[#525252]"> · version {sc.latestApproved} is available</span> : ''}</Td>
          <Td className="text-right">{newest && <button type="button" disabled={impact.isPending} onClick={() => { setOn(u); adopt.reset(); impact.mutate(u); }} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40">What version {newest} changes</button>}</Td>
        </tr>)}
      </Table>
      {err && <div className="mt-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}
      {on && !impact.error && <section className="mt-6" aria-live="polite">
        <H3>{on.product}: version {d?.from ?? on.pin} to version {newest}</H3>
        {impact.isPending && <div className="text-[14px] text-[#525252]">Running the cases of the product on both versions</div>}
        {d && <>
          <div className="text-[14px] mb-3">{d.total ? `${d.changed} of ${d.total} cases change · approval rate ${pc(d.approvalBefore)} to ${pc(d.approvalAfter)}` : 'This product has no cases yet, so the effect cannot be shown'}</div>
          {moved.length > 0 && <Table head={['Case', { label: 'Score before', right: true }, { label: 'Score after', right: true }, 'Band', 'Outcome']}>
            {moved.slice(0, 50).map((r: any) => <tr key={r.id}><Td className="whitespace-normal">{r.name}</Td><Td className="text-right">{r2(r.scoreBefore)}</Td><Td className="text-right">{r2(r.scoreAfter)}</Td>
              <Td>{r.bandBefore === r.bandAfter ? r.bandAfter ?? '—' : `${r.bandBefore ?? '—'} to ${r.bandAfter ?? '—'}`}</Td><Td>{r.outcomeBefore === r.outcomeAfter ? r.outcomeAfter ?? '—' : `${r.outcomeBefore ?? '—'} to ${r.outcomeAfter ?? '—'}`}</Td></tr>)}
          </Table>}
          {moved.length > 50 && <div className="mt-1 text-[13px] text-[#525252]">The first 50 of {moved.length} cases that change</div>}
          <div className="flex flex-wrap items-center gap-2 mt-3">
            {can('products', 'edit', { product: on.product, topicId: on.topicId }) && (approved.includes(newest)
              ? <Btn kind="tertiary" disabled={adopt.isPending} onClick={() => adopt.mutate(on)}>Use version {newest} in {on.product}</Btn>
              : <span className="text-[14px] text-[#525252]">Version {newest} can be used after it is approved</span>)}
            <Link className="h-9 rounded px-3.5 flex items-center text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline" href={`/p/${projectId}/topics/${on.topicId}/challengers`}>Run as challenger</Link>
          </div>
          {adopt.data && <div className="mt-3"><Notice kind={adopt.data.adopted ? 'success' : 'warning'}>{adopt.data.adopted ? adopt.data.waits ? `${on.product} has version ${adopt.data.version} as a draft: callers get it once the product is approved` : `${on.product} uses version ${adopt.data.version} now` : `Not changed: ${adopt.data.failed.length} of ${adopt.data.total} cases fail on version ${adopt.data.version}`}</Notice></div>}
        </>}
      </section>}
    </div>
  );
}

/** Values in, the score beside them. */
function TryIt({ sc, label }: { sc: any; label: (p: string) => string }) {
  const [input, setInput] = useState<Record<string, any>>({}); const [v, setV] = useState('');
  // the version last tried comes back, when this card still has it
  useEffect(() => { const was = lastVersion(sc.id); if (sc.versions.some((x: any) => String(x.version) === was)) setV(was); }, [sc.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/platform/scorecards/${sc.id}/score?v=${v}`, { input }) });
  const o = run.data; const wrong = Object.entries(o?.errors || {});
  return (
    <div className="p-4 grid gap-8 lg:grid-cols-[minmax(0,1fr)_280px] items-start">
      <InputFields value={input} onChange={x => { setInput(x); run.reset(); }} fields={sc.inputs.map((name: string) => ({ name }))} label={label} title="Values" />
      <div className="lg:sticky lg:top-[calc(var(--head-h,105px)+16px)]">
        <label htmlFor="sc-v" className="block text-[12px] text-[#525252] mb-1.5">Version</label>
        <Dropdown id="sc-v" value={v} onChange={x => { setV(x); rememberVersion(sc.id, x); run.reset(); }} options={[{ value: '', label: 'Latest approved' }, ...sc.versions.map((x: any) => ({ value: String(x.version), label: `Version ${x.version}` }))]} />
        <div className="mt-3"><Btn kind="tertiary" disabled={run.isPending} onClick={() => run.mutate()}>Score</Btn></div>
        <div className="mt-4 text-[14px]" aria-live="polite">
          {run.error && <div className="text-[#da1e28] break-words">{String((run.error as any).message || run.error)}</div>}
          {o && <dl className="m-0">{([['Score', r2(o.score)], ['Band', o.band ?? '—'], ['Reasons', (o.reasons || []).map(label).join(', ') || '—'], ...(o.segment ? [['Segment', o.segment]] : []), ['Version', o.version]] as [string, any][]).map(([k, x]) =>
            <div key={k} className="grid grid-cols-[96px_minmax(0,1fr)] py-1 border-b border-[#e0e0e0]"><dt className="text-[#525252]">{k}</dt><dd className="m-0 break-words tabular-nums">{String(x)}</dd></div>)}</dl>}
          {wrong.length > 0 && <div className="mt-2 text-[#da1e28] break-words">Could not be worked out: {wrong.map(([k]) => label(k)).join(', ')}</div>}
        </div>
      </div>
    </div>
  );
}
