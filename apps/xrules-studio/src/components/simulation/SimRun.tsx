'use client';
// One simulation run: progress as text while it runs, then A against B (approval rate, average limit, loss proxy),
// segments, the swap set with a masked sample, and reasons.
import { NotPerformed } from '@/components/simulation/NotPerformed';
import { useState } from 'react';
import Link from 'next/link';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Table, Td, Btn, Panel, Notice, Tabs, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Empty, Status } from '@/components/ui/frame';
import { useCan } from '@/lib/perms';
import { useAuth } from '@/lib/store';

export const pc = (x?: number | null) => (x == null ? '—' : `${(x * 100).toFixed(1)}%`);
export const n0 = (x?: number | null) => (x == null ? '—' : Math.round(x).toLocaleString('en-US'));
const pts = (a?: number | null, b?: number | null) => (a == null || b == null ? '' : a === b ? '0' : `${b > a ? '+' : '−'}${(Math.abs(b - a) * 100).toFixed(1)} pts`);
const diff = (a?: number | null, b?: number | null) => (a == null || b == null ? '' : a === b ? '0' : `${b > a ? '+' : '−'}${n0(Math.abs(b - a))}`);
export const dur = (s?: number | null) => (s == null ? '—' : s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min`);
export const STATUS: Record<string, string> = { QUEUED: 'Waiting to start', RUNNING: 'Running', PAUSED: 'Paused', CANCELLED: 'Cancelled', COMPLETED: 'Finished', FAILED: 'Failed' };

/** rows done / total, rate and time left, as one line of text */
export function progressText(r: any) {
  const done = `${n0(r.processed)} of ${n0(r.total)} rows (${r.total ? Math.floor((r.processed / r.total) * 100) : 0}%)`;
  if (r.status === 'RUNNING' && r.processed >= r.total) return `${done} · ${n0(r.rowsPerSecond)} rows/s · adding up the results`;
  if (r.status === 'RUNNING') return `${done} · ${n0(r.rowsPerSecond)} rows/s · about ${dur(Math.max(0, r.etaSeconds ?? 0))} left`;
  if (r.status === 'COMPLETED') return `${n0(r.total)} rows in ${dur(r.seconds)} · ${n0(r.summary?.speed?.rowsPerSecond ?? r.rowsPerSecond)} rows/s`;
  return done;
}

export function SimRun({ id, projectId }: { id: string; projectId: string }) {
  const me = useAuth(s => s.user?.email); const can = useCan({ projectId }); const qc = useQueryClient();
  const { data: r, error } = useQuery({ queryKey: ['sim-run', id], queryFn: () => api.get<any>(`/platform/sim-runs/${id}`),
    refetchInterval: q => (['QUEUED', 'RUNNING'].includes((q.state.data as any)?.status) ? 2000 : false) });
  const act = useMutation({ mutationFn: (a: string) => api.post<any>(`/platform/sim-runs/${id}/${a}`, {}), onSuccess: () => qc.invalidateQueries({ queryKey: ['sim-run', id] }) });
  const [seg, setSeg] = useState('');
  const [dir, setDir] = useState<'ad' | 'da'>('ad');
  const done = r?.status === 'COMPLETED';
  const { data: sample = [], error: closed } = useQuery({ queryKey: ['sim-swaps', id, dir], queryFn: () => api.get<any[]>(`/platform/sim-runs/${id}/swaps?dir=${dir}`), enabled: done });
  if (error) return <Notice kind="error">{String((error as any).message || error)}</Notice>;
  if (!r) return null;
  const s = r.summary; const A = s?.A; const B = s?.B;
  const segs = s?.segments || []; const curSeg = segs.find((x: any) => x.field === seg) || segs[0];
  const live = ['QUEUED', 'RUNNING'].includes(r.status);
  const mayControl = (!!me && r.createdBy === me) || can('products', 'edit', { topicId: r.topicId });   // your own run, or one of a product you may edit

  return (
    <div className="space-y-4">
      <Panel title={r.name} actions={mayControl && <div className="flex gap-2">
        {live && <Btn kind="ghost" onClick={() => act.mutate('pause')} disabled={act.isPending}>Pause</Btn>}
        {live && <Btn kind="ghost" onClick={() => act.mutate('cancel')} disabled={act.isPending}>Cancel</Btn>}
        {['PAUSED', 'CANCELLED', 'FAILED'].includes(r.status) && <Btn kind="tertiary" onClick={() => act.mutate('resume')} disabled={act.isPending}>Resume</Btn>}
      </div>}>
        <div className="text-[14px] text-[#161616]">{STATUS[r.status] || r.status} · {progressText(r)}</div>
        <div className="text-[13px] text-[#525252] mt-1">{r.path === 'engine' ? 'Decided by the engine' : `Decided by the API${r.pathWhy ? ` (${r.pathWhy})` : ''}`} · A: {r.a?.label} · B: {r.b?.label} · {r.source?.kind === 'file' ? 'File' : r.source?.kind === 'sql' ? 'Query' : 'Dataset'} {r.source?.name || r.dataset?.name || r.dataset?.slug} · {r.chunks} chunks of {n0(r.chunkSize)} rows · started {fmtTime(r.startedAt || r.createdAt)} by {r.createdBy}</div>
        {act.error && <div className="mt-2"><Notice kind="error">{String((act.error as any).message)}</Notice></div>}
      </Panel>

      {s && <>
        <NotPerformed of={s.notPerformed} className="" />
        <Panel title="A against B">
          <Table head={['', `A · ${A.label}`, `B · ${B.label}`, 'Change']}>
            <tr><Td>Approved</Td><Td mono>{n0(A.approved)}</Td><Td mono>{n0(B.approved)}</Td><Td mono>{diff(A.approved, B.approved)}</Td></tr>
            <tr><Td>Approval rate</Td><Td mono>{pc(A.approvalRate)}</Td><Td mono>{pc(B.approvalRate)}</Td><Td mono>{pts(A.approvalRate, B.approvalRate)}</Td></tr>
            <tr><Td>Average limit (approved){r.lineField ? ` · ${r.lineField}` : ''}</Td><Td mono>{n0(A.avgLine)}</Td><Td mono>{n0(B.avgLine)}</Td><Td mono>{diff(A.avgLine, B.avgLine)}</Td></tr>
            <tr><Td>Total limit (approved)</Td><Td mono>{n0(A.totalLine)}</Td><Td mono>{n0(B.totalLine)}</Td><Td mono>{diff(A.totalLine, B.totalLine)}</Td></tr>
            <tr><Td>Expected loss proxy (limit × {r.riskField || 'risk'})</Td><Td mono>{n0(A.expectedLoss)}</Td><Td mono>{n0(B.expectedLoss)}</Td><Td mono>{diff(A.expectedLoss, B.expectedLoss)}</Td></tr>
            <tr><Td>Loss proxy per limit</Td><Td mono>{pc(A.lossRate)}</Td><Td mono>{pc(B.lossRate)}</Td><Td mono>{pts(A.lossRate, B.lossRate)}</Td></tr>
            {Array.from(new Set([...Object.keys(A.outcomes || {}), ...Object.keys(B.outcomes || {})])).map(o =>
              <tr key={o}><Td>{o}</Td><Td mono>{n0(A.outcomes[o] || 0)}</Td><Td mono>{n0(B.outcomes[o] || 0)}</Td><Td mono>{diff(A.outcomes[o] || 0, B.outcomes[o] || 0)}</Td></tr>)}
            {(A.errors > 0 || B.errors > 0) && <tr><Td>Rows that could not be decided</Td><Td mono>{n0(A.errors)}</Td><Td mono>{n0(B.errors)}</Td><Td /></tr>}
          </Table>
        </Panel>

        <Panel title="Swap set">
          <div className="text-[14px] mb-3">{n0(s.swaps.approvedToDeclined)} approved by A are declined by B · {n0(s.swaps.declinedToApproved)} declined by A are approved by B · {n0(s.swaps.outcomeChanged)} rows change outcome</div>
          <Tabs tabs={['Approved to declined', 'Declined to approved']} value={dir === 'ad' ? 'Approved to declined' : 'Declined to approved'} onChange={t => setDir(t.startsWith('Approved') ? 'ad' : 'da')} />
          {closed ? <Notice>{String((closed as any).message || closed)}</Notice> : <SwapSample rows={sample} />}
        </Panel>

        {segs.length > 0 && <Panel title="By segment" actions={segs.length > 1 && <div className="w-[240px]"><Dropdown id="sim-seg" value={curSeg?.field} onChange={setSeg} options={segs.map((x: any) => ({ value: x.field, label: x.field }))} /></div>}>
          <Table head={[curSeg.field, 'Rows', 'A approval', 'B approval', 'Change', 'A average limit', 'B average limit', ...(r.riskField ? ['A loss proxy', 'B loss proxy'] : [])]}>
            {curSeg.rows.map((x: any) => <tr key={x.value}><Td>{x.value}</Td><Td mono>{n0(x.n)}</Td><Td mono>{pc(x.aRate)}</Td><Td mono>{pc(x.bRate)}</Td><Td mono>{pts(x.aRate, x.bRate)}</Td><Td mono>{n0(x.aAvgLine)}</Td><Td mono>{n0(x.bAvgLine)}</Td>
              {r.riskField && <><Td mono>{n0(x.aLoss)}</Td><Td mono>{n0(x.bLoss)}</Td></>}</tr>)}
          </Table>
        </Panel>}

        <Panel title="Reasons">
          <Table head={['Reason', 'A raised', 'B raised', 'Change', 'A top reason', 'B top reason']}>
            {s.reasons.slice(0, 50).map((x: any) => <tr key={x.code}><Td mono>{x.code}</Td><Td mono>{n0(x.a)}</Td><Td mono>{n0(x.b)}</Td><Td mono>{diff(x.a, x.b)}</Td><Td mono>{n0(x.aTop)}</Td><Td mono>{n0(x.bTop)}</Td></tr>)}
          </Table>
        </Panel>

        {r.path === 'engine' && <RowCheck r={r} />}

        <Panel title="Speed">
          <div className="text-[14px]">{n0(s.rows)} rows · {n0(s.speed.decisionsPerSecond)} decisions/s ({n0(s.speed.rowsPerSecond)} rows/s, each row decided twice) · wall time {dur(s.speed.seconds)} · {s.speed.cpuMsPerRow} ms of thread time per row</div>
          <Table head={['Replica', 'Chunks', 'Rows', 'Threads', 'Busy']}>
            {s.speed.replicas.map((x: any) => <tr key={x.host}><Td mono>{x.host}</Td><Td mono>{x.chunks}</Td><Td mono>{n0(x.rows)}</Td><Td mono>{x.threads}</Td><Td mono>{dur(x.seconds)}</Td></tr>)}
          </Table>
        </Panel>
      </>}
      <div className="text-[13px]"><Link href={`/p/${projectId}/simulations`} className="text-[#0f62fe] hover:underline">All simulations</Link></div>
    </div>
  );
}

function SwapSample({ rows }: { rows: any[] }) {
  if (!rows.length) return <div className="text-[14px] text-[#525252] py-3">No rows</div>;
  const keys = Array.from(new Set(rows.flatMap(r => Object.keys(r.input || {}).filter(k => typeof r.input[k] !== 'object')))).slice(0, 8);
  return (
    <Table head={['Row', 'A', 'B', ...keys]}>
      {rows.slice(0, 50).map(r => <tr key={r.row}>
        <Td mono>{r.row}</Td>
        <Td>{r.a.outcome}{r.a.reason ? ` · ${r.a.reason}` : ''}{r.a.line != null ? ` · ${n0(r.a.line)}` : ''}</Td>
        <Td>{r.b.outcome}{r.b.reason ? ` · ${r.b.reason}` : ''}{r.b.line != null ? ` · ${n0(r.b.line)}` : ''}</Td>
        {keys.map(k => <Td key={k} mono>{r.input[k] == null ? '—' : String(r.input[k])}</Td>)}
      </tr>)}
    </Table>
  );
}

const TONE: Record<string, 'pass' | 'fail' | 'action' | 'attn' | 'draft'> = { COMPLETED: 'pass', FAILED: 'fail', QUEUED: 'action', RUNNING: 'action', PAUSED: 'attn', CANCELLED: 'draft' };
/** Runs with their result: what was approved by each version, and how many answers move between the first two. */
export function RunsTable({ runs, projectId, href, showTopic, loading }: { runs: any[]; projectId: string; href: (r: any) => string; showTopic?: boolean; loading?: boolean }) {
  return (
    <Table head={['Run', 'Status', 'Approval rate', 'Answers that change', 'When']} empty={runs.length || loading ? null : <Empty>No simulations yet</Empty>}>
      {runs.map(r => { const h = r.headline; const rates: any[] = h ? h.rates || [h.aRate, h.bRate] : []; return <tr key={r.id}>
        <Td className="!whitespace-normal py-2"><Link href={href(r)} className="text-[#0f62fe] hover:underline">{r.name}</Link>
          <div className="text-[13px] text-[#525252]">{showTopic && r.topic && <><Link href={`/p/${projectId}/topics/${r.topicId}/simulation`} className="text-[#525252] hover:underline">{r.topic}</Link> · </>}{progressText(r)}</div></Td>
        <Td><Status tone={TONE[r.status] || 'draft'}>{STATUS[r.status] || r.status}</Status></Td>
        <Td>{rates.some(x => x != null) ? rates.map(pc).join(' → ') : '—'}</Td>
        <Td>{h?.ad == null && h?.da == null ? '—' : <><div>{n0(h.ad)} to declined</div><div>{n0(h.da)} to approved</div></>}</Td>
        <Td>{fmtTime(r.createdAt)}</Td>
      </tr>; })}
    </Table>
  );
}

/** the first rows of the run decided again by the API's own evaluator, compared word by word with the engine */
function RowCheck({ r }: { r: any }) {
  const src = r.source?.kind === 'file' ? { kind: 'file', fileId: r.source.fileId } : r.source?.kind === 'sql' ? { kind: 'sql', connection: r.source.connection, sql: r.source.sql } : { kind: 'dataset', dataset: r.source?.dataset || r.dataset?.slug };
  const run = useMutation({ mutationFn: async () => Promise.all([r.a, r.b].map(v => api.post<any>('/platform/sim-runs/check', { topicId: r.topicId, ref: v.ref, source: src, rows: 200 }))) });
  return (
    <Panel title="Row by row check" actions={<Btn kind="ghost" onClick={() => run.mutate()} disabled={run.isPending}>{run.data ? 'Check again' : 'Check 200 rows'}</Btn>}>
      {run.isPending && <div className="text-[14px] text-[#525252]">Deciding 200 rows with the API and with the engine</div>}
      {run.error && <Notice kind="error">{String((run.error as any).message)}</Notice>}
      {run.data && run.data.map((x: any, i: number) => <div key={i} className="text-[14px] py-1">
        {x.version}: {x.path === 'api' ? `not on the engine (${x.why})` : `${x.sameAnswer} of ${x.rows} rows give the same answer in every field · ${x.sameOutcomeAndReasons} the same outcome and reasons${x.inputsSame != null ? ` · ${x.inputsSame} of ${x.rows} made-up rows identical` : ''}`}
        {x.diffs?.length > 0 && <div className="text-[13px] text-[#525252]">{x.diffs.slice(0, 3).map((d: any) => `row ${d.row}: ${d.words.map((w: any) => w.word).join(', ')}`).join(' · ')}</div>}
      </div>)}
    </Panel>
  );
}
