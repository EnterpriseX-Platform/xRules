'use client';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { NoView, notYours } from '@/components/layout/NoView';
import { Notice, PageHead, Panel, Table, Tag, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { TraceView } from '@/components/pipeline/TraceView';

const SEV: Record<string, any> = { ERROR: 'red', WARNING: 'orange', SKIPPED: 'gray', INFO: 'blue' };

export default function ExecutionDetailPage() {
  const { projectId, executionId } = useParams<{ projectId: string; executionId: string }>();
  const { data: e, error } = useQuery({ queryKey: ['execution', executionId], queryFn: () => api.get<any>(`/data/executions/${executionId}?project_id=${projectId}`) });
  if (notYours(error)) return <NoView says={notYours(error)!} />;
  if (!e) return <div className="page-pad" />;
  const out = e.output || {}; const findings: any[] = e.findings || out.findings || []; const lin = e.lineage || out.lineage || {};
  const s = out.summary || {};
  return (
    <div className="page-pad">
      <PageHead title={`${e.name}${e.input?.context?.action ? ` · ${e.input.context.action}` : ''}`}
        sub={<span className="inline-flex flex-wrap items-center gap-2">{fmtTime(e.createdAt)} · {e.duration} ms{e.environment ? ` · ${e.environment}` : ''}<span className="inline-flex gap-2 items-center">{e.status === 'FAILED' ? <Tag tone="red">Failed: no decision</Tag> : s.error ? <Tag tone="red">{s.error} error{s.error === 1 ? '' : 's'}</Tag> : <Tag tone="green">Passed</Tag>}{s.warning ? <Tag tone="orange">{s.warning} warning{s.warning === 1 ? '' : 's'}</Tag> : null}{s.skipped ? <Tag>{s.skipped} skipped</Tag> : null}</span></span>} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Panel title="Findings returned to the caller" className="min-w-0">
          {findings.length === 0 && (e.status === 'FAILED' && e.error ? <Notice kind="error">{e.error}</Notice> : <Empty>No findings</Empty>)}
          {findings.map((f, i) => (
            <div key={i} className="py-3 first:pt-0 last:pb-0 border-b last:border-b-0 border-[#e0e0e0] flex gap-4">
              <div className="w-[88px] shrink-0"><Tag tone={SEV[f.severity] || 'gray'}>{f.severity}</Tag></div>
              <div className="min-w-0">
                <div className="font-mono text-[12px] text-[#525252] break-words">{[f.ruleCode, f.lineId, f.fileId, f.field].filter(Boolean).join(' · ')}</div>
                <div className="text-[14px] text-[#161616]">{f.message}</div>
              </div>
            </div>
          ))}
        </Panel>
        <Panel title="Data lineage" className="min-w-0">
          <div className="space-y-2 text-[14px]">
            <div className="flex justify-between gap-2"><span className="text-[#525252]">Flow</span><span className="min-w-0 break-words text-right font-mono text-[13px]">{lin.flow || `${e.slug}@${e.flowVersion}`}</span></div>
            {Object.entries(lin.datasets || {}).map(([k, v]: any) => (
              <div key={k} className="flex justify-between gap-2"><span className="text-[#525252] truncate">{k}</span>
                <span className="flex items-center gap-2 font-mono text-[13px]">{String(v).startsWith('v') ? v : fmtTime(v)}{(lin.stale || []).includes(k) && <Tag tone="orange">stale</Tag>}</span></div>
            ))}
            {(lin.stale || []).length > 0 && <div className="text-[12px] text-[#525252] pt-1">stale = the latest Data Flow run failed, so the previous snapshot is used</div>}
          </div>
          {e.inputHidden ? <div className="border-t border-[#e0e0e0] mt-4 pt-4 text-[14px] text-[#525252]" data-testid="inputs-hidden">Inputs hidden: your team has no access to decision inputs here</div> : (
          <details className="border-t border-[#e0e0e0] mt-4 pt-4" data-testid="inputs"><summary className="flex items-center text-[14px] text-[#0f62fe] cursor-pointer">Input JSON</summary>
            <pre className="mt-3 text-[12px] font-mono overflow-x-auto">{JSON.stringify(e.input, null, 2)}</pre></details>)}
        </Panel>
      </div>
      <Panel title="Rule trace" className="mt-4">
        {Array.isArray(e.trace) ? <TraceView steps={e.trace} />
          : Array.isArray(e.trace?.summary) ? <StepSummary steps={e.trace.summary} /> : <Empty>No steps recorded</Empty>}
      </Panel>
    </div>
  );
}

// a run that was not sampled for the full trace keeps one line per step (no data values)
function StepSummary({ steps }: { steps: any[] }) {
  return (
    <Table search={false} head={['Step', 'Kind', 'Status', { label: 'Rows', right: true }, { label: 'ms', right: true }]}>
      {steps.map((x, i) => (
        <tr key={x.id || i}>
          <Td>{x.label || x.id || x.k}</Td>
          <Td mono className="text-[#525252]">{x.k}</Td>
          <Td><Tag tone={x.s === 'ok' ? 'green' : x.s === 'skipped' ? 'gray' : 'red'}>{x.s}</Tag>{x.note ? <span className="ml-2 text-[12px] text-[#525252]">{x.note}</span> : null}</Td>
          <Td className="text-right">{x.n ?? ''}</Td>
          <Td className="text-right">{x.ms ?? ''}</Td>
        </tr>))}
    </Table>
  );
}
