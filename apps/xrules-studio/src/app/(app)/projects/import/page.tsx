'use client';
// Import rules: an Excel workbook of decision tables, a DMN file or the export of another engine. The file is read as soon as it
// is dropped; what was read is checked, the project is made, and the old test cases are run against it. Also exports a product as DMN 1.3.
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Btn, Notice, Tag, Table, Td, Tabs, Input, Panel, DropZone, fileToBase64, pct } from '@/components/pipeline/ui';
import { api } from '@/lib/api';
import { Empty } from '@/components/ui/frame';
import { TablesFound, type TableRead, type Told } from './TablesFound';

type Row = { source: string; kind: string; target: string; status: 'mapped' | 'partial' | 'unmapped'; note?: string };
type Preview = { importer: { key: string; name: string }; name: string; summary: any; report: Row[]; topics: { name: string; steps: { name: string; rules: { name: string; type: string }[] }[] }[]; reference: { name: string; rows: number }[]; tables?: TableRead[]; cases?: number };
type Imported = { projectId: string; topics: { topicId: string; name: string; rules: number }[]; summary: any };
type Compare = { cases: number; casesAllPass: number; checks: number; pass: number; ms: number; byField: Record<string, { pass: number; total: number }>; groups: Record<string, { cases: number; allPass: number; checks: number; pass: number }>; rows: { name: string; checks: number; pass: number; error?: string | null; diffs: { field: string; got: any; want: any }[] }[] };

const readText = (f: File) => new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result || '')); r.onerror = rej; r.readAsText(f); });
const show = (v: any) => (v === null || v === undefined || v === '' ? '—' : Array.isArray(v) ? v.join(':') : typeof v === 'object' ? JSON.stringify(v) : String(v));

export default function ImportPage() {
  const qc = useQueryClient();
  const { data: importers = [] } = useQuery({ queryKey: ['migrate-importers'], queryFn: () => api.get<any[]>('/migrate/importers') });
  const { data: ai } = useQuery({ queryKey: ['migrate-ai'], queryFn: () => api.get<{ connected: boolean; message?: string; model?: string }>('/migrate/ai') });
  const [file, setFile] = useState<{ name: string; base64: string; size: number } | null>(null);
  const [fieldMap, setFieldMap] = useState<{ name: string; map: any } | null>(null);
  const [name, setName] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState(''); const [told, setTold] = useState<Told>({});
  const [projectId, setProjectId] = useState<string | null>(null);
  useEffect(() => { const p = new URLSearchParams(window.location.search).get('project'); if (p) setProjectId(p); }, []);

  type Sent = { file: { name: string; base64: string }; map?: any; told: Told };
  const now = (o: Partial<Sent> = {}): Sent => ({ file: file!, map: fieldMap?.map, told, ...o });
  const body = (x: Sent) => ({ base64: x.file.base64, fileName: x.file.name, name: name.trim() || undefined, fieldMap: x.map || Object.keys(x.told).length ? { ...x.map, ...(Object.keys(x.told).length && { tables: x.told }) } : undefined });
  const preview = useMutation({ mutationFn: (x: Sent) => api.post<Preview>('/migrate/preview', body(x)), meta: { silent: true } });
  // What is on the page is what will be made: a change counts once the file was read with it. Only the last reading is listened to.
  const look = (x: Sent, then?: () => void) => { setErr(null); preview.mutate(x, { onSuccess: then }); };
  const wrong = err || (!projectId && preview.error ? preview.error.message || 'Could not read the file' : null);
  const dropped = useRef<File | null>(null);
  const takeFile = async (f: File) => {
    dropped.current = f; const x = { name: f.name, size: f.size, base64: await fileToBase64(f) }; if (dropped.current !== f) return;
    setP(undefined); setTold({}); setFilter(''); setFile(x); look(now({ file: x, told: {} }));
  };
  const takeMap = async (f: File) => {
    let map: any; try { map = JSON.parse(await readText(f)); } catch { setErr(`${f.name} is not a JSON field map`); return; }
    const keep = () => setFieldMap({ name: f.name, map }); if (file) look(now({ map }), keep); else { setErr(null); keep(); }
  };
  const create = useMutation({ mutationFn: () => api.post<Imported>('/migrate/import', body(now())), onSuccess: r => { setErr(null); setProjectId(r.projectId); qc.invalidateQueries({ queryKey: ['projects'] }); }, onError: (e: any) => setErr(e?.message || 'Import failed') });
  const { data: done } = useQuery({ queryKey: ['migrate-project', projectId], enabled: !!projectId, queryFn: () => api.get<{ projectId: string; topics: { id: string; name: string; migration: any; compare: Compare | null }[] }>(`/migrate/projects/${projectId}`) });

  // the last thing read stays on the page while the same file is read again
  const [p, setP] = useState<Preview | undefined>(); useEffect(() => { if (preview.data) setP(preview.data); }, [preview.data]);
  const rows = useMemo(() => (p?.report || done?.topics?.[0]?.migration?.report || []) as Row[], [p, done]);
  const sum = p?.summary || done?.topics?.[0]?.migration?.summary;
  // what was not read comes first; when everything was, there is nothing to look for
  const on = filter || (sum?.unmapped ? 'Unmapped' : sum?.partial ? 'Partial' : 'All');
  const shown = rows.filter(r => on === 'All' || r.status === on.toLowerCase());

  return (
    <PageContent>
      <PageHead title="Import rules" primary={!projectId && <Btn disabled={!p || !p.topics.length || preview.isPending || create.isPending} onClick={() => create.mutate()}>{create.isPending ? 'Creating project' : 'Create project'}</Btn>} actions={<Link href="/projects/templates" className="h-9 px-3.5 rounded inline-flex items-center text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">Start from a template</Link>} />
      {wrong && <div className="mb-4"><Notice kind="error">{wrong}</Notice></div>}

      {!projectId && (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] mb-8">
          <Panel title="File">
            <div className="space-y-4">
              <DropZone accept=".xlsx,.xlsm,.csv,.xml,.dmn,.srl,.zip" onFile={takeFile}
                label={file ? `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)${preview.isPending ? ', reading' : ''}. Drop another file to replace it` : 'Drop an Excel workbook, a DMN file or a strategy design export here, or click to choose'} />
              {!p?.tables && <DropZone accept=".json" onFile={takeMap}
                label={fieldMap ? `Field map: ${fieldMap.name} (${(fieldMap.map?.inputs || []).length} inputs, ${(fieldMap.map?.outputs || []).length} outputs)` : 'Field map (optional): drop a JSON file that pairs your data with the legacy data names'} />}
              <Input label="Project name" id="imp-name" value={name} onChange={setName} placeholder={p?.name || 'Imported rules'} />
              <div className="text-[14px] text-[#525252]">AI-assisted mapping: {ai?.connected ? <span className="text-[#161616]">{ai.model}</span> : <span className="text-[#161616]">No AI model connected</span>}</div>
            </div>
          </Panel>
          <Panel title="Importers">
            <Table search={false} head={['Importer', 'Status']} empty={importers.length ? null : <></>}>
              {importers.map((i: any) => (
                <tr key={i.key}><Td className="!whitespace-normal py-1.5">{i.name}<div className="text-[12px] text-[#525252]">{i.formats.join(' ')}</div></Td><Td>{i.ready ? <Tag tone="green">Ready</Tag> : <Tag>Planned</Tag>}</Td></tr>
              ))}
            </Table>
            <Link href="#formats" className="text-[14px] text-[#0f62fe] hover:underline inline-block mt-3">Format assumptions</Link>
          </Panel>
        </div>
      )}

      {projectId && done && <Results done={done} />}

      {!projectId && p?.tables && p.tables.length > 0 && (
        <section className="mb-8">
          <h2 className="text-[20px] leading-7 mb-3">Tables{p.cases ? ` · ${p.cases} test cases` : ''}</h2>
          <TablesFound tables={p.tables} told={told} busy={preview.isPending} onTell={t => look(now({ told: t }), () => setTold(t))} />
        </section>
      )}

      {(p || sum) && (
        <section className="mb-8">
          <h2 className="text-[20px] leading-7 mb-3">Mapping report{p ? ` · ${p.importer.name}` : ''}</h2>
          <div className="flex gap-8 flex-wrap mb-4 text-[14px]">
            <span><span className="text-[28px] leading-9">{sum.mapped}</span> mapped</span>
            <span><span className="text-[28px] leading-9">{sum.partial}</span> partial</span>
            <span><span className="text-[28px] leading-9">{sum.unmapped}</span> unmapped</span>
            <span><span className="text-[28px] leading-9">{sum.steps}</span> steps</span>
            {sum.tables > 0 && <span><span className="text-[28px] leading-9">{sum.tables}</span> tables to read</span>}
          </div>
          {p && (
            <div className="mb-4 text-[14px]">
              {p.topics.map(t => <div key={t.name}><span className="text-[#161616]">{t.name}</span>: {t.steps.map(s => s.name).join(' → ')}</div>)}
            </div>
          )}
          <Table head={['Kind', ...['Mapped', 'Partial', 'Unmapped'].map(label => ({ label, right: true }))]}>
            {Object.entries(sum.kinds as Record<string, any>).map(([k, v]) => <tr key={k}><Td>{k}</Td><Td className="text-right">{v.mapped}</Td><Td className="text-right">{v.partial}</Td><Td className="text-right">{v.unmapped}</Td></tr>)}
          </Table>
          <div className="mt-6"><Tabs tabs={['Unmapped', 'Partial', 'Mapped', 'All']} value={on} onChange={setFilter} /></div>
          <Table head={['Source element', 'Kind', 'Becomes', 'Status', 'Note']} empty={shown.length ? null : <Empty>Nothing {on.toLowerCase()}</Empty>}>
            {shown.slice(0, 400).map((r, i) => <tr key={i}><Td className="max-w-[320px]"><div className="truncate" title={r.source}>{r.source}</div></Td><Td>{r.kind}</Td><Td className="max-w-[260px]"><div className="truncate" title={r.target}>{r.target}</div></Td><Td><Tag tone={r.status === 'mapped' ? 'green' : r.status === 'partial' ? 'orange' : 'red'}>{r.status}</Tag></Td><Td className="max-w-[280px]"><div className="truncate" title={r.note}>{r.note || ''}</div></Td></tr>)}
          </Table>
          {shown.length > 400 && <div className="text-[13px] text-[#6f6f6f] mt-2">First 400 of {shown.length} rows</div>}
        </section>
      )}

      <section id="formats" className="mb-8">
        <h2 className="text-[20px] leading-7 mb-3">Format assumptions</h2>
        {importers.map((i: any) => (
          <div key={i.key} className="mb-4">
            <h3 className="text-[16px] text-[#161616] mb-1">{i.name}{i.ready ? '' : ' (planned)'}</h3>
            <ul className="list-disc pl-5 text-[14px] text-[#393939] space-y-1">{i.assumptions.map((a: string, k: number) => <li key={k}>{a}</li>)}</ul>
          </div>
        ))}
      </section>
    </PageContent>
  );
}

function Results({ done }: { done: { projectId: string; topics: { id: string; name: string; migration: any; compare: Compare | null }[] } }) {
  const qc = useQueryClient();
  const [err, setErr] = useState<string | null>(null);
  const [only, setOnly] = useState('Differences');
  const run = useMutation({
    mutationFn: ({ topicId, ...b }: { topicId: string; cases?: any[]; base64?: string; fileName?: string }) => api.post<Compare>(`/migrate/topics/${topicId}/compare`, b),
    onSuccess: () => { setErr(null); qc.invalidateQueries({ queryKey: ['migrate-project', done.projectId] }); }, onError: (e: any) => setErr(e?.message || 'Compare failed'),
  });
  return (
    <section className="mb-8 space-y-6">
      {err && <Notice kind="error">{err}</Notice>}
      {done.topics.map(t => {
        const c = run.data && run.variables?.topicId === t.id ? run.data : t.compare;
        const rows = (c?.rows || []).filter(r => only === 'All' || r.diffs.length || r.error);
        return (
          <Panel key={t.id} title={t.name} actions={<span className="flex gap-4 text-[14px]">
            <Link href={`/p/${done.projectId}/topics/${t.id}`} className="text-[#0f62fe] hover:underline">Open product</Link>
            <button type="button" onClick={async () => { const x = await fetchDmn(t.id); if (x) download(`${t.name}.dmn`, x); else setErr('Could not export DMN'); }} className="text-[#0f62fe] hover:underline">Export DMN</button>
          </span>}>
            <div className="space-y-4">
              {t.migration && <div className="text-[14px] text-[#525252]">From {t.migration.file || t.migration.importerName} · {t.migration.summary?.mapped} mapped · {t.migration.summary?.partial} partial · {t.migration.summary?.unmapped} unmapped</div>}
              <DropZone accept=".xlsx,.csv,.json" onFile={async f => { if (/\.(xlsx|csv)$/i.test(f.name)) { run.mutate({ topicId: t.id, base64: await fileToBase64(f), fileName: f.name }); return; } try { const cases = JSON.parse(await readText(f)); run.mutate({ topicId: t.id, cases: Array.isArray(cases) ? cases : cases.cases || [] }); } catch { setErr(`${f.name} is not a JSON list of cases`); } }}
                label={run.isPending && run.variables?.topicId === t.id ? 'Running the cases…' : 'Run the old test cases: drop an Excel or CSV file whose answers stand under "Expected …", or a JSON list (name, input, expected)'} />
              {c && (
                <>
                  <div className="flex gap-8 flex-wrap text-[14px]">
                    <span><span className="text-[28px] leading-9">{c.pass} / {c.checks}</span> checks match ({pct(c.pass, c.checks)}%)</span>
                    <span><span className="text-[28px] leading-9">{c.casesAllPass} / {c.cases}</span> cases match in full</span>
                    <span><span className="text-[28px] leading-9">{(c.ms / 1000).toFixed(1)} s</span> to run</span>
                  </div>
                  <Table head={['Case group', ...['Cases', 'Cases in full', 'Checks', 'Match'].map(label => ({ label, right: true }))]}>
                    {Object.entries(c.groups).map(([g, v]) => <tr key={g}><Td>{g}</Td><Td className="text-right">{v.cases}</Td><Td className="text-right">{v.allPass}</Td><Td className="text-right">{v.pass} / {v.checks}</Td><Td className="text-right">{pct(v.pass, v.checks)}%</Td></tr>)}
                  </Table>
                  <Table head={['Field', ...['Match', 'Of', '%'].map(label => ({ label, right: true }))]}>
                    {Object.entries(c.byField).sort((a, b) => a[1].pass / a[1].total - b[1].pass / b[1].total).map(([f, v]) => <tr key={f}><Td>{f}</Td><Td className="text-right">{v.pass}</Td><Td className="text-right">{v.total}</Td><Td className="text-right">{pct(v.pass, v.total)}%</Td></tr>)}
                  </Table>
                  <Tabs tabs={['Differences', 'All']} value={only} onChange={setOnly} />
                  <Table head={['Case', 'Checks', 'Field', 'Import', 'Expected']} empty={rows.length ? null : <Empty>No differences</Empty>}>
                    {rows.slice(0, 300).flatMap(r => (r.error ? [{ field: 'error', got: r.error, want: '' }] : r.diffs.length ? r.diffs : [{ field: '', got: '', want: '' }]).map((d, i) => (
                      <tr key={r.name + i}><Td>{i ? '' : r.name}</Td><Td>{i ? '' : `${r.pass} / ${r.checks}`}</Td><Td>{d.field}</Td><Td className="max-w-[280px] truncate">{show(d.got)}</Td><Td className="max-w-[280px] truncate">{show(d.want)}</Td></tr>
                    )))}
                  </Table>
                </>
              )}
            </div>
          </Panel>
        );
      })}
    </section>
  );
}

async function fetchDmn(topicId: string): Promise<string | null> {
  try { return (await api.get<{ xml: string }>(`/migrate/topics/${topicId}/dmn-text`)).xml; } catch { return null; }
}
function download(name: string, text: string) {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/xml' })); a.download = name.replace(/[^\w.-]+/g, '_'); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
