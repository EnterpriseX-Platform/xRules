'use client';
import { useParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { NoView, notYours } from '@/components/layout/NoView';
import { Notice, PageHead, Panel, Table, Tag, Td, fmtTime } from '@/components/pipeline/ui';
import { Empty, Status } from '@/components/ui/frame';
import { TraceView } from '@/components/pipeline/TraceView';
import { answerOf, callName, callOutcome } from '../call';

const SEV: Record<string, any> = { ERROR: 'red', WARNING: 'orange', SKIPPED: 'gray', INFO: 'blue' };

export default function ExecutionDetailPage() {
  const { projectId, executionId } = useParams<{ projectId: string; executionId: string }>();
  const { data: e, error } = useQuery({ queryKey: ['execution', executionId], queryFn: () => api.get<any>(`/data/executions/${executionId}?project_id=${projectId}`) });
  if (notYours(error)) return <NoView says={notYours(error)!} />;
  if (!e) return <div className="page-pad" />;
  const out = answerOf(e.output); const findings: any[] = e.findings || out.findings || []; const lin = e.lineage || out.lineage || {};
  const failed = e.status === 'FAILED'; const s = out.summary || {}; const said = callOutcome(e); const { name, via } = callName({ ...e, ruleName: e.name });
  const reasons: string[] = (Array.isArray(out.reasons) ? out.reasons : [out.reason]).map((x: any) => (x && typeof x === 'object' ? x.text || x.code : x)).filter(Boolean).map(String);
  const version = e.flowVersion ?? e.ruleVersion; const ran = lin.flow || (e.slug ? `${e.slug}${version != null ? `@${version}` : ''}` : '');
  return (
    <div className="page-pad">
      <PageHead title={`${name}${e.input?.context?.action ? ` · ${e.input.context.action}` : ''}`}
        status={<Status tone={failed || s.error || out.passed === false ? 'fail' : s.warning ? 'attn' : 'pass'}>{said.split(' · ')[0] || 'Answered'}</Status>}
        sub={[via, fmtTime(e.createdAt), e.duration == null ? '' : `${e.duration} ms`, e.environment].filter(Boolean).join(' · ')} />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
        <Panel title="What the caller got" className="min-w-0">
          {failed && e.error && <Notice kind="error">{e.error}</Notice>}
          {(said || reasons.length > 0) && !failed && <div className={`text-[14px] text-[#161616] ${findings.length ? 'mb-3' : ''}`}>{said}{reasons.length > 0 && <div className="text-[#525252]">{reasons.join(', ')}</div>}</div>}
          {!said && !reasons.length && !findings.length && !failed && <Empty>No outcome or findings in the answer</Empty>}
          {findings.map((f, i) => (
            <div key={i} className="py-3 first:pt-0 last:pb-0 border-b last:border-b-0 border-[#e0e0e0] flex gap-4">
              <div className="w-[88px] shrink-0"><Tag tone={SEV[f.severity] || 'gray'}>{f.severity}</Tag></div>
              <div className="min-w-0">
                <div className="font-mono text-[12px] text-[#525252] break-words">{[f.ruleCode, f.lineId, f.fileId, f.field].filter(Boolean).join(' · ')}</div>
                <div className="text-[14px] text-[#161616]">{f.message}</div>
              </div>
            </div>
          ))}
          {e.output != null && !e.inputHidden && <details className="border-t border-[#e0e0e0] mt-4 pt-4"><summary className="flex items-center text-[14px] text-[#0f62fe] cursor-pointer">Output JSON</summary>
            <pre className="mt-3 text-[12px] font-mono overflow-x-auto">{JSON.stringify(e.output, null, 2)}</pre></details>}
        </Panel>
        <Panel title="What it used" className="min-w-0">
          <div className="space-y-2 text-[14px]">
            {ran && <div className="flex justify-between gap-2"><span className="text-[#525252]">{e.ruleId && !lin.flow ? 'Rule' : 'Flow'}</span><span className="min-w-0 break-words text-right font-mono text-[13px]">{ran}</span></div>}
            {Object.entries(lin.datasets || {}).map(([k, v]: any) => (
              <div key={k} className="flex justify-between gap-2"><span className="text-[#525252] truncate">{k}</span>
                <span className="flex items-center gap-2 font-mono text-[13px]">{String(v).startsWith('v') ? v : fmtTime(v)}{(lin.stale || []).includes(k) && <Tag tone="orange">Stale</Tag>}</span></div>
            ))}
            {(lin.stale || []).length > 0 && <div className="text-[12px] text-[#525252] pt-1">Stale: the latest data flow run failed, so the data before it was used</div>}
            {[['Program', e.programVersion], ['Call id', e.id], ['Request id', e.requestId]].filter(x => x[1]).map(([k, v]) => <div key={k} className="flex justify-between gap-2 text-[13px]"><span className="shrink-0 text-[#525252]">{k}</span><span className="min-w-0 break-all text-right font-mono text-[12px] text-[#525252]">{v}</span></div>)}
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
          <Td><Tag tone={x.s === 'ok' ? 'green' : x.s === 'skipped' ? 'gray' : 'red'}>{x.s === 'ok' ? 'OK' : x.s === 'skipped' ? 'Skipped' : 'Error'}</Tag>{x.note ? <span className="ml-2 text-[12px] text-[#525252]">{x.note}</span> : null}</Td>
          <Td className="text-right">{x.n ?? ''}</Td>
          <Td className="text-right">{x.ms ?? ''}</Td>
        </tr>))}
    </Table>
  );
}
