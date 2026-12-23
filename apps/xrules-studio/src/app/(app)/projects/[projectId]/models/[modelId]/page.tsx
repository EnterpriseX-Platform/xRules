'use client';
// Model — Versions (quality, which one is live, sign-off, publish, gate) · Train (data set, algorithm, more options) · Import · Test (predict).
import { healthOf } from '@/components/model/Health';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { publishModelAct, useCan, usePerms } from '@/lib/perms';
import { ReadOnly } from '@/components/rule/ReadOnly';
import { GoLive } from '@/components/GoLive';
import { PageHead, Panel, Table, Td, Tag, Btn, Input, TextArea, Notice, Modal, fmtTime, DropZone, fileToBase64 } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { StepList, describeStep, opLabel } from '@/components/pipeline/Prepare';
import { UrlCopy, callUrl } from '@/components/pipeline/ApiAddress';
import { CopyButton, Empty } from '@/components/ui/frame';
import { stateWord } from '@/components/ui/Pill';
import { afterGoLive } from '@/lib/after-live';
import { settingError, parseSearch } from '@/lib/ml-settings';

const BASE = process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000';
const fmt = (v: any) => typeof v === 'number' ? (Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { maximumFractionDigits: 0 }) : Number(v.toFixed(4)).toString()) : v ?? '—';
const HEADLINE: Record<string, string> = { classification: 'f1', regression: 'r2', clustering: 'silhouette' };
const FieldError = ({ children }: { children?: string | null }) => children ? <div role="alert" className="mt-1 text-[12px] text-[#da1e28]">{children}</div> : null;
const small = 'text-[12px] leading-4 text-[#6f6f6f]';
const STATUS_TONE: Record<string, any> = { training: 'blue', ready: 'gray', published: 'green', failed: 'red', retired: 'gray' };

/** Models belong to one area; the project in the address decides the rest. */
const useModelRights = () => { const { projectId } = useParams<{ projectId: string }>(); return useCan({ projectId }); };

/** The place in the page's head for the main button of the open tab. */
type Slot = HTMLElement | null;
export default function ModelPage() {
  const { projectId, modelId } = useParams<{ projectId: string; modelId: string }>();
  const [tab, setTab] = useState<string | null>(null); const [open, setOpen] = useState<string | null>(null); const [slot, setSlot] = useState<Slot>(null);
  const can = useModelRights();
  const { data: m } = useQuery({ queryKey: ['model', modelId], queryFn: () => api.get<any>(`/models/${modelId}`) });
  const { data: versions = [], isLoading: reading, error: noVersions } = useQuery({ queryKey: ['model-versions', modelId], queryFn: () => api.get<any[]>(`/models/${modelId}/versions`),
    refetchInterval: q => ((q.state.data as any[]) || []).some(v => v.status === 'training') ? 2000 : false });
  if (!m) return <div className="page-pad" />;
  if (reading) return <div className="page-pad"><PageHead title={m.name} /></div>;   // which tab opens first depends on the versions
  const live = versions.find((v: any) => v.status === 'published');
  const imported = m.type?.toUpperCase() === 'PMML' || versions.some((v: any) => v.config?.kind); const make = imported ? 'Import' : 'Train';
  const t = tab ?? (versions.length || noVersions || !can('models') ? 'Versions' : make);
  // the version looked at, the newest at first; the other tabs put their one main button in the head
  const sel = versions.find((v: any) => v.id === open) || versions[0]; const send = sel?.maySend && ['Versions', 'Inputs and outputs'].includes(t);
  return (
    <div className="page-pad">
      <PageHead title={m.name} status={<span className="text-[14px] text-[#525252]">{live ? `v${live.version} live` : 'not published'} · {versions.length} version{versions.length === 1 ? '' : 's'}</span>}
        tabs={imported ? ['Versions', 'Inputs and outputs', 'Import', 'Test'] : ['Versions', 'Train', 'Import', 'Test']} tab={t} onTab={setTab}
        primary={send ? <GoLive key={sel.id} targetType="model_version" targetId={sel.id} submitLabel={`Send version ${sel.version} for approval`} onPublish={() => {}} invalidate={[['model-versions', m.id]]} />
          : ['Train', 'Import', 'Test'].includes(t) ? <span ref={setSlot} className="flex flex-wrap items-center gap-3" />
          : t === 'Versions' && can('models') ? <Btn onClick={() => setTab(make)}>{make} a version</Btn> : undefined} />
      {t === 'Import' && <ImportTab model={m} slot={slot} onDone={() => setTab('Inputs and outputs')} />}
      {t === 'Inputs and outputs' && <IoTab model={m} versions={versions} />}
      {t === 'Train' && <TrainTab modelId={m.id} projectId={projectId} slot={slot} onStarted={() => setTab('Versions')} last={versions[0]} />}
      {t === 'Versions' && !noVersions && <VersionsTab model={m} versions={versions} projectId={projectId} sel={sel} onSelect={setOpen} />}
      {t === 'Test' && <TryTab versions={versions} slot={slot} />}
    </div>
  );
}

/** The main button of a tab, drawn in the page's head with the reason it is off beside it. */
function HeadButton({ slot, why, ...p }: { slot: Slot; why?: string; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return slot && createPortal(<>{why && <span className="text-[13px] text-[#525252]">{why}</span>}<Btn {...p} /></>, slot);
}
/** A heading over a list that has its own frame. */
function Section({ title, actions, children }: { title: React.ReactNode; actions?: React.ReactNode; children: React.ReactNode }) {
  return <section><div className="mb-2 flex flex-wrap items-center justify-between gap-3"><h2 className="m-0 text-[16px] font-semibold text-[#161616]">{title}</h2>{actions}</div>{children}</section>;
}

/** Three example values around a parameter's default. */
const sampleValues = (p: any) => { const d = Number(p?.default ?? 1); return p?.type === 'int' ? [Math.max(p.min ?? 1, Math.round(d / 2)), d, d * 2].join(', ') : [d / 10, d, ...(p?.max === undefined || d * 10 <= p.max ? [d * 10] : [])].map(x => Number(x.toPrecision(3))).join(', '); };

function TrainTab({ modelId, projectId, slot, onStarted, last }: { modelId: string; projectId: string; slot: Slot; onStarted: () => void; last?: any }) {
  const qc = useQueryClient(); const can = useModelRights();
  const { data: cat, isLoading: reading } = useQuery({ queryKey: ['ml-catalogue'], queryFn: () => api.get<any>('/models/ml/catalogue'), retry: false });
  const { data: sets = [] } = useQuery({ queryKey: ['data-sets', projectId, 'with-shared'], queryFn: () => api.get<any[]>(`/data/datasets?project_id=${projectId}&shared=1`) });
  const prev = last?.config || {};
  const [f, setF] = useState<any>({ datasetId: prev.datasetId || '', algorithm: prev.algorithm || '', target: prev.target || '', features: prev.features || [], params: prev.params || {}, scaler: prev.scaler || 'standard', testSize: String(prev.testSize ?? 0.2), search: '', searchType: 'grid', rounds: '10' });
  const [more, setMore] = useState(false);
  const own = (sets as any[]).filter(d => !d.shared); const shared = (sets as any[]).filter(d => d.shared);
  const ds = (sets as any[]).find(d => d.id === f.datasetId);
  const { data: prep } = useQuery({ queryKey: ['ds-preparation', ds?.active?.id], queryFn: () => api.get<any>(`/data/datasets/${ds.id}/preparation`), enabled: !!ds?.active?.id });
  const { data: sample } = useQuery({ queryKey: ['ds-rows', ds?.active?.id, 'train'], queryFn: () => api.get<any[]>(`/data/datasets/${ds.id}/snapshots/${ds.active.id}/rows?limit=20`), enabled: !!ds?.active?.id });
  const columns = useMemo(() => Array.from(new Set((sample || []).flatMap((r: any) => Object.keys(r.data || {})))), [sample]);
  const algo = cat?.algorithms?.find((a: any) => a.id === f.algorithm);
  useEffect(() => { if (algo) setF((x: any) => ({ ...x, params: Object.fromEntries(Object.entries(algo.params).map(([k, p]: any) => [k, x.params?.[k] ?? p.default])) })); }, [f.algorithm]); // eslint-disable-line
  // each setting against its own limits; the message sits on the field
  const clustering = algo?.task === 'clustering';
  const grid = algo && !clustering ? parseSearch(f.search, algo.params, algo.label) : { values: null, error: null };
  const errs: Record<string, string | null> = {
    testSize: algo && !clustering ? settingError(f.testSize, cat?.limits?.testSize ?? { type: 'float', min: 0.05, max: 0.5 }) : null,
    'search.iterations': grid.values && f.searchType === 'random' ? settingError(f.rounds, cat?.limits?.iterations ?? { type: 'int', min: 1, max: 200 }) : null,
    search: grid.error,
    ...Object.fromEntries(Object.entries(algo?.params || {}).filter(([k]) => f.params[k] !== undefined).map(([k, p]: any) => [`params.${k}`, settingError(f.params[k], p)])),
  };
  const train = useMutation({
    meta: { silent: true },
    mutationFn: () => {
      const search = grid.values ? { type: f.searchType, params: grid.values, cv: 3, ...(f.searchType === 'random' && { iterations: Number(f.rounds) }) } : null;
      return api.post(`/models/${modelId}/train`, { datasetId: f.datasetId, algorithm: f.algorithm, target: algo?.task === 'clustering' ? null : f.target, features: f.features, params: f.params, scaler: f.scaler, testSize: Number(f.testSize), search });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['model-versions', modelId] }); onStarted(); },
  });
  // what only the API can tell (a feature calculated from the target, too many combinations) goes to its field too
  const refused: any[] = (train.error as any)?.details || [];
  const said = (field: string) => errs[field] ?? refused.find(d => d.field === field || (field === 'search' && /^search\.(?!iterations)/.test(d.field)))?.message;
  const elsewhere = train.error && !refused.some(d => /^(params\.|search|testSize$|features$)/.test(d.field));
  const limit = cat?.limits?.testSize ?? { min: 0.05, max: 0.5 };
  const folded = Object.values(errs).some(Boolean) || refused.some(d => /^(params\.|search|testSize$)/.test(d.field));   // a fault under More options opens it
  const why = !ds ? 'Choose a data set' : !clustering && !f.target ? 'Choose what to predict' : !f.features.length ? 'Choose the inputs' : !f.algorithm ? 'Choose an algorithm' : Object.values(errs).some(Boolean) ? 'A setting is outside its limits' : '';
  if (reading) return null;
  if (cat === undefined) return <Notice kind="warning">The ML service is not reachable — training is unavailable</Notice>;
  return (
    <ReadOnly when={!can('models')} className="space-y-4 max-w-[760px]">
      {can('models') && <HeadButton slot={slot} why={why} onClick={() => train.mutate()} disabled={!ds || Object.values(errs).some(Boolean) || !f.algorithm || !f.features.length || (algo?.task !== 'clustering' && !f.target) || train.isPending}>Start training</HeadButton>}
      {elsewhere && <Notice kind="error">{(train.error as any).message}</Notice>}
      <Panel title="Data">
        <div className="space-y-4">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Data set</div><Dropdown label="Data set" value={ds ? f.datasetId : ''} onChange={v => { train.reset(); setF({ ...f, datasetId: v, target: '', features: [] }); }} placeholder="Choose a data set"
            options={[...own, ...shared].map(d => ({ value: d.id, label: d.name || d.slug, hint: `${d.shared ? 'Shared' : 'This project'} · ${d.rowCount.toLocaleString()} rows` }))} /></div>
          {algo?.task !== 'clustering' && <div><div className="text-[12px] text-[#525252] mb-1.5">Target (what to predict)</div><Dropdown label="Target" value={f.target} onChange={v => setF({ ...f, target: v, features: f.features.filter((x: string) => x !== v) })} placeholder="Choose a column" options={columns.map(c => ({ value: c, label: c }))} /></div>}
          {columns.length > 0 && <div><div className="text-[12px] text-[#525252] mb-1.5">Features (inputs)</div>
            <div className="flex flex-wrap gap-1.5">{columns.filter(c => c !== f.target).map(c => {
              const on = f.features.includes(c);
              return <button key={c} type="button" aria-pressed={on} onClick={() => setF({ ...f, features: on ? f.features.filter((x: string) => x !== c) : [...f.features, c] })}
                className={`h-8 px-3 text-[13px] font-mono border ${on ? 'bg-[#0f62fe] text-white border-[#0f62fe]' : 'bg-white border-[#c6c6c6] hover:bg-[#e8e8e8]'}`}>{c}</button>;
            })}</div><FieldError>{said('features')}</FieldError></div>}
          {ds && prep?.steps?.length > 0 && <div><div className="text-[12px] text-[#525252] mb-1.5">Preparation (part of the model)</div>
            <StepList steps={prep.steps.map((s: any) => ({ label: opLabel(s.op), text: describeStep(s) }))} /></div>}
        </div>
      </Panel>
      <Panel title="Model">
        <div><div className="text-[12px] text-[#525252] mb-1.5">Algorithm</div><Dropdown label="Algorithm" value={f.algorithm} onChange={v => { train.reset(); setF({ ...f, algorithm: v }); }} placeholder="Choose an algorithm"
          options={(cat?.algorithms || []).map((a: any) => ({ value: a.id, label: a.label, hint: a.task }))} /></div>
        <details className="mt-4" open={more || folded} onToggle={e => setMore(e.currentTarget.open)}>
          <summary className="h-8 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">More options</summary>
          <div className="pt-2 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
              <div><div className="text-[12px] text-[#525252] mb-1.5">Scaling</div><Dropdown label="Scaling" value={f.scaler} onChange={v => setF({ ...f, scaler: v })}
                options={[{ value: 'standard', label: 'Standard' }, { value: 'minmax', label: 'Min-Max' }, { value: 'robust', label: 'Robust' }, { value: 'center', label: 'Centering only' }, { value: 'none', label: 'None' }]} /></div>
              {!clustering && <div><Input id="tr-test" label={`Test share (${limit.min}–${limit.max})`} mono value={f.testSize} onChange={(v: string) => setF({ ...f, testSize: v })} /><FieldError>{said('testSize')}</FieldError></div>}
              {algo && Object.entries(algo.params).map(([k, p]: any) => (
                <div key={k}><Input id={`tr-p-${k}`} label={`${k} (${p.type})`} mono value={String(f.params[k] ?? '')} onChange={(v: string) => setF({ ...f, params: { ...f.params, [k]: v } })} /><FieldError>{said(`params.${k}`)}</FieldError></div>
              ))}
            </div>
            {algo && Object.keys(algo.params).length > 0 && algo.task !== 'clustering' && <>
              <div><TextArea id="tr-search" label={`Values to try (optional), e.g. { "${Object.keys(algo.params)[0]}": [${sampleValues(Object.values(algo.params)[0])}] }`} rows={3} value={f.search} onChange={(v: string) => setF({ ...f, search: v })} /><FieldError>{said('search')}</FieldError></div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                <div><div className="text-[12px] text-[#525252] mb-1.5">Settings search</div><Dropdown id="tr-search-type" label="Settings search" value={f.searchType} onChange={v => setF({ ...f, searchType: v })}
                  options={[{ value: 'grid', label: 'Grid', hint: 'every combination' }, { value: 'random', label: 'Random', hint: 'a number of rounds' }]} /></div>
                {f.searchType === 'random' && <div><Input id="tr-rounds" label="Rounds" mono value={f.rounds} onChange={(v: string) => setF({ ...f, rounds: v })} /><FieldError>{said('search.iterations')}</FieldError></div>}
              </div>
            </>}
          </div>
        </details>
      </Panel>
    </ReadOnly>
  );
}

const reasons = (b: string[]) => b.join('; ');

function VersionsTab({ model, versions, projectId, sel, onSelect }: { model: any; versions: any[]; projectId: string; sel?: any; onSelect: (id: string) => void }) {
  const qc = useQueryClient(); const can = useModelRights();
  const [signing, setSigning] = useState<any>(null); const [note, setNote] = useState('');
  const gate0 = model.config?.gate;
  const [gate, setGate] = useState({ metric: gate0?.metric || '', min: gate0?.min !== undefined ? String(gate0.min) : '' });
  const inv = () => { qc.invalidateQueries({ queryKey: ['model-versions', model.id] }); qc.invalidateQueries({ queryKey: ['model', model.id] }); afterGoLive(qc, projectId); };
  const saveGate = useMutation({ mutationFn: () => api.put(`/models/${model.id}/gate`, { metric: gate.metric || undefined, min: gate.min === '' ? null : Number(gate.min) }), onSuccess: inv });
  const publish = useMutation({ meta: { silent: true }, mutationFn: (vid: string) => api.post(`/models/versions/${vid}/publish`), onSuccess: inv });
  const signOff = useMutation({ meta: { silent: true }, mutationFn: () => api.post(`/platform/models/versions/${signing!.id}/signoff`, { note: note.trim() || undefined }), onSuccess: () => { setSigning(null); inv(); } });
  // the API says for each version whether this person can sign it off and why they cannot publish it (an empty list: they can);
  // only a button that works shows, the reasons stand with the version
  const mayPublish = can('models', publishModelAct(usePerms()));
  const openReport = async (vid: string) => {
    const token = localStorage.getItem('xrules_token');
    const tenant = JSON.parse(localStorage.getItem('xrules-auth') || '{}')?.state?.workspace?.slug;
    const r = await fetch(`${BASE}/models/versions/${vid}/report.html`, { headers: { Authorization: `Bearer ${token}`, ...(tenant ? { 'X-Tenant': tenant } : {}) } });
    const w = window.open('', '_blank'); if (w) { w.document.write(await r.text()); w.document.close(); }
  };
  return (
    <div className="space-y-4">
      {publish.error && <Notice kind="error">{(publish.error as any).message}</Notice>}
      <Table head={['Version', 'State', 'Quality', 'Trained', 'Signed off', '']} empty={versions.length ? null : <Empty>No versions yet</Empty>}>
        {versions.map(v => {
          const m = v.report?.metrics; const h = HEADLINE[v.report?.task]; const waits = ['ready', 'retired'].includes(v.status); const blocks: string[] = v.publishBlocks || [];
          const before = versions.find((x: any) => x.version < v.version && x.report)?.report?.metrics;
          return (
            <tr key={v.id} aria-current={sel?.id === v.id ? 'true' : undefined} className="cursor-pointer hover:bg-[#f4f4f4]" onClick={() => onSelect(v.id)}>
              <Td className="!whitespace-normal py-1.5"><button type="button" className="text-[#0f62fe] hover:underline">v{v.version}</button>
                <div className={small}>{v.config.kind ? `Imported from ${v.config.fileName}` : [v.config.algorithm, v.config.dataset].filter(Boolean).join(' on ')}</div></Td>
              <Td className="py-1.5"><Tag tone={STATUS_TONE[v.status]}>{stateWord(v.status)}</Tag>
                {v.review && <Link className="block text-[12px] text-[#0f62fe] hover:underline" href={`/p/${projectId}/approvals?review=${v.review.id}`} onClick={e => e.stopPropagation()}>{v.review.waitsFor === 'signoff' ? 'Waiting for Model Validation' : 'Waiting for approval'}</Link>}
                {v.sentBack && <div className="text-[12px] text-[#a2191f]">Sent back</div>}</Td>
              <Td className="!whitespace-normal py-1.5">{m && h && m[h] !== undefined ? <>{h} {fmt(m[h])}<div className={small}>{healthOf({ metrics: m, previous: before }).text}</div></> : '—'}</Td>
              <Td>{fmtTime(v.trainedAt)}</Td>
              <Td className="py-1.5">{v.signOff ? <>{v.signOff.by}<div className={small}>{fmtTime(v.signOff.at)}</div></> : '—'}</Td>
              <Td className="text-right whitespace-nowrap">{v.maySignOff && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e0e0e0]" onClick={e => { e.stopPropagation(); setNote(''); signOff.reset(); setSigning(v); }}>Sign off</button>}
                {waits && !blocks.length && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e0e0e0] disabled:text-[#8d8d8d]" disabled={publish.isPending} onClick={e => { e.stopPropagation(); publish.mutate(v.id); }}>Publish</button>}</Td>
            </tr>
          );
        })}
      </Table>
      {sel && <Panel title={`Version ${sel.version}`} actions={sel.report ? <Btn kind="tertiary" onClick={() => openReport(sel.id)}>Open report</Btn> : undefined}>
        {sel.status === 'training' && <div className="text-[14px] text-[#525252]">Training</div>}
        {sel.status === 'failed' && <Notice kind="error">{sel.error}</Notice>}
        {['ready', 'retired'].includes(sel.status) && mayPublish && !!sel.publishBlocks?.length && <div className="mb-4"><Notice>Cannot be published yet: {reasons(sel.publishBlocks)}</Notice></div>}
        {!mayPublish && sel.sendBlock && <div className="mb-4"><Notice>Cannot be sent for approval yet: {sel.sendBlock}</Notice></div>}
        {sel.sentBack && <div className="mb-4"><Notice kind="warning">Sent back{sel.sentBack.by ? ` by ${sel.sentBack.by}` : ''}{sel.sentBack.note ? `: ${sel.sentBack.note}` : ''}</Notice></div>}
        {sel.signOff?.note && <div className="mb-4 text-[14px]">{sel.signOff.note}<div className="text-[12px] text-[#525252]">{sel.signOff.by}</div></div>}
        {sel.report && !sel.config?.kind && <Evaluation r={sel.report} />}
        {sel.config?.kind && <ModelFacts r={sel.report} />}
      </Panel>}
      {sel && ['published', 'retired'].includes(sel.status) && <CallPanel version={sel} projectId={projectId} />}
      <details className="panel-box px-4 py-2">
        <summary className="min-h-8 flex items-center cursor-pointer text-[14px] text-[#0f62fe]">Evaluation gate · {gate0 ? `${gate0.metric} at least ${gate0.min} to publish` : 'none, any trained version can be published'}</summary>
        <ReadOnly when={!can('models')} className="pt-2 pb-2 max-w-[760px] grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-4 items-end">
          <div><div className="text-[12px] text-[#525252] mb-1.5">Metric</div><Dropdown label="Metric" value={gate.metric} onChange={v => setGate({ ...gate, metric: v })} placeholder="Headline metric"
            options={['f1', 'accuracy', 'precision', 'recall', 'auc', 'r2', 'mae', 'rmse', 'silhouette'].map(x => ({ value: x, label: x }))} /></div>
          <Input id="gate-min" label="Minimum to publish" mono value={gate.min} onChange={(v: string) => setGate({ ...gate, min: v })} placeholder="0.8" />
          {can('models') && <Btn kind="tertiary" onClick={() => saveGate.mutate()} disabled={saveGate.isPending}>Save gate</Btn>}
        </ReadOnly>
      </details>
      {signing && <Modal title={`Sign off version ${signing.version}`} onClose={() => setSigning(null)} onSubmit={() => signOff.mutate()} submitLabel={signOff.isPending ? 'Signing off' : 'Sign off'} submitDisabled={signOff.isPending} error={signOff.error ? String((signOff.error as any).message) : null}>
        <TextArea id="mv-note" label="Note" mono={false} rows={4} value={note} onChange={setNote} />
      </Modal>}
    </div>
  );
}

/** How another system calls this version: address, key, and a request with the answer it gives. */
function CallPanel({ version, projectId }: { version: any; projectId: string }) {
  const { data: a, error } = useQuery({ queryKey: ['model-version-api', version.id, version.status], queryFn: () => api.get<any>(`/models/versions/${version.id}/api`), retry: false });
  if (error) return <Panel title="Call from another system"><Notice kind="error">{(error as any).message}</Notice></Panel>;
  if (!a?.path) return null;
  const pinned = `${callUrl(a.path)}?v=${a.version}`; const url = a.live ? callUrl(a.path) : pinned;
  const request = JSON.stringify(a.request, null, 2); const response = a.response ? JSON.stringify(a.response, null, 2) : null;
  const curl = `curl -X POST '${url}' \\\n  -H 'X-API-Key: YOUR_KEY' \\\n  -H 'Content-Type: application/json' \\\n  -d '${JSON.stringify(a.request).replace(/'/g, `'\\''`)}'`;
  const box = (title: string, text: string) => (
    <div className="min-w-0"><div className="h-8 flex items-center justify-between text-[12px] text-[#525252]"><span>{title}</span><CopyButton value={text} label="Copy" /></div>
      <pre className="bg-[#f4f4f4] px-3 py-2 text-[13px] font-mono overflow-auto max-h-80">{text}</pre></div>
  );
  const field = (label: string, value: React.ReactNode) => <div className="grid grid-cols-1 md:grid-cols-[180px_1fr] gap-x-4 gap-y-1 items-center"><div className="text-[14px] text-[#525252]">{label}</div><div className="min-w-0 text-[14px]">{value}</div></div>;
  return (
    <Panel title={`Call from another system · version ${a.version}`}>
      <div className="space-y-3">
        {a.live && field('Published version', <UrlCopy url={url} />)}
        {field('This version only', <UrlCopy url={pinned} />)}
        {field('Authentication', <>Header <span className="font-mono text-[13px]">X-API-Key</span> · <Link className="text-[#0f62fe] hover:underline" href={`/p/${projectId}/integrations/api-keys`}>API key</Link> with the Execute scope, not limited to chosen APIs</>)}
        {field('Inputs', <span className="font-mono text-[13px] break-words">{a.inputs.map((i: any) => i.type ? `${i.name} (${i.type})` : i.name).join(', ')}</span>)}
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">{box('Request', request)}{response && box('Response', response)}</div>
        {box('cURL', curl)}
      </div>
    </Panel>
  );
}

function Evaluation({ r }: { r: any }) {
  return (
    <div className="space-y-4">
      <dl className="m-0 flex flex-wrap gap-x-8 gap-y-3">{Object.entries(r.metrics || {}).map(([k, v]) => <div key={k}><dt className="text-[12px] text-[#525252]">{k}</dt><dd className="m-0 text-[14px] font-mono">{fmt(v)}</dd></div>)}</dl>
      <div className="text-[13px] text-[#525252]">{r.rows} rows{r.split ? ` · ${r.split.train} train / ${r.split.test} test` : ''}{r.removedRows ? ` · ${r.removedRows} outlier row${r.removedRows === 1 ? '' : 's'} left out of training` : ''} · scaling {r.scaler} · {Object.entries(r.params || {}).map(([k, v]) => `${k}=${v}`).join(', ') || 'default settings'}{r.search ? ` · ${r.search.type} search tried ${r.search.tried}, best ${JSON.stringify(r.search.best)}` : ''}</div>
      {r.preparation?.length > 0 && <div>
        <div className="text-[14px] font-semibold mb-2">Preparation</div>
        <StepList steps={r.preparation} />
      </div>}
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
      {r.clusters && <div>
        <div className="text-[14px] font-semibold mb-2">Clusters</div>
        <Facts rows={r.clusters.map((c: any) => [`Cluster ${c.cluster}`, `${c.size} rows`])} />
      </div>}
    </div>
  );
}

/** Names and values under each other, inside a panel. */
function Facts({ rows }: { rows: [string, any][] }) {
  return <dl className="m-0 grid grid-cols-[minmax(120px,220px)_1fr] gap-x-4 gap-y-2 text-[14px]">{rows.map(([k, v]) => <Fragment key={k}><dt className="text-[#525252]">{k}</dt><dd className="m-0 min-w-0 break-words">{String(v)}</dd></Fragment>)}</dl>;
}

function TryTab({ versions, slot }: { versions: any[]; slot: Slot }) {
  const usable = versions.filter(v => ['published', 'ready', 'retired'].includes(v.status));
  const [vid, setVid] = useState(usable.find(v => v.status === 'published')?.id || usable[0]?.id || '');
  const v = versions.find(x => x.id === vid);
  // a row the model takes, with typical values from its training data
  const { data: a } = useQuery({ queryKey: ['model-version-api', vid, v?.status], queryFn: () => api.get<any>(`/models/versions/${vid}/api`), enabled: !!vid, retry: false });
  const example = a ? JSON.stringify(a.request.rows, null, 2) : '[]';
  const [rows, setRows] = useState(example);
  useEffect(() => setRows(example), [vid, example]);
  const run = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>(`/models/versions/${vid}/predict`, { rows: JSON.parse(rows) }) });
  if (!usable.length) return <Empty boxed>No version to test yet</Empty>;
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
      <HeadButton slot={slot} onClick={() => run.mutate()} disabled={run.isPending}>Predict</HeadButton>
      <Panel title="Input rows">
        <div className="max-w-64 mb-3"><Dropdown label="Version" value={vid} onChange={setVid} options={usable.map(x => ({ value: x.id, label: `v${x.version}`, hint: stateWord(x.status) }))} /></div>
        <TextArea id="try-rows" label="Rows (JSON)" rows={10} value={rows} onChange={setRows} />
        <div className="mt-3"><DropZone accept=".json,.csv" label="Or drop a JSON or CSV file of rows here" onFile={async f => { const t = await f.text(); setRows(f.name.toLowerCase().endsWith('.csv') ? JSON.stringify(csvRows(t), null, 2) : t); }} /></div>
      </Panel>
      <Section title="Result">
        {!run.data && !run.error && <Empty boxed>No prediction yet</Empty>}
        {run.error && <Notice kind="error">{(run.error as any).message}</Notice>}
        {run.data && run.data.results.length > 1 && <Distribution results={run.data.results} />}
        {run.data && (() => {
          // extra outputs, leaving out one that only repeats the prediction (a regression's "predicted" field)
          const rs: any[] = run.data.results; const keys = Object.keys(rs[0]?.outputs || {}).filter(k => !rs.every(r => String(r.outputs?.[k]) === String(r.prediction)));
          return <Table head={['Row', 'Prediction', 'Probability', ...keys]}>{rs.map((r: any, i: number) => <tr key={i}><Td>Row {i + 1}</Td><Td mono>{String(r.prediction)}</Td><Td mono>{r.probability !== undefined ? fmt(r.probability) : '—'}</Td>{keys.map(k => <Td key={k} mono>{fmt(r.outputs?.[k])}</Td>)}</tr>)}</Table>;
        })()}
      </Section>
    </div>
  );
}

const csvRows = (t: string) => { const [h, ...ls] = t.trim().split(/\r?\n/).map(l => l.split(',').map(x => x.trim().replace(/^"|"$/g, '')));
  return ls.map(l => Object.fromEntries(h.map((k, i) => [k, l[i] !== '' && !isNaN(Number(l[i])) ? Number(l[i]) : l[i]]))); };

function ImportTab({ model, slot, onDone }: { model: any; slot: Slot; onDone: () => void }) {
  const qc = useQueryClient(); const can = useModelRights();
  const [file, setFile] = useState<File | null>(null);
  const imp = useMutation({ meta: { silent: true },
    mutationFn: async () => api.post(`/models/${model.id}/import`, { fileName: file!.name, contentBase64: await fileToBase64(file!) }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['model-versions', model.id] }); qc.invalidateQueries({ queryKey: ['model', model.id] }); setFile(null); onDone(); } });
  if (!can('models')) return <Empty boxed>You can view this model but not import versions</Empty>;
  return (
    <Panel title="Import a model file" className="max-w-[760px]">
      <HeadButton slot={slot} why={file ? '' : 'Choose a file'} onClick={() => imp.mutate()} disabled={!file || imp.isPending}>Import as a new version</HeadButton>
      <DropZone accept=".pmml,.xml,.pkl,.pickle,.joblib" label={file ? `${file.name} · ${(file.size / 1024).toFixed(1)} KB` : 'Drop a PMML file (.pmml / .xml) or a scikit-learn pickle (.pkl / .joblib) here, or click to choose'} onFile={setFile} />
      {imp.error && <div className="mt-3"><Notice kind="error">{(imp.error as any).message}</Notice></div>}
    </Panel>
  );
}

function ModelFacts({ r }: { r: any }) {
  const rows: [string, any][] = [['File type', r.kind === 'pmml' ? `PMML ${r.pmmlVersion || ''}` : 'scikit-learn pickle'], ['Model', r.modelType], ['Purpose', r.function], ['Algorithm', r.algorithm],
    ['Made with', r.application], ['Made on', r.timestamp], ['Probability link', r.normalization], ['Size', r.bytes ? `${(r.bytes / 1024).toFixed(1)} KB` : null], ['Fingerprint (SHA-256)', r.sha256?.slice(0, 16)], ['Imported by', r.importedBy]];
  return <Facts rows={rows.filter(([, v]) => v)} />;
}

function IoTab({ model, versions }: { model: any; versions: any[] }) {
  const qc = useQueryClient(); const can = useModelRights();
  const v = versions.find(x => x.status === 'published') || versions[0];
  const [map, setMap] = useState<Record<string, string>>(model.config?.inputMap || {});
  const save = useMutation({ mutationFn: () => api.post<any>(`/models/${model.id}/input-map`, { inputMap: map }), onSuccess: () => qc.invalidateQueries({ queryKey: ['model', model.id] }) });
  if (!v?.report) return <Empty boxed>Import a model file first</Empty>;
  const r = v.report; const terms: Record<string, number> = Object.fromEntries((r.coefficients?.[0]?.terms || []).map((t: any) => [t.input, t.weight]));
  return (
    <div className="space-y-8">
      <Section title={`Inputs the model needs · v${v.version}`} actions={can('models') ? <Btn kind="tertiary" onClick={() => save.mutate()} disabled={save.isPending}>Save names</Btn> : undefined}>
        <Table head={['Model input', 'Type', { label: 'Weight', right: true }, 'Taken from (data or input field)', 'If empty']}>
          {(r.inputs || []).map((i: any) => <tr key={i.name}><Td mono>{i.name}</Td><Td>{i.type === 'double' || i.type === 'float' || i.type === 'integer' ? 'Number' : i.type ? i.type[0].toUpperCase() + i.type.slice(1) : 'Text'}</Td>
            <Td className="text-right">{terms[i.name] !== undefined ? fmt(terms[i.name]) : '—'}</Td>
            <Td><input aria-label={`Taken from, ${i.name}`} className="h-8 w-full min-w-[200px] px-2 border-b border-[#8d8d8d] bg-[#f4f4f4] font-mono text-[13px]" value={map[i.name] || ''} placeholder={i.name} disabled={!can('models')} onChange={e => setMap({ ...map, [i.name]: e.target.value })} /></Td>
            <Td>{i.missing ?? 'required'}</Td></tr>)}
        </Table>
        {save.error && <div className="mt-3"><Notice kind="error">{(save.error as any).message}</Notice></div>}
        {save.data?.waiting && <div className="mt-3"><Notice>The new names wait for approval; callers keep the ones from before until then</Notice></div>}
      </Section>
      <Section title="What the model returns">
        <Table head={['Output', 'Meaning']}>
          {(r.outputs || []).filter((o: any) => o.feature === 'probability').map((o: any) => <tr key={o.name}><Td mono>{o.feature === 'probability' ? `probability_${o.value}` : 'prediction'}</Td>
            <Td>{o.feature === 'probability' ? `Chance that ${r.target?.name || 'the target'} is ${o.value} (0 to 1)` : `Predicted ${r.target?.name || 'value'}`}</Td></tr>)}
          {/* one prediction row, whatever the file lists as predicted outputs (a regression lists it again) */}
          <tr><Td mono>prediction</Td><Td>{r.function === 'classification' ? `The most likely ${r.target?.name || 'class'} (${(r.target?.values || []).join(' or ')})` : `Predicted ${r.target?.name || 'value'}`}</Td></tr>
        </Table>
        {r.coefficients?.[0] && <div className="mt-3 text-[13px] text-[#525252] font-mono">starting value {fmt(r.coefficients[0].intercept)}{r.normalization && r.normalization !== 'none' ? ` · ${r.normalization} link` : ''}</div>}
      </Section>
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
