'use client';
// What if: keep the product's rules as they are now (baseline), change drafts, then run every case both ways and read
// approval rate, credit line and outcome mix before / after, with each case that changed and why (link to the run).
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Table, Td, Btn, Panel, Notice, fmtTime } from '@/components/pipeline/ui';
import { useCan } from '@/lib/perms';

const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
const money = (x?: number | null) => (x == null ? '—' : Math.round(x).toLocaleString('en-US'));
const val = (v: any) => (v == null || v === '' ? '—' : typeof v === 'number' ? (Math.round(v * 100) / 100).toLocaleString('en-US') : typeof v === 'object' ? JSON.stringify(v) : String(v));
const delta = (a?: number | null, b?: number | null, f: (x: number) => string = x => money(x)) => (a == null || b == null || a === b ? '' : `${b > a ? '+' : '−'}${f(Math.abs(b - a))}`);

export default function ImpactPage() {
  const { projectId, topicId } = useParams<{ projectId: string; topicId: string }>();
  const can = useCan({ projectId, topicId }); const qc = useQueryClient();
  const { data: topic } = useQuery({ queryKey: ['topic', topicId], queryFn: () => api.get<any>(`/platform/topics/${topicId}`) });
  const base = topic?.settings?.baseline;
  const keep = useMutation({ mutationFn: () => api.post<any>(`/platform/topics/${topicId}/baseline`, {}), onSuccess: () => { qc.invalidateQueries({ queryKey: ['topic', topicId] }); run.reset(); } });
  const run = useMutation({ mutationFn: () => api.post<any>(`/platform/topics/${topicId}/impact`, {}) });
  const r = run.data;
  const err = (keep.error || run.error) as any;
  const outcomes = r ? Array.from(new Set([...Object.keys(r.before.outcomes || {}), ...Object.keys(r.after.outcomes || {})])) : [];

  return (
    <div className="page-pad max-w-[1280px]">
      <div className="text-[13px] mb-1"><Link href={`/p/${projectId}/topics/${topicId}`} className="text-[#0f62fe] hover:underline">{topic?.name || 'Product'}</Link></div>
      <h1 className="text-[28px] leading-9 text-[#161616] mb-4">What if</h1>
      {err && <div className="mb-4"><Notice kind="error">{String(err.message || err)}</Notice></div>}

      <Panel title="Baseline">
        <div className="flex flex-wrap items-center gap-3 text-[14px]">
          <span>{base ? `Saved ${fmtTime(base.at)} by ${base.by} · ${Object.keys(base.rules || {}).length} rules` : 'No baseline saved'}</span>
          {can('products', 'edit', { product: topic?.product }) && <Btn kind={base ? 'tertiary' : 'primary'} onClick={() => keep.mutate()} disabled={keep.isPending}>{base ? 'Save as baseline again' : 'Save as baseline'}</Btn>}
          {base && <Btn onClick={() => run.mutate()} disabled={run.isPending}>Compare with baseline</Btn>}
          {run.isPending && <span className="text-[#525252]">Running every case twice</span>}
        </div>
      </Panel>

      {r && <div className="space-y-4 mt-4">
        <Panel title="Before and after">
          <div className="text-[14px] text-[#525252] mb-3">{r.before.cases} cases · {r.changed.length} answered differently · rules changed since the baseline: {r.changedDecisions.length ? r.changedDecisions.map((d: any) => `${d.name} (${d.change === 'added' ? 'new' : 'edited'})`).join(', ') : 'none'}</div>
          <Table head={['', 'Baseline', 'Now', 'Change']}>
            <tr><Td>Approved</Td><Td mono>{r.before.approved}</Td><Td mono>{r.after.approved}</Td><Td mono>{delta(r.before.approved, r.after.approved, x => String(x))}</Td></tr>
            <tr><Td>Approval rate</Td><Td mono>{pc(r.before.approvalRate)}</Td><Td mono>{pc(r.after.approvalRate)}</Td><Td mono>{delta(r.before.approvalRate, r.after.approvalRate, x => `${(x * 100).toFixed(1)} pts`)}</Td></tr>
            <tr><Td>Average credit line (approved)</Td><Td mono>{money(r.before.avgApprovedLine)}</Td><Td mono>{money(r.after.avgApprovedLine)}</Td><Td mono>{delta(r.before.avgApprovedLine, r.after.avgApprovedLine)}</Td></tr>
            <tr><Td>Total credit line (approved)</Td><Td mono>{money(r.before.totalApprovedLine)}</Td><Td mono>{money(r.after.totalApprovedLine)}</Td><Td mono>{delta(r.before.totalApprovedLine, r.after.totalApprovedLine)}</Td></tr>
            {outcomes.map(o => <tr key={o}><Td>{o}</Td><Td mono>{r.before.outcomes[o] || 0}</Td><Td mono>{r.after.outcomes[o] || 0}</Td><Td mono>{delta(r.before.outcomes[o] || 0, r.after.outcomes[o] || 0, x => String(x))}</Td></tr>)}
          </Table>
        </Panel>

        <Panel title={`Cases that changed (${r.changed.length})`}>
          {r.changed.length === 0 ? <div className="text-[14px] text-[#525252]">Every case gets the same answer as the baseline.</div> :
            <Table head={['Case', 'Baseline', 'Now', 'Why', '']}>
              {r.changed.map((c: any) => (
                <tr key={c.id}>
                  <Td>{c.name}</Td>
                  <Td mono>{c.before.outcome} {money(c.before.line)}<div className="text-[12px] text-[#525252]">{c.before.reasons || ''}</div></Td>
                  <Td mono>{c.after.outcome} {money(c.after.line)}<div className="text-[12px] text-[#525252]">{c.after.reasons || ''}</div></Td>
                  <Td className="whitespace-normal text-[13px]">{c.why.map((w: any, i: number) => <div key={i}><span className="font-semibold">{w.step}</span>{!w.inBaseline ? ' (new)' : ''}: {[
                    w.raised.length && `raises ${w.raised.join(', ')}`, w.noLongerRaised.length && `no longer raises ${w.noLongerRaised.join(', ')}`,
                    w.cleared.length && `clears ${w.cleared.join(', ')}`, w.noLongerCleared.length && `no longer clears ${w.noLongerCleared.join(', ')}`,
                    ...w.words.map((x: any) => `${x.word} ${val(x.before)} → ${val(x.after)}`), w.error && `error ${w.error}`].filter(Boolean).join(' · ')}</div>)}</Td>
                  <Td><Link href={`/p/${projectId}/why?topic=${topicId}&case=${c.id}`} className="text-[#0f62fe] hover:underline text-[14px]">Trace</Link></Td>
                </tr>))}
            </Table>}
        </Panel>
      </div>}
    </div>
  );
}
