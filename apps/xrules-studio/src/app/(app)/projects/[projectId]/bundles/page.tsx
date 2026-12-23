'use client';
// Export / Import: the project's configuration as one versioned bundle (a zip of readable YAML, folder per kind,
// file per object — fits a Git repository — or one JSON file). Export and Import stand side by side; a chosen file shows what
// it would change before anything is written. Publishing the same to a table of a database is rarer and folded.
import { useState } from 'react';
import { useParams } from 'next/navigation';
import { ChevronRight } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, downloadFile, releasesApi } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { PageHead, Panel, Btn, DropZone, Input, Notice, Table, Td, fileToBase64, fmtTime } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { Empty } from '@/components/ui/frame';
import { useCan, useEnvironment, usePerms } from '@/lib/perms';
import { leavable, rowKey, toImport, whyNot, type ImportRow } from '@/lib/bundle-import';

const KIND_LABEL: Record<string, string> = { words: 'Data', valueSets: 'Lists of values', reasonCodes: 'Reason codes', productSettings: 'Product settings', topics: 'Products', rules: 'Rules', flows: 'Flows', apis: 'REST APIs', testCases: 'Test cases', connections: 'Connections' };
const PARTS = [
  { value: '', label: 'Everything' }, { value: 'decisions', label: 'Products and rules' }, { value: 'data', label: 'Data' },
  { value: 'integration', label: 'Integration' }, { value: 'testing', label: 'Test cases' },
];
const CHANGE: Record<string, string> = { added: 'New', changed: 'Changed', conflict: 'Conflict', unchanged: 'Same', 'not imported': 'Not imported' };

const cell = '!whitespace-normal break-words py-2 leading-5'; const fold = 'h-8 flex items-center gap-2 cursor-pointer text-[14px] text-[#0f62fe]';
const label = (t: string) => <div className="text-[12px] text-[#525252] mb-1.5">{t}</div>;

/** What an import leaves as it is here: live settings, and APIs that answer callers. Said before it and after it. */
function Stays({ of }: { of: any }) {
  const rows = [
    ...((of?.keptLive || []) as any[]).map(k => `Live setting ${k.name} for ${k.product} stays ${k.value === null || k.value === undefined ? 'empty' : typeof k.value === 'object' ? JSON.stringify(k.value) : k.value}`),
    ...((of?.keptTunable || []) as string[]).map(n => `${n} stays a live setting`),
    ...((of?.keptApis || []) as any[]).map(a => `API ${a.key}: ${(a.kept || []).join(', ')}`),
  ];
  if (!rows.length) return null;
  return <div className="mt-2 text-[#161616]"><div className="font-semibold">Stays as it is</div><ul className="m-0 p-0 list-none text-[13px]">{rows.map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul></div>;
}

export default function BundlesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const perms = usePerms(); const can = useCan({ projectId }); const env = useEnvironment(); const qc = useQueryClient();
  const [scope, setScope] = useState('project');
  const [product, setProduct] = useState('');
  const [release, setRelease] = useState('');
  const [parts, setParts] = useState('');
  const [format, setFormat] = useState('zip');
  const [err, setErr] = useState<string | null>(null);
  const [upload, setUpload] = useState<{ name: string; body: any } | null>(null);
  // the rows this import leaves out
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [done, setDone] = useState<{ text: string; of: any } | null>(null);

  const { data: live } = useQuery({ queryKey: ['live-params', projectId], queryFn: () => api.get<any>(`/platform/live-params?project_id=${projectId}`) });
  const { data: releases = [] } = useQuery({ queryKey: ['releases', projectId], queryFn: () => releasesApi.list(projectId) });

  const { data: conns = [] } = useQuery(namesOf('connection', projectId));
  const [pubConn, setPubConn] = useState('');
  const [pubTable, setPubTable] = useState('');
  const publish = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/ops/publish', {
    projectId, connection: pubConn, table: pubTable, releaseId: scope === 'release' ? release : undefined, product: scope === 'product' ? product : undefined, parts: parts || undefined }) });

  const exportNow = () => {
    setErr(null);
    const q = new URLSearchParams({ format });
    if (scope === 'release') q.set('release_id', release); else q.set('project_id', projectId);
    if (scope === 'product') q.set('product', product);
    if (parts) q.set('parts', parts);
    downloadFile(`/platform/ops/export?${q}`, `bundle.${format}`).catch(e => setErr(e.message));
  };

  const preview = useMutation({ meta: { silent: true }, mutationFn: (body: any) => api.post<any>('/platform/ops/preview', { projectId, ...body }), onSuccess: (p: any) => setKeep(new Set(p.rows.filter((r: any) => r.change === 'conflict' && leavable(r)).map(rowKey))) });
  const apply = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/ops/import', { projectId, ...upload!.body, skip: Array.from(keep) }),
    onSuccess: (r: any) => { setDone({ text: `Imported ${r.applied.length} object${r.applied.length === 1 ? '' : 's'} as drafts`, of: r }); setUpload(null); preview.reset(); qc.invalidateQueries(); } });

  const onFile = async (f: File) => {
    setDone(null); setErr(null);
    try {
      const body = /\.zip$/i.test(f.name) ? { zip: await fileToBase64(f) } : /\.ya?ml$/i.test(f.name) ? { bundle: await f.text() } : { bundle: JSON.parse(await f.text()) };
      setUpload({ name: f.name, body }); preview.mutate(body);
    } catch (e: any) { setErr(`${f.name}: ${e.message}`); }
  };

  const p = preview.data;
  const shown = (p?.rows || []).filter((r: any) => r.change !== 'unchanged' || r.note);
  const canExport = perms.capabilities?.export_data !== false;
  const canImport = (perms.admin || can('release', 'release') || (['products', 'shared_rules', 'data', 'integration'] as const).some(a => can(a))) && !env.production;

  const writes = toImport(shown, keep).length;
  const missing = scope === 'product' && !product ? 'Choose a product first' : scope === 'release' && !release ? 'Choose a release first' : ''; const chosen = !missing;
  const what = <>
    <div>{label('What')}<Dropdown label="What" value={scope} onChange={setScope} options={[{ value: 'project', label: 'This project' }, { value: 'product', label: 'One product' }, { value: 'release', label: 'A release' }]} /></div>
    {scope === 'product' && <div>{label('Product')}<Dropdown label="Product" value={product} onChange={setProduct} options={(live?.products || []).map((x: string) => ({ value: x, label: x }))} /></div>}
    {scope === 'release' && <div>{label('Release')}<Dropdown label="Release" value={release} onChange={setRelease} options={(releases as any[]).filter(r => r.manifest?.full).map(r => ({ value: r.id, label: `${r.name} · ${fmtTime(r.createdAt)}` }))} /></div>}
  </>;

  return (
    <div className="page-pad">
      <PageHead title="Export / Import" />
      {err && <div className="mb-4"><Notice kind="error">{err}</Notice></div>}
      {done && <div className="mb-4"><Notice kind="success">{done.text}<Stays of={done.of} /></Notice></div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 items-start">
        {canExport && <Panel title={<h2>Export</h2>}>
          <div className="space-y-4">
            {what}
            <details className="group"><summary className={fold}><ChevronRight aria-hidden className="h-4 w-4 group-open:rotate-90" />More options</summary>
              <div className="mt-3 space-y-4">
                <div>{label('Parts')}<Dropdown label="Parts" value={parts} onChange={setParts} options={PARTS} /></div>
                <div>{label('Format')}<Dropdown label="Format" value={format} onChange={setFormat} options={[{ value: 'zip', label: 'YAML files (zip)' }, { value: 'json', label: 'One JSON file' }]} /></div>
              </div></details>
            <div className="flex items-center gap-3"><Btn kind={upload ? 'tertiary' : 'primary'} onClick={exportNow} disabled={!chosen}>Export</Btn>{!chosen && <span className="text-[13px] text-[#525252]">{missing}</span>}</div>
          </div>
        </Panel>}

        {(canImport || env.production) && <Panel title={<h2>Import</h2>}>
          {!canImport ? <Empty>Production is read-only here, import on the server before it</Empty>
            : upload ? <div className="flex flex-wrap items-center gap-3 text-[14px]"><span className="flex-1 min-w-[160px] break-words">{upload.name}</span><Btn kind="tertiary" onClick={() => { setUpload(null); preview.reset(); }}>Another file</Btn></div>
            : <DropZone onFile={onFile} accept=".zip,.json,.yaml,.yml" label="Drop a bundle (.zip, .json or .yaml) here or click to see what it would change" />}
          {upload && preview.isPending && <div className="mt-4 text-[14px] text-[#525252]" role="status">Reading what would change</div>}
          {preview.error && <div className="mt-4"><Notice kind="error">{String((preview.error as any).message)}</Notice></div>}
        </Panel>}
      </div>

      {canImport && upload && p && (
        <Panel className="mt-4" title={<h2>What would change</h2>} actions={<>
          <Btn kind="secondary" onClick={() => { setUpload(null); preview.reset(); }}>Cancel</Btn>
          <Btn onClick={() => apply.mutate()} disabled={apply.isPending || !writes}>{apply.isPending ? 'Importing' : writes ? `Import ${writes} as drafts` : 'Import as drafts'}</Btn></>}>
          {apply.error && <div className="mb-4"><Notice kind="error">{String((apply.error as any).message)}</Notice></div>}
          <div className="text-[14px]">
            From {p.source?.project || 'unknown'}{p.source?.environment ? ` (${p.source.environment})` : ''}{p.source?.release ? ` · release ${p.source.release}` : ''} · exported {fmtTime(p.exportedAt)}
            <div className="mt-1 text-[#525252]">{p.summary.added} new · {p.summary.changed} changed · {p.summary.conflict} conflicts · {p.summary.unchanged} the same{p.summary.notImported ? ` · ${p.summary.notImported} not imported` : ''}{!writes && '. Nothing is left to import'}</div>
            {p.leftOut > 0 && <div className="mt-2 text-[#da1e28]">This file is not complete: {p.leftOut} shared rule{p.leftOut === 1 ? '' : 's'} left out, as the person who exported it cannot view {p.leftOut === 1 ? 'it' : 'them'}</div>}
            <Stays of={p} />
            {(p.envValues || []).length > 0 && <div className="mt-4">
              <div className="text-[14px] font-semibold mb-1">Values per environment</div>
              <Table search={false} head={[{ label: 'Value', width: '28%' }, { label: 'Environment', width: '20%' }, { label: 'In the package', width: '26%' }, { label: 'Here now', width: '26%' }]}>
                {(p.envValues as any[]).flatMap((e: any) => e.values.map((v: any) => <tr key={e.environment + v.key}><Td className={cell}>{v.key}</Td><Td className={cell}>{e.environment}{e.existsHere ? '' : ' (not here)'}</Td><Td className={cell}>{JSON.stringify(v.incoming)}</Td><Td className={`${cell} ${JSON.stringify(v.here) !== JSON.stringify(v.incoming) ? 'text-[#8a3800]' : ''}`}>{v.here === null ? '—' : JSON.stringify(v.here)}</Td></tr>))}
              </Table>
            </div>}
          </div>
          {shown.length > 0 && <div className="mt-4">
            <Table search={false} head={[{ label: 'Name', width: '42%' }, 'Change', { label: 'Leave out', width: '110px' }]}>
              {shown.map((r: any) => { const k = rowKey(r as ImportRow); const can = leavable(r); const why = whyNot(r); return (
                <tr key={k}>
                  <Td className={cell}>{r.key}<div className="text-[12.5px] text-[#525252]">{KIND_LABEL[r.kind] || r.kind}</div></Td>
                  <Td className={`!whitespace-normal break-words py-2 ${r.change === 'conflict' ? 'text-[#da1e28]' : r.change === 'added' ? 'text-[#198038]' : ''}`}>{CHANGE[r.change]}{r.fields?.length ? `: ${r.fields.join(', ')}` : ''}{why ? <div className="text-[13px] text-[#da1e28] break-words">{why}</div> : r.note ? <div className="text-[12px] text-[#525252]">{r.note}</div> : null}</Td>
                  <Td>{can && <input type="checkbox" aria-label={`Leave out ${r.key}`} checked={keep.has(k)} onChange={e => { const n = new Set(keep); e.target.checked ? n.add(k) : n.delete(k); setKeep(n); }} />}</Td>
                </tr>); })}
            </Table></div>}
        </Panel>)}

      {(perms.admin || can('integration') || can('release', 'release')) && (
        <details className="group mt-4" open={!!(publish.error || publish.data) || undefined}><summary className={fold}><ChevronRight aria-hidden className="h-4 w-4 group-open:rotate-90" />Publish to a database</summary>
          <Panel className="mt-2 max-w-[760px]">
            <div className="space-y-4">
              {canExport ? <p className="text-[14px]">Publishes what is chosen under Export: {scope === 'product' ? product || 'one product' : scope === 'release' ? (releases as any[]).find(r => r.id === release)?.name || 'a release' : 'this project'}{parts ? `, ${PARTS.find(x => x.value === parts)?.label.toLowerCase()} only` : ''}</p> : what}
              <div>{label('Connection')}<Dropdown label="Connection" value={pubConn} onChange={setPubConn} options={(conns as any[]).map((c: any) => ({ value: c.slug, label: c.name, hint: c.type }))} /></div>
              <Input id="pub-table" label="Table" mono value={pubTable} onChange={setPubTable} placeholder="demo.rule_bundles" />
              <div className="flex items-center gap-3"><Btn kind="tertiary" onClick={() => publish.mutate()} disabled={!pubConn || !pubTable || publish.isPending || !chosen}>{publish.isPending ? 'Publishing' : 'Publish'}</Btn>{!chosen && <span className="text-[13px] text-[#525252]">{missing}</span>}</div>
              {publish.error && <Notice kind="error">{String((publish.error as any).message)}</Notice>}
              {publish.data && <div className="text-[14px] break-words">Published version <span className="font-semibold">{publish.data.version}</span> to {publish.data.table} · checksum <span className="font-mono text-[13px]">{String(publish.data.checksum).slice(0, 16)}</span> · {Object.entries(publish.data.objectCounts || {}).map(([k, n]) => `${n} ${(KIND_LABEL[k] || k).toLowerCase()}`).join(', ')}</div>}
            </div>
          </Panel></details>)}
    </div>
  );
}
