'use client';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { NoView, notYours } from '@/components/layout/NoView';
import { PageHead, Tag, fmtTime } from '@/components/pipeline/ui';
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
      <div className="grid gap-4 items-start lg:grid-cols-[1fr_360px]">
        <div className="bg-white">
          <div className="px-4 h-12 flex items-center text-[16px] border-b border-[#e0e0e0]">Findings returned to the caller</div>
          {findings.length === 0 && <div className="px-4 py-6 text-[14px] text-[#525252]">{e.status === 'FAILED' && e.error ? e.error : 'No findings'}</div>}
          {findings.map((f, i) => (
            <div key={i} className="px-4 py-3 border-b border-[#e0e0e0] flex gap-4">
              <div className="w-[88px] shrink-0"><Tag tone={SEV[f.severity] || 'gray'}>{f.severity}</Tag></div>
              <div className="min-w-0">
                <div className="font-mono text-[12px] text-[#525252]">{[f.ruleCode, f.lineId, f.fileId, f.field].filter(Boolean).join(' · ')}</div>
                <div className="text-[14px] text-[#161616]">{f.message}</div>
              </div>
            </div>
          ))}
        </div>
        <div className="bg-white">
          <div className="px-4 h-12 flex items-center text-[16px] border-b border-[#e0e0e0]">Data lineage</div>
          <div className="px-4 py-3 space-y-2 text-[14px]">
            <div className="flex justify-between gap-2"><span className="text-[#525252]">Flow</span><span className="font-mono text-[13px]">{lin.flow || `${e.slug}@${e.flowVersion}`}</span></div>
            {Object.entries(lin.datasets || {}).map(([k, v]: any) => (
              <div key={k} className="flex justify-between gap-2"><span className="text-[#525252] truncate">{k}</span>
                <span className="flex items-center gap-2 font-mono text-[13px]">{String(v).startsWith('v') ? v : fmtTime(v)}{(lin.stale || []).includes(k) && <Tag tone="orange">stale</Tag>}</span></div>
            ))}
            {(lin.stale || []).length > 0 && <div className="text-[12px] text-[#525252] pt-1">stale = the latest Data Flow run failed, so the previous snapshot is used</div>}
          </div>
          {e.inputHidden ? <div className="border-t border-[#e0e0e0] px-4 h-12 flex items-center text-[14px] text-[#525252]" data-testid="inputs-hidden">Inputs hidden: your team has no access to decision inputs here</div> : (
          <details className="border-t border-[#e0e0e0]" data-testid="inputs"><summary className="px-4 h-12 flex items-center text-[14px] text-[#0f62fe] cursor-pointer">Input JSON</summary>
            <pre className="px-4 pb-4 text-[12px] font-mono overflow-x-auto">{JSON.stringify(e.input, null, 2)}</pre></details>)}
        </div>
      </div>
      <div className="bg-white mt-4">
        <div className="px-4 h-12 flex items-center text-[16px] border-b border-[#e0e0e0]">Rule trace</div>
        {Array.isArray(e.trace) ? <div className="p-4"><TraceView steps={e.trace} /></div>
          : Array.isArray(e.trace?.summary) ? <StepSummary steps={e.trace.summary} /> : <div className="px-4 py-6 text-[14px] text-[#525252]">No steps recorded</div>}
      </div>
    </div>
  );
}

// a run that was not sampled for the full trace keeps one line per step (no data values)
function StepSummary({ steps }: { steps: any[] }) {
  return (
    <table className="w-full text-[14px]">
      <thead><tr className="text-left text-[12px] text-[#525252] border-b border-[#e0e0e0]">
        <th className="px-4 h-10 font-normal">Step</th><th className="px-4 font-normal">Kind</th><th className="px-4 font-normal">Status</th><th className="px-4 font-normal text-right">Rows</th><th className="px-4 font-normal text-right">ms</th></tr></thead>
      <tbody>{steps.map((x, i) => (
        <tr key={x.id || i} className="border-b border-[#e0e0e0]">
          <td className="px-4 h-10">{x.label || x.id || x.k}</td>
          <td className="px-4 font-mono text-[12px] text-[#525252]">{x.k}</td>
          <td className="px-4"><Tag tone={x.s === 'ok' ? 'green' : x.s === 'skipped' ? 'gray' : 'red'}>{x.s}</Tag>{x.note ? <span className="ml-2 text-[12px] text-[#525252]">{x.note}</span> : null}</td>
          <td className="px-4 text-right font-mono text-[13px]">{x.n ?? ''}</td>
          <td className="px-4 text-right font-mono text-[13px]">{x.ms ?? ''}</td>
        </tr>))}</tbody>
    </table>
  );
}
