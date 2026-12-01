'use client';
// Simulation: the product over a whole dataset of past applications, decided by two versions (Live against Draft,
// the baseline or any release). Each run is kept and can go with an approval as evidence.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Panel, Notice, Input, TextArea, DropZone, fileToBase64 } from '@/components/pipeline/ui';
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
    setB(x => x || 'draft'); setDs(x => x || (o.datasets[0] ? `ds:${o.datasets[0].slug}` : '')); setApprove(x => x || o.approve[0] || 'Approve'); }, [o]);
  const [sql, setSql] = useState('');
  // the source: a Data Set ("ds:slug"), an uploaded file ("file:id") or a query on a connection ("sql:slug")
  const source = ds.startsWith('file:') ? { kind: 'file', fileId: ds.slice(5) } : ds.startsWith('sql:') ? { kind: 'sql', connection: ds.slice(4), sql } : { kind: 'dataset', dataset: ds.replace(/^ds:/, '') };
  const ready = !!ds && (!ds.startsWith('sql:') || !!sql.trim());
  const { data: f } = useQuery({ queryKey: ['sim-fields', projectId, ds, ds.startsWith('sql:') ? sql : ''], queryFn: () => api.post<any>('/platform/sim-runs/fields', { projectId, source }), enabled: ready });
  const start = useMutation({ mutationFn: () => api.post<any>('/platform/sim-runs', { topicId, source, a, b, approve: approve.split(',').map(s => s.trim()).filter(Boolean), lineField: line.trim() || null, riskField: risk.trim() || null,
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
            <div><label className="block text-[12px] text-[#525252] mb-1.5">Rows from</label><Dropdown id="sim-ds" value={ds} onChange={setDs} placeholder="No source yet" options={[
              ...(o?.datasets || []).map((d: any) => ({ value: `ds:${d.slug}`, label: d.name, hint: `Data set · ${n0(d.rows)} rows` })),
              ...(o?.files || []).map((x: any) => ({ value: `file:${x.id}`, label: x.name, hint: `${x.format.toUpperCase()} file · ${n0(x.rows)} rows` })),
              ...(o?.connections || []).map((c: any) => ({ value: `sql:${c.slug}`, label: c.name, hint: `Query on ${c.type}` }))]} /></div>
            {ds.startsWith('sql:') && <div className="md:col-span-3"><TextArea id="sim-sql" label="Query (read only)" rows={3} value={sql} onChange={setSql} /></div>}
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
            <Btn onClick={() => start.mutate()} disabled={!a || !b || !ready || a === b || start.isPending}>Run simulation</Btn>
            {a && a === b && <span className="text-[14px] text-[#525252]">Pick two different versions</span>}
          </div>
          {start.error && <div className="mt-3"><Notice kind="error">{String((start.error as any).message)}</Notice></div>}
        </Panel>}
        {perms.write && <UploadFile projectId={projectId} topicId={topicId} />}
        {perms.write && <ScaleData projectId={projectId} topicId={topicId} datasets={o?.seeds || []} />}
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

/** a CSV or Parquet file as a source: sent in parts, then checked (rows counted, columns named) */
function UploadFile({ projectId, topicId }: { projectId: string; topicId: string }) {
  const qc = useQueryClient();
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  const send = async (file: File) => {
    setErr(''); setMsg(`Sending ${file.name}`);
    try {
      const f = await api.post<any>('/platform/sim-runs/files', { projectId, name: file.name, format: /\.parquet$/i.test(file.name) ? 'parquet' : 'csv' });
      const part = 6 * 1024 * 1024;
      for (let at = 0; at < file.size; at += part) {
        await api.post(`/platform/sim-runs/files/${f.id}/part`, { base64: await fileToBase64(new File([file.slice(at, at + part)], file.name)) });
        setMsg(`Sending ${file.name} · ${Math.min(100, Math.round(((at + part) / file.size) * 100))}%`);
      }
      const d = await api.post<any>(`/platform/sim-runs/files/${f.id}/done`, {});
      setMsg(`${file.name}: ${n0(d.rows)} rows, ${d.columns.length} columns. It shows under Rows from.`);
      qc.invalidateQueries({ queryKey: ['sim-options', topicId] });
    } catch (e: any) { setMsg(''); setErr(String(e?.message || e)); }
  };
  return (
    <Panel title="Upload a CSV or Parquet file">
      <DropZone onFile={send} label="Drop a CSV or Parquet file here or click to choose" accept=".csv,.parquet,text/csv" />
      {msg && <div className="mt-3 text-[14px]">{msg}</div>}
      {err && <div className="mt-3"><Notice kind="error">{err}</Notice></div>}
    </Panel>
  );
}
