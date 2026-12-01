'use client';
// Simulation: the product over a whole dataset of past applications, decided by two versions (Live against Draft,
// the baseline or any release). Each run is kept and can go with an approval as evidence.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Panel, Notice, Input } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { usePerms } from '@/lib/perms';
import { SimRun, RunsTable, n0 } from '@/components/simulation/SimRun';

export default function SimulationPage() {
  const { projectId, topicId } = useParams<{ projectId: string; topicId: string }>();
  const run = useSearchParams().get('run');
  const router = useRouter(); const perms = usePerms(); const qc = useQueryClient();
  const { data: o } = useQuery({ queryKey: ['sim-options', topicId], queryFn: () => api.get<any>(`/platform/sim-runs/options?topic_id=${topicId}`) });
  const { data: runs = [] } = useQuery({ queryKey: ['sim-runs', projectId, topicId], queryFn: () => api.get<any[]>(`/platform/sim-runs?project_id=${projectId}&topic_id=${topicId}`), refetchInterval: 5000 });
  const [a, setA] = useState(''); const [b, setB] = useState(''); const [ds, setDs] = useState('');
  const [approve, setApprove] = useState(''); const [line, setLine] = useState('FinalCreditLine'); const [risk, setRisk] = useState('');
  const [segs, setSegs] = useState<string[]>([]); const [limit, setLimit] = useState('');
  useEffect(() => { if (!o) return; setA(x => x || (o.versions.find((v: any) => v.ref === 'live') || o.versions.find((v: any) => v.ref === 'baseline') || o.versions[0])?.ref || '');
    setB(x => x || 'draft'); setDs(x => x || o.datasets[0]?.slug || ''); setApprove(x => x || o.approve[0] || 'Approve'); }, [o]);
  const { data: f } = useQuery({ queryKey: ['sim-fields', projectId, ds], queryFn: () => api.get<any>(`/platform/sim-runs/fields?project_id=${projectId}&dataset=${encodeURIComponent(ds)}`), enabled: !!ds });
  const start = useMutation({ mutationFn: () => api.post<any>('/platform/sim-runs', { topicId, dataset: ds, a, b, approve: approve.split(',').map(s => s.trim()).filter(Boolean), lineField: line.trim() || null, riskField: risk.trim() || null,
    segments: segs.map(field => ({ field })), limit: Number(limit.replace(/,/g, '')) || undefined }),
    onSuccess: (r: any) => { qc.invalidateQueries({ queryKey: ['sim-runs'] }); router.push(`/p/${projectId}/topics/${topicId}/simulation?run=${r.id}`); } });
  const fieldOpts = (f?.fields || []).filter((x: any) => !segs.includes(x.field)).map((x: any) => ({ value: x.field, label: x.field, hint: x.numeric ? 'number, in bands' : `${x.distinct} values` }));
  const vOpts = (o?.versions || []).map((v: any) => ({ value: v.ref, label: v.label }));

  return (
    <div className="page-pad max-w-[1280px]">
      <div className="text-[13px] mb-1"><Link href={`/p/${projectId}/topics/${topicId}`} className="text-[#0f62fe] hover:underline">{o?.topic?.name || 'Product'}</Link></div>
      <h1 className="text-[28px] leading-9 text-[#161616] mb-4">Simulation</h1>
      {run ? <SimRun id={run} projectId={projectId} /> : <div className="space-y-4">
        {perms.write && <Panel title="New simulation">
          <div className="grid gap-4 md:grid-cols-3">
            <div><label className="block text-[12px] text-[#525252] mb-1.5">Version A</label><Dropdown id="sim-a" value={a} onChange={setA} options={vOpts} /></div>
            <div><label className="block text-[12px] text-[#525252] mb-1.5">Version B</label><Dropdown id="sim-b" value={b} onChange={setB} options={vOpts} /></div>
            <div><label className="block text-[12px] text-[#525252] mb-1.5">Dataset</label><Dropdown id="sim-ds" value={ds} onChange={setDs} placeholder="No dataset yet" options={(o?.datasets || []).map((d: any) => ({ value: d.slug, label: d.name, hint: `${n0(d.rows)} rows` }))} /></div>
            <Input id="sim-ok" label="Outcomes that count as approved" value={approve} onChange={setApprove} />
            <Input id="sim-line" label="Limit word" value={line} onChange={setLine} mono />
            <Input id="sim-risk" label="Risk word for the loss proxy (0 to 1)" value={risk} onChange={setRisk} mono placeholder="none" />
            <div className="md:col-span-2"><label className="block text-[12px] text-[#525252] mb-1.5">Break down by</label>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[14px]">
                {segs.map(s => <span key={s} className="font-mono text-[13px]">{s} <button type="button" className="text-[#0f62fe] hover:underline ml-1 font-sans" onClick={() => setSegs(segs.filter(x => x !== s))}>Remove</button></span>)}
                {segs.length < 8 && <div className="w-[260px]"><Dropdown id="sim-seg-add" value="" placeholder="Add a field" onChange={v => setSegs([...segs, v])} options={fieldOpts} /></div>}
              </div></div>
            <Input id="sim-limit" label="Rows (all when empty)" value={limit} onChange={setLimit} mono />
          </div>
          <div className="flex items-center gap-3 mt-4">
            <Btn onClick={() => start.mutate()} disabled={!a || !b || !ds || a === b || start.isPending}>Run simulation</Btn>
            {a && a === b && <span className="text-[14px] text-[#525252]">Pick two different versions</span>}
          </div>
          {start.error && <div className="mt-3"><Notice kind="error">{String((start.error as any).message)}</Notice></div>}
        </Panel>}
        {perms.write && <ScaleData projectId={projectId} topicId={topicId} datasets={o?.datasets || []} />}
        <Panel title="Runs of this product">
          <RunsTable runs={runs} projectId={projectId} href={r => `/p/${projectId}/topics/${topicId}/simulation?run=${r.id}`} />
        </Panel>
      </div>}
    </div>
  );
}

/** a large dataset made on the server from a small one or from this product's test cases (numbers moved a little) */
function ScaleData({ projectId, topicId, datasets }: { projectId: string; topicId: string; datasets: any[] }) {
  const qc = useQueryClient();
  const [from, setFrom] = useState('cases'); const [name, setName] = useState(''); const [rows, setRows] = useState('1,000,000');
  const make = useMutation({ mutationFn: () => api.post<any>('/platform/sim-runs/datasets/scale', { projectId, name, rows: Number(rows.replace(/,/g, '')), ...(from === 'cases' ? { fromTopic: topicId } : { fromDataset: from }) }),
    onSuccess: () => setTimeout(() => qc.invalidateQueries({ queryKey: ['sim-options', topicId] }), 3000) });
  return (
    <Panel title="Make a large dataset">
      <div className="grid gap-4 md:grid-cols-4 items-end">
        <div><label className="block text-[12px] text-[#525252] mb-1.5">Start from</label><Dropdown id="sim-from" value={from} onChange={setFrom} options={[{ value: 'cases', label: "This product's test cases" }, ...datasets.map(d => ({ value: d.slug, label: d.name, hint: `${n0(d.rows)} rows` }))]} /></div>
        <Input id="sim-dsname" label="New dataset name" value={name} onChange={setName} />
        <Input id="sim-rows" label="Rows" value={rows} onChange={setRows} mono />
        <div><Btn kind="tertiary" onClick={() => make.mutate()} disabled={!name.trim() || make.isPending}>Make dataset</Btn></div>
      </div>
      {make.data && <div className="mt-3 text-[14px]">Making {n0(make.data.rows)} rows as {make.data.dataset}. It shows under Dataset when it is ready.</div>}
      {make.error && <div className="mt-3"><Notice kind="error">{String((make.error as any).message)}</Notice></div>}
    </Panel>
  );
}
