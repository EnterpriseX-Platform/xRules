'use client';
// Model — Train (Data Set, algorithm, parameters, search) · Versions (evaluation, report, gate, publish) · Try (predict).
import { healthOf, HealthLight } from '@/components/model/Health';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { usePerms } from '@/lib/perms';
import { PageHead, Panel, Table, Td, Tag, Btn, Input, TextArea, Notice, Tabs, fmtTime, DropZone, fileToBase64 } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';

const BASE = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000';
const fmt = (v: any) => typeof v === 'number' ? (Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : Number(v.toFixed(4)).toString()) : v ?? '—';
const HEADLINE: Record<string, string> = { classification: 'f1', regression: 'r2', clustering: 'silhouette' };
const STATUS_TONE: Record<string, any> = { training: 'blue', ready: 'gray', published: 'green', failed: 'red', retired: 'gray' };

export default function ModelPage() {
  const { projectId, modelId } = useParams<{ projectId: string; modelId: string }>();
  const [tab, setTab] = useState<string | null>(null);
  const { data: m } = useQuery({ queryKey: ['model', modelId], queryFn: () => api.get<any>(`/models/${modelId}`) });
  const { data: versions = [] } = useQuery({ queryKey: ['model-versions', modelId], queryFn: () => api.get<any[]>(`/models/${modelId}/versions`),
    refetchInterval: q => ((q.state.data as any[]) || []).some(v => v.status === 'training') ? 2000 : false });
  if (!m) return <div className="page-pad" />;
  const live = versions.find((v: any) => v.status === 'published');
  const imported = m.type?.toUpperCase() === 'PMML' || versions.some((v: any) => v.config?.kind);
  const t = tab ?? (imported ? (versions.length ? 'Inputs and outputs' : 'Import') : 'Train');
  return (
    <div className="page-pad">
      <PageHead title={m.name} sub={<>{live ? `v${live.version} live` : 'not published'} · {versions.length} version{versions.length === 1 ? '' : 's'}</>} />
      <Tabs tabs={imported ? (versions.length ? ['Inputs and outputs', 'Import', 'Versions', 'Test'] : ['Import', 'Inputs and outputs', 'Versions', 'Test']) : ['Train', 'Import', 'Versions', 'Test']} value={t} onChange={setTab} />
      {t === 'Import' && <ImportTab model={m} onDone={() => setTab('Inputs and outputs')} />}
      {t === 'Inputs and outputs' && <IoTab model={m} versions={versions} />}
      {t === 'Train' && <TrainTab modelId={m.id} projectId={projectId} onStarted={() => setTab('Versions')} last={versions[0]} />}
      {t === 'Versions' && <VersionsTab model={m} versions={versions} />}
      {t === 'Test' && <TryTab versions={versions} />}
    </div>
  );
}

function TrainTab({ modelId, projectId, onStarted, last }: { modelId: string; projectId: string; onStarted: () => void; last?: any }) {
  const qc = useQueryClient(); const perms = usePerms();
  const { data: cat } = useQuery({ queryKey: ['ml-catalogue'], queryFn: () => api.get<any>('/models/ml/catalogue'), retry: false });
  const { data: sets = [] } = useQuery({ queryKey: ['data-sets', '_integration'], queryFn: () => api.get<any[]>(`/data/datasets?project_id=_integration`) });
  const prev = last?.config || {};
  const [f, setF] = useState<any>({ dataset: prev.dataset || '', algorithm: prev.algorithm || '', target: prev.target || '', features: prev.features || [], params: prev.params || {}, scaler: prev.scaler || 'standard', testSize: String(prev.testSize ?? 0.2), search: '' });
  const ds = (sets as any[]).find(d => d.slug === f.dataset);
  const { data: sample } = useQuery({ queryKey: ['ds-rows', ds?.active?.id, 'train'], queryFn: () => api.get<any[]>(`/data/datasets/${ds.id}/snapshots/${ds.active.id}/rows?limit=20`), enabled: !!ds?.active?.id });
  const columns = useMemo(() => Array.from(new Set((sample || []).flatMap((r: any) => Object.keys(r.data || {})))), [sample]);
  const algo = cat?.algorithms?.find((a: any) => a.id === f.algorithm);
  useEffect(() => { if (algo) setF((x: any) => ({ ...x, params: Object.fromEntries(Object.entries(algo.params).map(([k, p]: any) => [k, x.params?.[k] ?? p.default])) })); }, [f.algorithm]); // eslint-disable-line
  const train = useMutation({
    mutationFn: () => {
      let search: any = null;
      if (f.search.trim()) { const g = JSON.parse(f.search); search = { type: 'grid', params: g, cv: 3 }; }
      return api.post(`/models/${modelId}/train`, { dataset: f.dataset, algorithm: f.algorithm, target: algo?.task === 'clustering' ? null : f.target, features: f.features, params: f.params, scaler: f.scaler, testSize: Number(f.testSize), search });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['model-versions', modelId] }); onStarted(); },
  });
  if (cat === undefined) return <Notice kind="warning">The ML service is not reachable — training is unavailable</Notice>;
  return (
    <div className="space-y-4">
      <Panel title="1 · Data">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Data Set</div><Dropdown value={f.dataset} onChange={v => setF({ ...f, dataset: v, target: '', features: [] })} placeholder="Choose a Data Set"
            options={(sets as any[]).map(d => ({ value: d.slug, label: d.slug, hint: `${d.rowCount.toLocaleString()} rows` }))} /></div>
          {algo?.task !== 'clustering' && <div><div className="text-[12px] text-[#525252] mb-1.5">Target (what to predict)</div><Dropdown value={f.target} onChange={v => setF({ ...f, target: v, features: f.features.filter((x: string) => x !== v) })} placeholder="Choose a column" options={columns.map(c => ({ value: c, label: c }))} /></div>}
        </div>
        {columns.length > 0 && <div className="mt-4"><div className="text-[12px] text-[#525252] mb-1.5">Features (inputs)</div>
          <div className="flex flex-wrap gap-1.5">{columns.filter(c => c !== f.target).map(c => {
            const on = f.features.includes(c);
            return <button key={c} type="button" aria-pressed={on} onClick={() => setF({ ...f, features: on ? f.features.filter((x: string) => x !== c) : [...f.features, c] })}
              className={`h-8 px-3 text-[13px] font-mono border ${on ? 'bg-[#0f62fe] text-white border-[#0f62fe]' : 'bg-white border-[#c6c6c6] hover:bg-[#e8e8e8]'}`}>{c}</button>;
          })}</div></div>}
      </Panel>
      <Panel title="2 · Model and parameters">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Algorithm</div><Dropdown value={f.algorithm} onChange={v => setF({ ...f, algorithm: v })} placeholder="Choose an algorithm"
            options={(cat?.algorithms || []).map((a: any) => ({ value: a.id, label: a.label, hint: a.task }))} /></div>
          <div><div className="text-[12px] text-[#525252] mb-1.5">Scaling</div><Dropdown value={f.scaler} onChange={v => setF({ ...f, scaler: v })}
            options={[{ value: 'standard', label: 'Standard' }, { value: 'minmax', label: 'Min-Max' }, { value: 'robust', label: 'Robust' }, { value: 'center', label: 'Centering only' }, { value: 'none', label: 'None' }]} /></div>
          {algo?.task !== 'clustering' && <Input id="tr-test" label="Test share (0–0.5)" mono value={f.testSize} onChange={(v: string) => setF({ ...f, testSize: v })} />}
          {algo && Object.entries(algo.params).map(([k, p]: any) => (
            <Input key={k} id={`tr-p-${k}`} label={`${k} (${p.type})`} mono value={String(f.params[k] ?? '')} onChange={(v: string) => setF({ ...f, params: { ...f.params, [k]: v } })} />
          ))}
        </div>
        {algo && Object.keys(algo.params).length > 0 && algo.task !== 'clustering' && <div className="mt-4">
          <TextArea id="tr-search" label='Parameter search (optional) — values to try, e.g. { "max_depth": [3, 6, 10] }' rows={3} value={f.search} onChange={(v: string) => setF({ ...f, search: v })} />
        </div>}
      </Panel>
      {train.error && <Notice kind="error">{(train.error as any).message}</Notice>}
      {perms.write && <Btn onClick={() => train.mutate()} disabled={!f.dataset || !f.algorithm || !f.features.length || (algo?.task !== 'clustering' && !f.target) || train.isPending}>Start training</Btn>}
    </div>
  );
}

function VersionsTab({ model, versions }: { model: any; versions: any[] }) {
  const qc = useQueryClient(); const perms = usePerms();
  const [open, setOpen] = useState<string | null>(versions[0]?.id ?? null);
  const gate0 = model.config?.gate;
  const [gate, setGate] = useState({ metric: gate0?.metric || '', min: gate0?.min !== undefined ? String(gate0.min) : '' });
  const inv = () => { qc.invalidateQueries({ queryKey: ['model-versions', model.id] }); qc.invalidateQueries({ queryKey: ['model', model.id] }); };
  const saveGate = useMutation({ mutationFn: () => api.put(`/models/${model.id}/gate`, { metric: gate.metric || undefined, min: gate.min === '' ? null : Number(gate.min) }), onSuccess: inv });
  const publish = useMutation({ meta: { silent: true }, mutationFn: (vid: string) => api.post(`/models/versions/${vid}/publish`), onSuccess: inv });
  const sel = versions.find(v => v.id === (open ?? versions[0]?.id));   // newest version by default
  const openReport = async (vid: string) => {
    const token = localStorage.getItem('xrules_token');
    const tenant = JSON.parse(localStorage.getItem('xrules-auth') || '{}')?.state?.workspace?.slug;
    const r = await fetch(`${BASE}/models/versions/${vid}/report.html`, { headers: { Authorization: `Bearer ${token}`, ...(tenant ? { 'X-Tenant': tenant } : {}) } });
    const w = window.open('', '_blank'); if (w) { w.document.write(await r.text()); w.document.close(); }
  };
  return (
    <div className="space-y-4">
      <Panel title="Evaluation gate" actions={perms.write ? <Btn kind="tertiary" onClick={() => saveGate.mutate()} disabled={saveGate.isPending}>Save</Btn> : undefined}>
        <div className="grid grid-cols-1 md:grid-cols-[220px_200px_1fr] gap-4 items-end">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Metric</div><Dropdown value={gate.metric} onChange={v => setGate({ ...gate, metric: v })} placeholder="Headline metric"
            options={['f1', 'accuracy', 'precision', 'recall', 'auc', 'r2', 'mae', 'rmse', 'silhouette'].map(x => ({ value: x, label: x }))} /></div>
          <Input id="gate-min" label="Minimum to publish" mono value={gate.min} onChange={(v: string) => setGate({ ...gate, min: v })} placeholder="0.8" />
          <div className="text-[13px] text-[#525252] pb-2">{gate0 ? `Now: ${gate0.metric} ≥ ${gate0.min}` : 'No gate — any trained version can be published'}</div>
        </div>
      </Panel>
      {publish.error && <Notice kind="error">{(publish.error as any).message}</Notice>}
      {(() => { const lv = versions.find((v: any) => v.status === 'published') || versions.find((v: any) => v.report); if (!lv?.report) return null;
        const prev = versions.find((v: any) => v.version < lv.version && v.report);
        return <div className="bg-white border border-[#e0e0e0] px-5 py-4 flex items-center gap-4"><span className="text-[13px] text-[#525252] w-[110px]">v{lv.version}{lv.status === 'published' ? ' live' : ''}</span><HealthLight size="lg" h={healthOf({ metrics: lv.report.metrics, previous: prev?.report?.metrics })} /></div>; })()}
      <Table head={['Version', 'Status', 'Algorithm', 'Data Set', 'Headline', 'Trained', '']}>
        {versions.map(v => {
          const task = v.report?.task; const h = HEADLINE[task];
          return (
            <tr key={v.id} className={`cursor-pointer ${sel?.id === v.id ? 'bg-[#e8e8e8]' : 'hover:bg-[#f4f4f4]'}`} onClick={() => setOpen(v.id)}>
              <Td mono>v{v.version}</Td>
              <Td><Tag tone={STATUS_TONE[v.status]}>{v.status}</Tag></Td>
              <Td mono>{v.config.algorithm}</Td>
              <Td mono>{v.config.kind ? `${v.config.fileName} (imported)` : v.config.dataset}</Td>
              <Td mono>{h && v.report?.metrics?.[h] !== undefined ? `${h} ${fmt(v.report.metrics[h])}` : '—'}</Td>
              <Td>{fmtTime(v.trainedAt)}</Td>
              <Td className="text-right">{perms.write && (v.status === 'ready' || v.status === 'retired') && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e0e0e0]" onClick={e => { e.stopPropagation(); publish.mutate(v.id); }}>Publish</button>}</Td>
            </tr>
          );
        })}
      </Table>
      {sel && <Panel title={`Version ${sel.version} · evaluation`} actions={sel.report ? <Btn kind="tertiary" onClick={() => openReport(sel.id)}>Open report</Btn> : undefined}>
        {sel.status === 'training' && <div className="text-[14px] text-[#525252]">Training…</div>}
        {sel.status === 'failed' && <Notice kind="error">{sel.error}</Notice>}
        {sel.report && !sel.config?.kind && <Evaluation r={sel.report} />}
        {sel.config?.kind && <ModelFacts r={sel.report} />}
      </Panel>}
    </div>
  );
}

function Evaluation({ r }: { r: any }) {
  return (
    <div className="space-y-4">
      <Table head={Object.keys(r.metrics || {})}><tr>{Object.values(r.metrics || {}).map((v, i) => <Td key={i} mono>{fmt(v)}</Td>)}</tr></Table>
      <div className="text-[13px] text-[#525252]">{r.rows} rows{r.split ? ` · ${r.split.train} train / ${r.split.test} test` : ''} · scaling {r.scaler} · {Object.entries(r.params || {}).map(([k, v]) => `${k}=${v}`).join(', ') || 'default parameters'}{r.search ? ` · search tried ${r.search.tried}, best ${JSON.stringify(r.search.best)}` : ''}</div>
      {r.confusion && <div>
        <div className="text-[14px] font-semibold mb-2">Confusion matrix</div>
        <table className="text-[13px] font-mono"><thead><tr><th className="px-3 py-1 text-left font-normal text-[#525252]">actual \ predicted</th>{r.confusion.labels.map((l: string) => <th key={l} className="px-3 py-1 font-normal text-[#525252]">{l}</th>)}</tr></thead>
          <tbody>{r.confusion.matrix.map((row: number[], i: number) => <tr key={i}><th className="px-3 py-1 text-left font-normal">{r.confusion.labels[i]}</th>{row.map((x, j) => <td key={j} className={`px-3 py-1 text-center ${i === j ? 'bg-[#defbe6]' : x ? 'bg-[#fff1f1]' : ''}`}>{x}</td>)}</tr>)}</tbody></table>
      </div>}
      {r.importance?.length > 0 && <div>
        <div className="text-[14px] font-semibold mb-2">Feature importance</div>
        <div className="space-y-1">{r.importance.map((x: any) => <div key={x.feature} className="grid grid-cols-[180px_1fr_60px] items-center gap-3 text-[13px]"><span className="font-mono truncate">{x.feature}</span>
          <span className="h-3 bg-[#e0e0e0]"><span className="block h-3 bg-[#0f62fe]" style={{ width: `${x.score * 100}%` }} /></span><span className="font-mono text-right">{(x.score * 100).toFixed(1)}%</span></div>)}</div>
      </div>}
      {r.clusters && <Table head={['Cluster', 'Rows']}>{r.clusters.map((c: any) => <tr key={c.cluster}><Td mono>{c.cluster}</Td><Td mono>{c.size}</Td></tr>)}</Table>}
    </div>
  );
}

function TryTab({ versions }: { versions: any[] }) {
  const usable = versions.filter(v => ['published', 'ready', 'retired'].includes(v.status));
  const [vid, setVid] = useState(usable.find(v => v.status === 'published')?.id || usable[0]?.id || '');
  const v = versions.find(x => x.id === vid);
  const example = v ? JSON.stringify([Object.fromEntries((v.config.features || []).map((f: string) => [f, '']))], null, 2) : '[]';
  const [rows, setRows] = useState(example);
  useEffect(() => setRows(example), [vid]); // eslint-disable-line
  const run = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/models/versions/${vid}/predict`, { rows: JSON.parse(rows) }) });
  if (!usable.length) return <div className="text-[14px] text-[#525252]">Train a version first</div>;
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      <Panel title="Input rows">
        <div className="w-64 mb-3"><Dropdown value={vid} onChange={setVid} options={usable.map(x => ({ value: x.id, label: `v${x.version}`, hint: x.status }))} /></div>
        <TextArea id="try-rows" rows={10} value={rows} onChange={setRows} />
        <div className="mt-3"><DropZone accept=".json,.csv" label="Or drop a JSON or CSV file of rows here" onFile={async f => { const t = await f.text(); setRows(f.name.toLowerCase().endsWith('.csv') ? JSON.stringify(csvRows(t), null, 2) : t); }} /></div>
        <div className="mt-3"><Btn onClick={() => run.mutate()} disabled={run.isPending}>Predict</Btn></div>
      </Panel>
      <Panel title="Result">
        {run.error && <Notice kind="error">{(run.error as any).message}</Notice>}
        {run.data && run.data.results.length > 1 && <Distribution results={run.data.results} />}
        {run.data && (() => {
          // extra outputs, leaving out one that only repeats the prediction (a regression's "predicted" field)
          const rs: any[] = run.data.results; const keys = Object.keys(rs[0]?.outputs || {}).filter(k => !rs.every(r => String(r.outputs?.[k]) === String(r.prediction)));
          return <Table head={['#', 'Prediction', 'Probability', ...keys]}>{rs.slice(0, 200).map((r: any, i: number) => <tr key={i}><Td mono>{i + 1}</Td><Td mono>{String(r.prediction)}</Td><Td mono>{r.probability !== undefined ? fmt(r.probability) : '—'}</Td>{keys.map(k => <Td key={k} mono>{fmt(r.outputs?.[k])}</Td>)}</tr>)}</Table>;
        })()}
      </Panel>
    </div>
  );
}

const csvRows = (t: string) => { const [h, ...ls] = t.trim().split(/\r?\n/).map(l => l.split(',').map(x => x.trim().replace(/^"|"$/g, '')));
  return ls.map(l => Object.fromEntries(h.map((k, i) => [k, l[i] !== '' && !isNaN(Number(l[i])) ? Number(l[i]) : l[i]]))); };

function ImportTab({ model, onDone }: { model: any; onDone: () => void }) {
  const qc = useQueryClient(); const perms = usePerms();
  const [file, setFile] = useState<File | null>(null);
  const imp = useMutation({ meta: { silent: true },
    mutationFn: async () => api.post(`/models/${model.id}/import`, { fileName: file!.name, contentBase64: await fileToBase64(file!) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['model-versions', model.id] }); qc.invalidateQueries({ queryKey: ['model', model.id] }); setFile(null); onDone(); } });
  if (!perms.write) return <div className="text-[14px] text-[#525252]">You can view this model but not import versions</div>;
  return (
    <Panel title="Import a model file">
      <DropZone accept=".pmml,.xml,.pkl,.pickle,.joblib" label={file ? `${file.name} · ${(file.size / 1024).toFixed(1)} KB` : 'Drop a PMML file (.pmml / .xml) or a scikit-learn pickle (.pkl / .joblib) here, or click to choose'} onFile={setFile} />
      {imp.error && <div className="mt-3"><Notice kind="error">{(imp.error as any).message}</Notice></div>}
      <div className="mt-3"><Btn onClick={() => imp.mutate()} disabled={!file || imp.isPending}>Import as a new version</Btn></div>
    </Panel>
  );
}

function ModelFacts({ r }: { r: any }) {
  const rows: [string, any][] = [['File type', r.kind === 'pmml' ? `PMML ${r.pmmlVersion || ''}` : 'scikit-learn pickle'], ['Model', r.modelType], ['Purpose', r.function], ['Algorithm', r.algorithm],
    ['Made with', r.application], ['Made on', r.timestamp], ['Probability link', r.normalization], ['Size', r.bytes ? `${(r.bytes / 1024).toFixed(1)} KB` : null], ['Fingerprint (SHA-256)', r.sha256?.slice(0, 16)], ['Imported by', r.importedBy]];
  return <Table head={['', '']}>{rows.filter(([, v]) => v).map(([k, v]) => <tr key={k}><Td>{k}</Td><Td mono>{String(v)}</Td></tr>)}</Table>;
}

function IoTab({ model, versions }: { model: any; versions: any[] }) {
  const qc = useQueryClient(); const perms = usePerms();
  const v = versions.find(x => x.status === 'published') || versions[0];
  const [map, setMap] = useState<Record<string, string>>(model.config?.inputMap || {});
  const save = useMutation({ mutationFn: () => api.post(`/models/${model.id}/input-map`, { inputMap: map }), onSuccess: () => qc.invalidateQueries({ queryKey: ['model', model.id] }) });
  if (!v?.report) return <div className="text-[14px] text-[#525252]">Import a model file first</div>;
  const r = v.report; const terms: Record<string, number> = Object.fromEntries((r.coefficients?.[0]?.terms || []).map((t: any) => [t.input, t.weight]));
  return (
    <div className="space-y-4">
      <Panel title={`Inputs the model needs · v${v.version}`} actions={perms.write ? <Btn kind="tertiary" onClick={() => save.mutate()} disabled={save.isPending}>Save</Btn> : undefined}>
        <Table head={['Model input', 'Type', 'Weight', 'Taken from (word or input field)', 'If empty']}>
          {(r.inputs || []).map((i: any) => <tr key={i.name}><Td mono>{i.name}</Td><Td>{i.type === 'double' || i.type === 'float' || i.type === 'integer' ? 'Number' : i.type ? i.type[0].toUpperCase() + i.type.slice(1) : 'Text'}</Td>
            <Td mono>{terms[i.name] !== undefined ? fmt(terms[i.name]) : '—'}</Td>
            <Td><input className="h-8 w-full min-w-[320px] px-2 border-b border-[#8d8d8d] bg-[#f4f4f4] font-mono text-[13px]" value={map[i.name] || ''} placeholder={i.name} disabled={!perms.write} onChange={e => setMap({ ...map, [i.name]: e.target.value })} /></Td>
            <Td>{i.missing ?? 'required'}</Td></tr>)}
        </Table>
        {save.error && <div className="mt-3"><Notice kind="error">{(save.error as any).message}</Notice></div>}
      </Panel>
      <Panel title="What the model returns">
        <Table head={['Output', 'Meaning']}>
          {(r.outputs || []).filter((o: any) => o.feature === 'probability').map((o: any) => <tr key={o.name}><Td mono>{o.feature === 'probability' ? `probability_${o.value}` : 'prediction'}</Td>
            <Td>{o.feature === 'probability' ? `Chance that ${r.target?.name || 'the target'} is ${o.value} (0 to 1)` : `Predicted ${r.target?.name || 'value'}`}</Td></tr>)}
          {/* one prediction row, whatever the file lists as predicted outputs (a regression lists it again) */}
          <tr><Td mono>prediction</Td><Td>{r.function === 'classification' ? `The most likely ${r.target?.name || 'class'} (${(r.target?.values || []).join(' or ')})` : `Predicted ${r.target?.name || 'value'}`}</Td></tr>
        </Table>
        {r.coefficients?.[0] && <div className="mt-3 text-[13px] text-[#525252] font-mono">starting value {fmt(r.coefficients[0].intercept)}{r.normalization && r.normalization !== 'none' ? ` · ${r.normalization} link` : ''}</div>}
      </Panel>
    </div>
  );
}

function Distribution({ results }: { results: any[] }) {
  const ps = results.map(r => Number(r.probabilities?.['1'] ?? r.probability ?? r.prediction)).filter(x => !isNaN(x));
  if (!ps.length) return null;
  const lo = Math.min(...ps), hi = Math.max(...ps), n = 10, w = (hi - lo) / n || 1;
  const bins = Array.from({ length: n }, (_, i) => ps.filter(p => (i === n - 1 ? p >= lo + i * w : p >= lo + i * w && p < lo + (i + 1) * w)).length);
  const top = Math.max(...bins); const mean = ps.reduce((a, b) => a + b, 0) / ps.length;
  return (
    <div className="mb-4">
      <div className="text-[13px] text-[#525252] mb-2">{ps.length} rows · lowest {fmt(lo)} · average {fmt(mean)} · highest {fmt(hi)}</div>
      <div className="space-y-1">{bins.map((b, i) => <div key={i} className="grid grid-cols-[140px_1fr_40px] items-center gap-3 text-[13px]"><span className="font-mono">{fmt(lo + i * w)} – {fmt(lo + (i + 1) * w)}</span>
        <span className="h-3 bg-[#e0e0e0]"><span className="block h-3 bg-[#0f62fe]" style={{ width: `${top ? (b / top) * 100 : 0}%` }} /></span><span className="font-mono text-right">{b}</span></div>)}</div>
    </div>
  );
}
