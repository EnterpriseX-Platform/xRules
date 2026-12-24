'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tag, Btn, Input, Notice, Panel, fmtTime } from '@/components/pipeline/ui';
import { Empty, Status } from '@/components/ui/frame';
import { freshOf } from '../fresh';
import { useCan } from '@/lib/perms';
import { moreHidden } from '@/lib/pick';
import { NoView, notYours } from '@/components/layout/NoView';
import { TakeSample } from '@/components/segments/Segments';
import { PreparePanel } from '@/components/pipeline/Prepare';

const TABS = ['Snapshots', 'Preview', 'Prepare', 'Lookup', 'Used by'] as const;
const STATUS: Record<string, any> = { ACTIVE: ['green', 'In use'], KEPT: ['gray', 'Kept'], REJECTED: ['red', 'Rejected'], VALIDATED: ['blue', 'Checked'], RUNNING: ['blue', 'Running'] };

/** What the quality checks of a snapshot found, in one line. */
const checksOf = (s: any): string => s.qualityReport?.error ? String(s.qualityReport.error) : s.qualityReport?.byCheck ? Object.entries(s.qualityReport.byCheck).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'all passed' : '—';

export default function DataSetDetailPage() {
  const { projectId, datasetId } = useParams<{ projectId: string; datasetId: string }>();
  const mayEdit = useCan({ projectId })('data');
  const qc = useQueryClient();
  const [tab, setTab] = useState<(typeof TABS)[number]>('Snapshots'); const [sample, setSample] = useState(false);
  const { data, error: loadError } = useQuery({ queryKey: ['dataset-snaps', datasetId], queryFn: () => api.get<any>(`/data/datasets/${datasetId}/snapshots`) });
  const ds = data?.dataset; const snaps: any[] = data?.snapshots || [];
  const activate = useMutation({ mutationFn: (sid: string) => api.post(`/data/datasets/${datasetId}/snapshots/${sid}/activate`), onSuccess: () => qc.invalidateQueries({ queryKey: ['dataset-snaps', datasetId] }) });
  const active = snaps.find(s => s.status === 'ACTIVE');
  const src: any = ds?.schema?.source;
  const fresh = freshOf({ active: active && { at: active.createdAt }, latest: snaps[0] && { status: snaps[0].status, at: snaps[0].createdAt } });
  const mayRefresh = mayEdit && src?.kind === 'sql'; const ownButton = tab === 'Prepare' || tab === 'Lookup';   // these tabs have a main button of their own
  const refresh = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/data/datasets/${datasetId}/refresh`), onSuccess: () => qc.invalidateQueries({ queryKey: ['dataset-snaps', datasetId] }) });
  const closed = notYours(loadError); if (closed) return <NoView says={closed} />;
  if (!ds) return <div className="page-pad"><PageHead title="Data set" />{loadError && <Notice kind="error">Couldn't load the data set: {(loadError as Error).message}</Notice>}</div>;
  return (
    <div className="page-pad">
      <PageHead title={ds.name || ds.slug} status={fresh.failed && <Status tone="fail">{fresh.word}</Status>}
        sub={<>{fresh.failed ? fresh.note : fresh.word} · {ds.rowCount.toLocaleString()} rows · {ds.keyFields.length ? <>key <span className="font-mono">{ds.keyFields.join(' + ')}</span></> : 'no key'}{src?.kind === 'sql' && <> · from a query on <span className="font-mono">{src.connection}</span></>}</>}
        tabs={[...TABS]} tab={tab} onTab={t => setTab(t as (typeof TABS)[number])}
        primary={mayRefresh && !ownButton ? <Btn onClick={() => refresh.mutate()} disabled={refresh.isPending}>{refresh.isPending ? 'Running the query…' : 'Run query again'}</Btn> : undefined}
        more={[{ label: 'Run query again', hidden: !mayRefresh || !ownButton, disabled: refresh.isPending, onClick: () => refresh.mutate() }, { label: 'Take a sample', hidden: !mayEdit || !active, onClick: () => setSample(true) }]} />
      {sample && <TakeSample projectId={projectId} from={{ dataset: ds.slug }} onClose={() => setSample(false)} />}
      {refresh.error && <div className="mb-4"><Notice kind="error">{(refresh.error as any).message}</Notice></div>}
      {refresh.data && <div className="mb-4"><Notice kind="success">The new snapshot is in use · {refresh.data.rows.toLocaleString()} rows{refresh.data.truncated ? ' (row limit reached)' : ''} · the previous snapshot is kept</Notice></div>}
      {tab === 'Snapshots' && (<>
        <Table head={['Filled', 'Status', { label: 'Rows', right: true }, { label: 'Rejected', right: true }, { label: 'Quality checks', width: '35%' }, '']} empty={snaps.length ? null : <Empty>Never filled</Empty>}>
          {snaps.map(s => (
            <tr key={s.id}>
              <Td>{fmtTime(s.createdAt)}</Td>
              <Td><Tag tone={(STATUS[s.status] || ['gray'])[0]}>{(STATUS[s.status] || [s.status])[1]}</Tag></Td>
              <Td className="text-right">{s.rowCount.toLocaleString()}</Td>
              <Td className="text-right">{s.rejectedCount}</Td>
              <Td className="py-1.5 !whitespace-normal text-[13px] text-[#525252]"><div title={checksOf(s)} className={`line-clamp-2 break-words ${s.qualityReport?.error ? 'text-[#a2191f]' : ''}`}>{checksOf(s)}</div></Td>
              <Td>{mayEdit && ['KEPT', 'VALIDATED'].includes(s.status) && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => activate.mutate(s.id)}>Use this snapshot</button>}</Td>
            </tr>
          ))}
        </Table>
        <div className="mt-3 text-[12px] text-[#525252]">The last {ds.retention} are kept</div>
        {src?.kind === 'sql' && <details className="mt-2"><summary className="h-10 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">The query</summary><pre className="list-box px-4 py-3 text-[12px] font-mono whitespace-pre-wrap break-words">{src.sql}</pre></details>}
      </>)}
      {tab === 'Preview' && <PreviewTab datasetId={datasetId} snapshotId={active?.id} />}
      {tab === 'Prepare' && <PrepareTab datasetId={datasetId} snapshotId={active?.id} mayEdit={mayEdit} />}
      {tab === 'Lookup' && <LookupTab datasetId={datasetId} keyFields={ds.keyFields} />}
      {tab === 'Used by' && <UsedBy datasetId={datasetId} projectId={projectId} />}
    </div>
  );
}

function PreviewTab({ datasetId, snapshotId }: { datasetId: string; snapshotId?: string }) {
  const { data } = useQuery({ queryKey: ['ds-rows', snapshotId], queryFn: () => api.get<any[]>(`/data/datasets/${datasetId}/snapshots/${snapshotId}/rows?limit=100`), enabled: !!snapshotId });
  const rows = (data || []).map(r => r.data);
  const cols = Array.from(new Set(rows.flatMap((r: any) => Object.keys(r))));
  if (!snapshotId) return <Empty boxed>Nothing in use yet</Empty>;
  return <Table head={cols}>{rows.map((r: any, i: number) => <tr key={i}>{cols.map(c => <Td key={c} mono>{String(r[c] ?? '')}</Td>)}</tr>)}</Table>;
}

function PrepareTab({ datasetId, snapshotId, mayEdit }: { datasetId: string; snapshotId?: string; mayEdit: boolean }) {
  const { data } = useQuery({ queryKey: ['ds-rows', snapshotId, 'cols'], queryFn: () => api.get<any[]>(`/data/datasets/${datasetId}/snapshots/${snapshotId}/rows?limit=20`), enabled: !!snapshotId });
  const [done, setDone] = useState<any>(null);   // survives the panel re-mount on the new snapshot
  if (!snapshotId) return <Empty boxed>Nothing in use yet</Empty>;
  const cols = Array.from(new Set((data || []).flatMap((r: any) => Object.keys(r.data || {}))));
  return <div className="space-y-4">
    {done && <Notice kind="success">The new snapshot is in use · {done.rows.toLocaleString()} rows · the previous snapshot is kept</Notice>}
    {cols.length ? <PreparePanel key={snapshotId} datasetId={datasetId} columns={cols} onApplied={setDone} mayApply={mayEdit} /> : null}
  </div>;
}

function LookupTab({ datasetId, keyFields }: { datasetId: string; keyFields: string[] }) {
  const [vals, setVals] = useState<string[]>(keyFields.map(() => ''));
  const look = useMutation({ meta: { silent: true }, mutationFn: () => api.get<any>(`/data/datasets/${datasetId}/lookup?key=${encodeURIComponent(vals.join('|'))}`) });
  return (
    <Panel>
      <div className="flex flex-wrap gap-2 items-end max-w-[672px]">
        {keyFields.map((k, i) => (
          <Input key={k} id={`lk-${k}`} label={k} mono className="flex-1 min-w-[160px]" value={vals[i]} onChange={(t: string) => setVals(v => v.map((x, j) => j === i ? t : x))} />
        ))}
        <Btn onClick={() => look.mutate()} disabled={look.isPending}>Look up</Btn>
      </div>
      {look.data && (
        <div className="mt-4">
          {look.data.found ? <Tag tone="green">Found</Tag> : <Tag tone="red">Not found</Tag>}
          {look.data.stale && <span className="ml-2"><Tag tone="orange">Older rows, the last fill was rejected</Tag></span>}
          <span className="ml-2 text-[12px] text-[#525252]">Snapshot {fmtTime(look.data.snapshotAt)}</span>
          {look.data.found && <pre className="mt-3 bg-[#f4f4f4] p-3 text-[13px] font-mono overflow-x-auto">{JSON.stringify(look.data.data, null, 2)}</pre>}
        </div>
      )}
      {look.error && <div className="mt-3"><Notice kind="error">{String((look.error as any).message)}</Notice></div>}
    </Panel>
  );
}

function UsedBy({ datasetId, projectId }: { datasetId: string; projectId: string }) {
  const { data: used } = useQuery({ queryKey: ['ds-used', datasetId], queryFn: () => api.whole<{ data: any[]; hidden?: number }>(`/data/datasets/${datasetId}/used-by`) });
  const data = used?.data; const hidden = used?.hidden || 0;
  const href = (u: any) => u.type === 'rule' ? `/p/${projectId}/rules/${u.id}` : u.type === 'data_flow' ? `/p/${projectId}/data-flows/${u.id}` : `/p/${projectId}/flows/${u.id}`;
  return (
    <Table head={['Name', 'Type']} empty={data && !data.length && !hidden ? <Empty>No rule or flow uses this data set yet</Empty> : null}>
      {(data || []).map(u => <tr key={u.id}><Td className="!whitespace-normal"><Link className="text-[#0f62fe] hover:underline" title={u.slug} href={href(u)}>{u.name}</Link></Td><Td>{u.type === 'rule' ? 'Rule' : u.type === 'data_flow' ? 'Data flow' : 'Decision flow'}</Td></tr>)}
      {hidden > 0 && <tr><td colSpan={2} className="px-4 h-10 text-[#525252]">{moreHidden(hidden, data?.length)}</td></tr>}
    </Table>
  );
}
