'use client';
// One decision or simulation row in full, for the panel beside the list: the answer, why, then input and output.
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { pageBase } from '@/lib/project-switch';
import { Notice } from '@/components/pipeline/ui';

const Json = ({ title, v }: { title: string; v: any }) => (
  <div><h3 className="text-[14px] font-semibold mb-2">{title}</h3><pre tabIndex={0} className="bg-[#f4f4f4] p-3 text-[12px] font-mono overflow-x-auto max-h-[320px]">{JSON.stringify(v, null, 2) ?? '—'}</pre></div>
);

export function TraceDetail({ projectId, ev }: { projectId: string; ev: { kind: string; id: string } }) {
  const { data: d, error } = useQuery({ queryKey: ['ex-ev', ev.kind, ev.id], queryFn: () => api.get<any>(`/platform/explore/event/${ev.kind}/${ev.id}`) });
  if (error) return <Notice kind="error">{(error as Error).message}</Notice>;
  if (!d) return null;
  const out = d.output || {};
  const steps: any[] = d.why || (Array.isArray(d.trace) ? d.trace : []);
  const fact = (k: string, v: React.ReactNode) => <><dt className="text-[#525252]">{k}</dt><dd className="min-w-0 break-words">{v}</dd></>;
  return (
    <div className="space-y-5 text-[14px]">
      <dl className="grid grid-cols-[96px_minmax(0,1fr)] gap-y-1.5">
        {fact(ev.kind === 'simulation' ? 'Run' : 'Decided by', d.name || d.run?.name || '—')}
        {fact('Outcome', out.outcome ?? out.body?.outcome ?? (out.passed === false ? 'fail' : out.passed === true ? 'pass' : '—'))}
        {fact('Reason', <><span className="font-mono text-[13px]">{out.reason || (out.reasons || []).join(', ') || '—'}</span>{out.reasonText ? ` · ${out.reasonText}` : ''}</>)}
        {fact('Took', d.ms === null || d.ms === undefined ? '—' : `${Math.round(Number(d.ms)).toLocaleString('en-US')} ms`)}
        {d.idx !== undefined && fact('Row', d.idx + 1)}
        {d.error && fact('Error', <span className="text-[#da1e28]">{d.error}</span>)}
        {fact('ID', <span className="font-mono text-[12px] break-all">{ev.id}</span>)}
      </dl>
      {d.executionPage && <Link className="text-[#0f62fe]" href={`${pageBase(projectId)}/executions/${d.id}`}>Open the full trace</Link>}
      {steps.length > 0 && <div>
        <h3 className="text-[14px] font-semibold mb-2">Why</h3>
        <ol className="border border-[#e0e0e0]">{steps.map((s: any, i: number) => (
          <li key={i} className="px-3 py-2 border-b border-[#e0e0e0] last:border-b-0 grid grid-cols-[24px_minmax(0,1fr)] gap-2">
            <span className="text-[#6f6f6f] tabular-nums">{i + 1}</span>
            <div className="min-w-0 break-words">
              <div className={s.error || s.status === 'error' ? 'text-[#da1e28]' : ''}>{s.name || s.label || s.nodeId || s.kind}{s.ms !== undefined ? <span className="text-[#6f6f6f]"> · {s.ms} ms</span> : null}</div>
              {s.lines?.length ? <div className="text-[13px] text-[#525252]">Lines {s.lines.join(', ')} matched</div> : null}
              {s.added?.length ? <div className="text-[13px]">Added <span className="font-mono">{s.added.join(', ')}</span></div> : null}
              {s.cleared?.length ? <div className="text-[13px]">Cleared <span className="font-mono">{s.cleared.join(', ')}</span></div> : null}
              {s.decision ? <div className="text-[13px]">Set the decision to {s.decision}</div> : null}
              {s.error ? <div className="text-[13px] text-[#da1e28]">{s.error}</div> : null}
            </div>
          </li>))}</ol>
      </div>}
      <Json title="Input" v={d.input} />
      <Json title="Output" v={d.output} />
    </div>
  );
}
