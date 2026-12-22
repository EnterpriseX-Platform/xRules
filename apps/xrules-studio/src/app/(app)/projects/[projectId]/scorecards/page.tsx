'use client';
import { GroupedList } from '@/components/ui/GroupedList';
import { lastVersion, rememberVersion } from '@/lib/carry';
import { LifecycleBar } from '@/components/ui/Lifecycle';
import { Status } from '@/components/ui/frame';
// Scorecards: the contract products see (inputs, outputs, version, owner, approval), the versions Model Validation
// approves, the products that pin a version, and the impact of a new version on each product before it adopts.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Input, Notice, Table, Td, TextArea, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useCan } from '@/lib/perms';

const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const r2 = (x: any) => (typeof x === 'number' ? Math.round(x * 100) / 100 : x ?? '—');

export default function ScorecardsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const search = useSearchParams(); const qc = useQueryClient();
  const { data: list = [] } = useQuery({ queryKey: ['scorecards', projectId], queryFn: () => api.get<any[]>(`/platform/scorecards?project_id=${projectId}`) });
  const [sel, setSel] = useState(search.get('id') || '');
  const urlSel = useSearchParams()?.get('sel') || '';
  const { data: scRules = [] } = useQuery({ queryKey: ['rules', projectId, 'scorecards'], queryFn: () => api.get<any[]>(`/rules?project_id=${projectId}`).then(rs => rs.filter((r: any) => String(r.type).toUpperCase() === 'SCORECARD')) });
  const id = urlSel || sel || (list as any[])[0]?.id || '';
  const { data: sc, error: loadErr } = useQuery({ queryKey: ['scorecard', id], queryFn: () => api.get<any>(`/platform/scorecards/${id}`), enabled: !!id });
  const can = useCan({ projectId }); const mayDecide = can('models', 'validate');   // the API asks for the team that validates models
  const refresh = () => { qc.invalidateQueries({ queryKey: ['scorecards', projectId] }); qc.invalidateQueries({ queryKey: ['scorecard', id] }); };
  const [note, setNote] = useState('');
  const newVersion = useMutation({ mutationFn: () => api.post(`/platform/scorecards/${id}/versions`, { note }), onSuccess: () => { setNote(''); refresh(); } });
  const decide = useMutation({ mutationFn: (b: { v: number; decision: string }) => api.post(`/platform/scorecards/${id}/versions/${b.v}/decide`, { decision: b.decision }), onSuccess: refresh });
  const [impactFor, setImpactFor] = useState<{ topicId: string; version: number } | null>(null);
  const impact = useMutation({ mutationFn: (b: { topicId: string; version: number }) => api.post<any>(`/platform/scorecards/${id}/impact`, b) });
  const adopt = useMutation({ mutationFn: (b: { topicId: string; version: number; force?: boolean }) => api.post<any>(`/platform/scorecards/${id}/adopt`, b), onSuccess: refresh });
  const [tryIn, setTryIn] = useState('{\n  "CreditBureau.BureauScore": 939\n}'); const [tryV, setTryV0] = useState('');
  // the version last tried on this scorecard comes back when you return
  const setTryV = (v: string) => { setTryV0(v); if (id) rememberVersion(id, v); };
  useEffect(() => { if (id) setTryV0(lastVersion(id)); }, [id]);
  const tryIt = useMutation({ mutationFn: () => api.post<any>(`/platform/scorecards/${id}/score?v=${tryV}`, { input: JSON.parse(tryIn) }) });
  const err = (loadErr || newVersion.error || decide.error || impact.error || adopt.error || tryIt.error) as any;
  const approvedVersions = (sc?.versions || []).filter((v: any) => v.status === 'Approved').map((v: any) => v.version);

  return (
    <div className="page-pad max-w-[1280px]">
      <div className="page-head"><h1 className="text-[28px] leading-9 text-[#161616]">Scorecards</h1></div>
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}
            <div className="mb-4"><GroupedList listKey="scorecards" groupDefault="tag"
        rows={[...(list as any[]).map((x: any) => ({ ...x, name: `${x.code} · ${x.name}`, tags: [x.ownerTeam].filter(Boolean), product: x.products?.[0]?.product || null, status: x.latestApproved ? 'Approved' : 'Draft' })),
          // scorecard rules made in products (not yet a shared scorecard) are scorecards too
          ...(scRules as any[]).filter(r => !(list as any[]).some((x: any) => x.id === r.id)).map(r => ({ id: r.id, name: r.name, products: [], latestApproved: r.status === 'published' ? r.version : null, status: r.status === 'published' ? 'Live' : 'Draft', tags: ['In a product'], _rule: true }))]}
        emptyText="No scorecards in this project yet"
        hrefFor={(x: any) => x._rule ? `/p/${projectId}/rules/${x.id}` : `/p/${projectId}/scorecards?sel=${x.id}`}
        columns={[
          { header: 'Scorecard', cell: (x: any) => <span className={x.id === id ? 'font-semibold' : ''}>{x.name}</span> },
          { header: 'Approved', cell: (x: any) => <span className="text-[13px] text-[#525252]">v{x.latestApproved ?? '—'}</span> },
          { header: 'Products', cell: (x: any) => <span className="text-[13px] text-[#525252] tabular-nums">{x.products.length}</span>, align: 'right' },
        ]} /></div>
      <div className="grid gap-4 items-start">

        {sc && <div className="space-y-4">
          <div className="bg-white p-4">
            <div className="text-[20px]">Scorecard {sc.code} · {sc.name}</div>
            <div className="mt-2">{(() => {
              const last = sc.versions?.[0]; const waiting = last?.status === 'Waiting for Model Validation';
              const stage = sc.draftChanged ? 'Draft' : waiting ? 'Waiting approval' : sc.products?.length && sc.latestApproved ? 'Live' : sc.latestApproved ? 'Ready' : 'Draft';
              return <LifecycleBar stage={stage} waitingOn={waiting ? sc.approverTeam : sc.draftChanged ? sc.ownerTeam : undefined} />;
            })()}</div>
            <div className="text-[13px] text-[#525252] mt-1">Owner {sc.ownerTeam} · approved by {sc.approverTeam} · latest approved v{sc.latestApproved ?? '—'}{sc.draftChanged ? ' · draft has changes not in a version' : ''}</div>
            <div className="grid md:grid-cols-2 gap-6 mt-4">
              <div>
                <div className="text-[14px] font-semibold mb-2">Inputs ({sc.inputs.length})</div>
                <div className="font-mono text-[13px] leading-6">{sc.inputs.map((w: string) => <div key={w}>{w}</div>)}</div>
              </div>
              <div>
                <div className="text-[14px] font-semibold mb-2">Outputs</div>
                <table className="text-[13px]"><tbody>
                  <tr><td className="pr-4 py-1 text-[#525252]">score</td><td className="font-mono">{sc.outputs.score}</td></tr>
                  <tr><td className="pr-4 py-1 text-[#525252]">band</td><td className="font-mono">{sc.outputs.band || '—'}</td></tr>
                  <tr><td className="pr-4 py-1 text-[#525252]">reason codes</td><td className="font-mono">{(sc.outputs.reasons || []).join(', ') || '—'}</td></tr>
                  <tr><td className="pr-4 py-1 text-[#525252]">scorecard id</td><td className="font-mono">band:score, e.g. 10:1076</td></tr>
                </tbody></table>
                {sc.segments?.length > 0 && <>
                  <div className="text-[14px] font-semibold mt-4 mb-2">Segments</div>
                  {sc.segments.map((s: any, i: number) => <div key={i} className="text-[13px]"><span className="font-mono">{s.when}</span> → {s.label}{s.version ? ` (v${s.version})` : ''}</div>)}
                </>}
                <div className="text-[14px] font-semibold mt-4 mb-1">API for Risk</div>
                <div className="font-mono text-[13px]">POST {sc.api}</div>
              </div>
            </div>
            {!sc.canEdit && <div className="text-[13px] text-[#525252] mt-4">The inside (points, bins, formulas) is owned by {sc.ownerTeam}. Products see this contract.</div>}
            {sc.canEdit && sc.internals && <div className="text-[13px] mt-4"><Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/rules/${sc.id}`}>Open the inside ({sc.internals.lines} lines)</Link></div>}
          </div>

          <div className="bg-white">
            <div className="h-12 px-4 flex items-center justify-between border-b border-[#e0e0e0]"><div className="text-[16px]">Versions</div></div>
            <Table head={['Version', 'Status', 'Note', 'Made', 'Approved', '']}>
              {sc.versions.map((v: any) => (
                <tr key={v.version}>
                  <Td>v{v.version}</Td><Td><Status tone={v.status === 'Approved' ? 'pass' : /^Waiting/.test(v.status) ? 'attn' : /Reject|Sent back/.test(v.status) ? 'fail' : 'draft'}>{v.status}</Status></Td><Td className="whitespace-normal">{v.note}</Td><Td>{fmtTime(v.at)}</Td>
                  <Td>{v.approvedBy ? `${v.approvedBy} · ${fmtTime(v.approvedAt)}` : '—'}</Td>
                  <Td>{mayDecide && v.status === 'Waiting for Model Validation' && <div className="flex gap-1"><Btn kind="ghost" onClick={() => decide.mutate({ v: v.version, decision: 'approve' })}>Approve</Btn><Btn kind="ghost" onClick={() => decide.mutate({ v: v.version, decision: 'reject' })}>Send back</Btn></div>}</Td>
                </tr>
              ))}
            </Table>
            {sc.canEdit && <div className="p-4 flex items-end gap-2 border-t border-[#e0e0e0]">
              <div className="flex-1"><Input id="sc-note" label="New version from the draft" value={note} onChange={setNote} placeholder="What changed" /></div>
              <Btn disabled={newVersion.isPending} onClick={() => newVersion.mutate()}>Make version</Btn>
            </div>}
          </div>

          <div className="bg-white">
            <div className="h-12 px-4 flex items-center border-b border-[#e0e0e0] text-[16px]">Products using it</div>
            <Table head={['Product', 'Step', 'Pinned', '', '']}>
              {sc.products.map((u: any) => (
                <tr key={u.ruleId}>
                  <Td>{u.product}</Td><Td>{u.topic}</Td><Td>{u.pin === 'latest' ? 'Latest' : `v${u.pin}`}{u.behind ? ` · v${sc.latestApproved} available` : ''}</Td>
                  <Td>{sc.versions[0] && <Btn kind="ghost" disabled={impact.isPending} onClick={() => { const b = { topicId: u.topicId, version: sc.versions[0].version }; setImpactFor(b); impact.mutate(b); }}>Impact of v{sc.versions[0].version}</Btn>}</Td>
                  <Td><Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/go-live?product=${encodeURIComponent(u.product)}`}>Ready to go live?</Link></Td>
                </tr>
              ))}
            </Table>
          </div>

          {impactFor && <div className="bg-white p-4">
            <div className="text-[16px] mb-1">Impact on {sc.products.find((u: any) => u.topicId === impactFor.topicId)?.product}: v{impact.data?.from ?? '…'} → v{impact.data?.to ?? impactFor.version}</div>
            {impact.isPending && <div className="text-[14px] text-[#525252]">Running the product's cases on both versions…</div>}
            {impact.data && <>
              <div className="text-[14px] mb-3">{impact.data.total} cases · approval rate {pc(impact.data.approvalBefore)} → {pc(impact.data.approvalAfter)} · {impact.data.changed} changed</div>
              <Table head={['Case', 'Score before', 'Score after', 'Band', 'Outcome']}>
                {impact.data.rows.filter((r: any) => r.changed || r.scoreBefore !== r.scoreAfter).slice(0, 50).map((r: any) => (
                  <tr key={r.id}><Td>{r.name}</Td><Td>{r2(r.scoreBefore)}</Td><Td>{r2(r.scoreAfter)}</Td><Td>{r.bandBefore} → {r.bandAfter}</Td><Td>{r.outcomeBefore} → {r.outcomeAfter}</Td></tr>
                ))}
              </Table>
              <div className="flex gap-2 mt-3">
                {can('products', 'edit', { product: sc.products.find((u: any) => u.topicId === impactFor.topicId)?.product, topicId: impactFor.topicId }) && <Btn disabled={adopt.isPending || !approvedVersions.includes(impactFor.version)} onClick={() => adopt.mutate(impactFor)} title={!approvedVersions.includes(impactFor.version) ? 'Model Validation has not approved this version' : undefined}>Adopt v{impactFor.version}</Btn>}
                <Link className="h-10 px-4 flex items-center text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" href={`/p/${projectId}/topics/${impactFor.topicId}/challengers`}>Run as challenger</Link>
              </div>
              {adopt.data && <div className="mt-3"><Notice kind={adopt.data.adopted ? 'success' : 'warning'}>{adopt.data.adopted ? `Adopted v${adopt.data.version}` : `Not adopted: ${adopt.data.failed.length} of ${adopt.data.total} cases fail on v${adopt.data.version}`}</Notice></div>}
            </>}
          </div>}

          <div className="bg-white p-4">
            <div className="text-[16px] mb-3">Test</div>
            <div className="grid md:grid-cols-2 gap-4">
              <div>
                <TextArea id="sc-try" label="Input" value={tryIn} onChange={setTryIn} rows={8} />
                <div className="flex items-end gap-2 mt-2">
                  <div className="w-[200px]"><div className="text-[12px] text-[#525252] mb-1.5">Version</div><Dropdown id="sc-v" value={tryV} onChange={setTryV} options={[{ value: '', label: 'Latest approved' }, ...sc.versions.map((v: any) => ({ value: String(v.version), label: `v${v.version}` }))]} /></div>
                  <Btn disabled={tryIt.isPending} onClick={() => tryIt.mutate()}>Score</Btn>
                </div>
              </div>
              <pre className="bg-[#f4f4f4] p-3 text-[12px] overflow-auto max-h-[260px]">{tryIt.data ? JSON.stringify({ ...tryIt.data, errors: undefined }, null, 2) : ''}</pre>
            </div>
          </div>
        </div>}
      </div>
    </div>
  );
}
