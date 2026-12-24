'use client';
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, projectsApi } from '@/lib/api';
import { NoView, notYours } from '@/components/layout/NoView';
import { bulkActs } from '@/lib/bulk-acts';
import { useCan } from '@/lib/perms';
import { Notice, PageHead, Table, Td, Tag, Btn, Modal, Panel, SearchBox, Tabs, fmtTime, pct } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Empty } from '@/components/ui/frame';
import { BULK_STATUS as STATUS } from '@/components/pipeline/status';
import { RunStatsLine, RunStatsTable } from './RunStats';

const ROW: Record<string, [any, string]> = { PASSED: ['green', 'Passed'], FAILED: ['orange', 'Failed'], ERROR: ['red', 'Error'], PENDING: ['gray', 'Pending'] };

const cased = (s: unknown) => { const t = String(s ?? '').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };
const findingsOf = (x: any): string => x.error || (x.output?.findings || []).map((f: any) => `${cased(f.severity)} ${f.ruleCode}${f.lineId ? ` (${f.lineId})` : ''}`).join(' · ');

export default function BulkRunPage() {
  const { projectId, runId } = useParams<{ projectId: string; runId: string }>();
  const qc = useQueryClient();
  const [tab, setTab] = useState('Rows');
  const [chosen, setChosen] = useState<string | null>(null); const [stopping, setStopping] = useState(false); const [q, setQ] = useState('');
  const [other, setOther] = useState('');
  const { data: r, error } = useQuery({ queryKey: ['bulk-run', runId], queryFn: () => api.get<any>(`/platform/bulk/${runId}`), refetchInterval: q => (q.state.data && ['RUNNING', 'QUEUED'].includes((q.state.data as any).status) ? 1500 : false) });
  const goes = !!r && ['RUNNING', 'QUEUED', 'PAUSED'].includes(r.status);
  // what did not pass comes first once the run is over
  const cut = goes ? 200 : 1000;   // rows asked for; while it runs they are asked for again and again
  const filter = chosen ?? (!r || goes ? '' : r.failed ? 'FAILED' : r.errored ? 'ERROR' : '');
  const { data: rows = [], error: rowsError, isSuccess: rowsKnown } = useQuery({ queryKey: ['bulk-rows', runId, filter, cut, r?.processed], queryFn: () => api.get<any[]>(`/platform/bulk/${runId}/rows?limit=${cut}${filter ? `&status=${filter}` : ''}`), enabled: !!r });
  const { data: runs = [] } = useQuery({ queryKey: ['bulk', projectId], queryFn: () => api.get<any[]>(`/platform/bulk?project_id=${projectId}`) });
  const { data: cmp, error: cmpError } = useQuery({ queryKey: ['bulk-cmp', runId, other || r?.compareToId], queryFn: () => api.get<any>(`/platform/bulk/${runId}/compare/${other || r?.compareToId}`), enabled: !!(other || r?.compareToId) && tab === 'Compare' });
  const { data: project } = useQuery({ queryKey: ['project', projectId], queryFn: () => projectsApi.get(projectId), staleTime: 60_000 }); const can = useCan({ projectId });
  const act = useMutation({ mutationFn: (a: string) => api.post(`/platform/bulk/${runId}/${a}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['bulk-run', runId] }) });
  const download = async () => {
    const res = await fetch(`${process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000'}/platform/bulk/${runId}/results.csv`, { headers: { Authorization: `Bearer ${localStorage.getItem('xrules_token') || ''}` } });
    const url = URL.createObjectURL(await res.blob()); const a = document.createElement('a'); a.href = url; a.download = `bulk-${runId}.csv`; a.click(); URL.revokeObjectURL(url);
  };
  if (notYours(error)) return <NoView says={notYours(error)!} />;
  if (!r) return <div className="page-pad" />;
  const rate = r.startedAt && r.processed ? r.processed / ((Date.now() - new Date(r.finishedAt || Date.now()).getTime() + (new Date(r.finishedAt || Date.now()).getTime() - new Date(r.startedAt).getTime())) / 1000) : 0;
  const may = bulkActs(r, (project as any)?.myRole, can('integration'));
  const s = q.trim().toLowerCase(); const shown = (rows as any[]).filter(x => !s || `row ${x.idx + 1} ${ROW[x.status][1]} ${findingsOf(x)} ${x.ms}`.toLowerCase().includes(s));
  const byRule = Object.entries(r.summary?.byRule || {}) as [string, any][]; byRule.sort((a, b) => (b[1].ERROR || 0) - (a[1].ERROR || 0) || (b[1].WARNING || 0) - (a[1].WARNING || 0));
  return (
    <div className="page-pad">
      <PageHead title={r.name || `Backtest ${r.id.slice(0, 8)}`} status={<Tag tone={STATUS[r.status][0]}>{STATUS[r.status][1]}</Tag>} sub={<>{r.targetType === 'topic' ? 'Product' : r.targetType === 'rule' ? 'Rule' : 'Flow'} {r.targetType === 'topic' ? '' : r.targetVersion ? `v${r.targetVersion}` : '(draft)'}{r.summary?.writeBack && ` · ${r.summary.writeBack.written.toLocaleString()} written to ${r.summary.writeBack.table}${r.summary.writeBack.failed ? ` · ${r.summary.writeBack.failed.toLocaleString()} not written: ${r.summary.writeBack.lastError}` : ''}`} · started {fmtTime(r.startedAt || r.createdAt)}{r.finishedAt && ` · finished ${fmtTime(r.finishedAt)}`}</>}
        actions={<>
          {may.includes('pause') && <Btn kind="tertiary" onClick={() => act.mutate('pause')}>Pause</Btn>}
          {may.includes('resume') && <Btn kind="tertiary" onClick={() => act.mutate('resume')}>Resume</Btn>}
          {may.includes('retry_errors') && <Btn kind="tertiary" onClick={() => act.mutate('retry_errors')}>Retry rows with errors ({r.errored})</Btn>}
        </>}
        more={may.includes('cancel') ? [{ label: 'Cancel the run', danger: true, onClick: () => setStopping(true) }] : undefined}
        primary={!rowsError ? <Btn onClick={download}>Download results (CSV)</Btn> : undefined} />
      {stopping && <Modal title="Cancel this run" danger onClose={() => setStopping(false)} onSubmit={() => { setStopping(false); act.mutate('cancel'); }} submitLabel="Cancel the run">
        <p className="m-0">A cancelled run cannot go on. The {r.processed.toLocaleString()} rows done so far stay.</p>
      </Modal>}
      {r.status === 'FAILED' && r.summary?.error && <div className="mb-4"><Notice kind="error">{r.summary.error}</Notice></div>}
      <Panel className="mb-4">
        {goes && <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2">
          <div className="flex-1 min-w-[160px]"><div className="h-2 bg-[#e0e0e0]"><div className="h-2 bg-[#0f62fe]" style={{ width: `${pct(r.processed, r.total)}%` }} /></div></div>
          <span className="tabular-nums text-[14px]">{r.processed.toLocaleString()} of {r.total.toLocaleString()} rows ({pct(r.processed, r.total)}%)</span>
          {rate > 0 && <span className="tabular-nums text-[14px] text-[#525252]">{rate.toFixed(1)} rows/s</span>}
        </div>}
        <div className="text-[14px] tabular-nums">Passed <b>{r.passed.toLocaleString()}</b> · Failed <b>{r.failed.toLocaleString()}</b> · Errors <b>{r.errored.toLocaleString()}</b>{!goes && <span className="text-[#525252]"> · {r.processed.toLocaleString()} of {r.total.toLocaleString()} rows{rate > 0 ? `, ${rate.toFixed(1)} rows/s` : ''}</span>}</div>
        <RunStatsLine stats={r.summary?.stats} />
      </Panel>
      <Tabs tabs={['Rows', 'By rule', 'Compare']} value={tab} onChange={setTab} />
      {tab === 'Rows' && (notYours(rowsError) ? <Notice>{notYours(rowsError)}</Notice> : <>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 mb-4"><SearchBox value={q} onChange={setQ} className="flex-1 basis-[280px]" /><div className="w-[180px]"><Dropdown label="Result" value={filter} onChange={setChosen} options={[{ value: '', label: 'All rows' }, { value: 'FAILED', label: 'Failed' }, { value: 'ERROR', label: 'Errors' }, { value: 'PASSED', label: 'Passed' }]} /></div></div>
        <Table search={false} head={[{ label: 'Row', width: '110px' }, { label: 'Result', width: '120px' }, 'Findings', { label: 'Time', right: true, width: '96px' }]} empty={shown.length || !rowsKnown ? null : <Empty>{s ? 'No rows match' : 'No rows here'}</Empty>}>
          {shown.map((x: any) => (
            <tr key={x.idx}><Td>Row {x.idx + 1}</Td><Td><Tag tone={ROW[x.status][0]}>{ROW[x.status][1]}</Tag></Td>
              <Td className="!whitespace-normal py-2 break-words"><span className={x.error ? 'text-[#a2191f]' : ''}>{findingsOf(x)}</span></Td>
              <Td className="text-right">{x.ms == null ? '—' : `${x.ms} ms`}</Td></tr>
          ))}
        </Table>
        {rows.length >= cut && <div className="mt-2 text-[13px] text-[#525252]">The first {cut.toLocaleString()} rows are shown; the download has all of them</div>}
      </>)}
      {tab === 'By rule' && (
        <Table head={['Rule', ...['Errors', 'Warnings', 'Skipped'].map(label => ({ label, right: true }))]} empty={!byRule.length ? <Empty>{r.status === 'COMPLETED' ? 'No findings' : 'Shown when the run is finished'}</Empty> : null}>
          {byRule.map(([code, c]) => <tr key={code}><Td mono>{code}</Td><Td className="text-right">{c.ERROR || 0}</Td><Td className="text-right">{c.WARNING || 0}</Td><Td className="text-right">{c.SKIPPED || 0}</Td></tr>)}
        </Table>
      )}
      {tab === 'Compare' && <>
        <div className="max-w-[384px] mb-4"><Dropdown label="Run to compare with" value={other || r.compareToId || ''} onChange={setOther} options={runs.filter((x: any) => x.id !== runId).map((x: any) => ({ value: x.id, label: x.name || `Backtest ${x.id.slice(0, 8)}`, hint: fmtTime(x.createdAt) }))} placeholder="Choose a run to compare" /></div>
        {notYours(cmpError) && <Notice>{notYours(cmpError)}</Notice>}
        {cmp && <>
          <div className="text-[14px] mb-3">Changed: <b>{cmp.changed}</b> rows · {Object.entries(cmp.counts).map(([k, v]) => `${k.split('→').map(p => cased(p.trim())).join(' → ')} ${v}`).join(' · ') || 'None'}</div>
          <RunStatsTable stats={cmp.stats} />
          <Table head={['Row', 'Before', 'Now']} empty={cmp.rows.length ? null : <Empty>No row changed</Empty>}>{cmp.rows.map((x: any) => <tr key={x.idx}><Td>Row {x.idx + 1}</Td><Td>{ROW[x.before][1]}</Td><Td><Tag tone={ROW[x.now][0]}>{ROW[x.now][1]}</Tag></Td></tr>)}</Table>
        </>}
      </>}
    </div>
  );
}
