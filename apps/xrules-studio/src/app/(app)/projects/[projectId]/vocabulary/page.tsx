'use client';
import { useCan } from '@/lib/perms';
import { ReadOnly } from '@/components/rule/ReadOnly';
import { BulkBar, SelectBox, useSelection, type FrameHeadProps } from '@/components/ui/frame';
import { useSearchParams } from 'next/navigation';
import { useDevMode } from '@/lib/devmode';
import { Chip } from '@/components/links/Links';
const TYPE_NAME: Record<string, string> = { text: 'Text', number: 'Number', money: 'Money', date: 'Date', enum: 'List of values', boolean: 'Yes / no', list: 'List' };
import { useEffect, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { ImportTerms } from '@/components/vocab/ImportTerms';
import { wordName } from '@/lib/terms';
import { ReasonCodes } from '@/components/vocab/ReasonCodes';
import { ValueSets } from '@/components/vocab/ValueSets';
import { AggregateWord } from '@/components/vocab/AggregateWord';
import { PAGE, Pager } from '@/components/vocab/Pager';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageHead, Table, Td, Tag, Btn, Input, TextArea, Panel, Notice, DropZone, Modal } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useListRemove, RemovedCell } from '@/lib/listRemove';
import { afterSharedSave } from '@/lib/saved-note';
import { useSentAgain } from '@/components/vocab/SentAgain';

const TABS = [{ key: '', label: 'Data' }, { key: 'values', label: 'Lists of values' }, { key: 'reasons', label: 'Reasons' }, { key: 'write', label: 'Write rules', dev: true }, { key: 'cowork', label: 'Rule Cowork', dev: true }];

export default function VocabularyPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const pathname = usePathname() || ''; const router = useRouter();
  const seg = pathname.split('/')[4] || '';
  const tab = TABS.find(t => t.key === seg) || TABS[0];
  const [devView] = useDevMode();
  // each tab puts its own Add button at the top right of the one page head
  const head = (h: Pick<FrameHeadProps, 'primary' | 'actions' | 'more'> = {}) => <PageHead title="Data" {...h} tabs={TABS.map(t => ({ key: t.key, label: t.label, hidden: !(devView || !t.dev || t.key === seg) }))} tab={tab.key}
    onTab={k => router.replace(`/p/${projectId}/vocabulary${k ? `/${k}` : ''}`, { scroll: false })} />;
  return (
    <div className="page-pad">
      {(tab.key === 'write' || tab.key === 'cowork') && head()}
      {tab.key === '' && <Terms projectId={projectId} head={head} />}
      {tab.key === 'values' && <ValueSets projectId={projectId} head={head} />}
      {tab.key === 'reasons' && <ReasonCodes projectId={projectId} head={head} />}
      {tab.key === 'write' && <Writer projectId={projectId} />}
      {tab.key === 'cowork' && <Cowork projectId={projectId} />}
    </div>
  );
}

function Writer({ projectId }: { projectId: string }) {
  const [sentence, setSentence] = useState('IF amount GREATER THAN 100,000 THEN WARN "Amount needs a second approval" LEVEL WARNING CODE RULE-001');
  const [name, setName] = useState('');
  const { data: terms = [] } = useQuery({ queryKey: ['vocab', projectId], queryFn: () => api.get<any[]>(`/platform/vocabulary?project_id=${projectId}`) });
  const mayEdit = useCan({ projectId })('shared_rules');
  const check = useMutation({ mutationFn: () => api.post<any>('/platform/vocabulary/check', { projectId, sentence }) });
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/vocabulary/rules', { projectId, name, sentence }) });
  const insert = (w: string) => setSentence(s => `${s.trimEnd()} ${w} `);
  return (
    <div className="grid gap-4 items-start lg:grid-cols-[1fr_300px]">
      <Panel title="Rule sentence">
        <TextArea id="sent" rows={4} mono={false} value={sentence} onChange={(v: string) => { setSentence(v); check.reset(); }} />
        <div className="mt-2 flex flex-wrap gap-1">
          {['IF', 'AND', 'OR', 'THEN', 'IS', 'IS NOT', 'GREATER THAN', 'LESS THAN', 'AT MOST', 'AT LEAST', 'IN', 'NOT IN', 'IS EMPTY', 'IS NOT EMPTY', 'WARN', 'FAIL', 'LEVEL ERROR', 'LEVEL WARNING', 'CODE'].map(w =>
            <button key={w} className="h-7 px-2 text-[12px] bg-[#e0e0e0] hover:bg-[#c6c6c6]" onClick={() => insert(w)}>{w}</button>)}
        </div>
        <div className="mt-4 flex gap-2"><Btn kind="tertiary" onClick={() => check.mutate()} disabled={check.isPending}>Check sentence</Btn></div>
        {check.data && (check.data.ok ? <div className="mt-4 space-y-3">
          <Notice kind="success">Valid sentence · read back as: {check.data.canonical}</Notice>
          <details><summary className="text-[14px] text-[#0f62fe] cursor-pointer">Show generated rule</summary><pre className="bg-[#f4f4f4] p-3 text-[12px] font-mono mt-2 overflow-auto">{check.data.source}</pre></details>
          {mayEdit && <div className="grid grid-cols-[1fr_auto] gap-2 items-end"><Input id="rule-name" label="Rule name" value={name} onChange={setName} placeholder="tor-4-4-1-3" /><Btn onClick={() => save.mutate()} disabled={!name || save.isPending}>Save as draft</Btn></div>}
          {save.isSuccess && <Notice kind="success">Saved rule {save.data.slug} as a draft · test it and send it for review before publishing</Notice>}
          {save.error && <Notice kind="error">{String((save.error as any).message)}</Notice>}
        </div> : <div className="mt-4 space-y-2">{check.data.errors.map((e: any, i: number) => <Notice key={i} kind="error">{e.message}{e.suggestions?.length ? <div className="mt-1 flex flex-wrap gap-1">{e.suggestions.map((s: string) => <button key={s} className="h-6 px-2 text-[12px] bg-white border border-[#c6c6c6]" onClick={() => insert(s)}>{s}</button>)}</div> : null}</Notice>)}</div>)}
      </Panel>
      <Panel title="Data">
        <div className="space-y-1">{(terms as any[]).map(t => <button key={t.id} className="w-full text-left h-8 px-2 hover:bg-[#e8e8e8] text-[14px] flex justify-between" onClick={() => insert(t.term)}><span>{t.term}</span><span className="font-mono text-[11px] text-[#6f6f6f]">{t.type}</span></button>)}</div>
      </Panel>
    </div>
  );
}

function Cowork({ projectId }: { projectId: string }) {
  const [text, setText] = useState('');
  const mayEdit = useCan({ projectId })('shared_rules');
  const [flow, setFlow] = useState('');
  const [pick, setPick] = useState<Record<string, boolean>>({});
  const { data: flows = [] } = useQuery({ queryKey: ['flows-all', projectId], queryFn: () => api.get<any[]>(`/flows?project_id=${projectId}`) });
  const draft = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/cowork/draft', { projectId, text }), onSuccess: d => setPick(Object.fromEntries([...d.rules.map((r: any, i: number) => [`r${i}`, r.ok]), ...d.tests.map((_: any, i: number) => [`t${i}`, true]), ...d.newTerms.map((_: any, i: number) => [`n${i}`, true])])) });
  const apply = useMutation({ mutationFn: () => api.post<any>('/platform/cowork/apply', { projectId, flow: flow || undefined,
    newTerms: draft.data.newTerms.filter((_: any, i: number) => pick[`n${i}`]), rules: draft.data.rules.filter((_: any, i: number) => pick[`r${i}`]), tests: draft.data.tests.filter((_: any, i: number) => pick[`t${i}`]) }) });
  const d = draft.data;
  const onFile = async (f: File) => setText(await f.text());
  return (
    <div className="space-y-4">
      <Panel title="Describe the conditions or paste a document">
        <TextArea id="cw-text" rows={8} mono={false} value={text} onChange={setText} />
        <div className="mt-3"><DropZone accept=".txt,.md,.csv" onFile={onFile} label="or drop a text file (.txt / .md)" /></div>
        <div className="mt-4 flex gap-2 items-center"><Btn onClick={() => draft.mutate()} disabled={!text.trim() || draft.isPending}>{draft.isPending ? 'AI is drafting' : 'Draft rules with AI'}</Btn></div>
        {draft.error && <div className="mt-3"><Notice kind="error">{String((draft.error as any).message)}</Notice></div>}
      </Panel>
      {d && <>
        {d.questions.length > 0 && <Notice kind="warning"><b>The AI needs answers first:</b><ul className="list-disc ml-5 mt-1">{d.questions.map((q: string, i: number) => <li key={i}>{q}</li>)}</ul></Notice>}
        {d.newTerms.length > 0 && <Table head={['', 'New data', 'Means', 'Type']}>{d.newTerms.map((t: any, i: number) => <tr key={i}><Td><SelectBox checked={!!pick[`n${i}`]} onChange={() => setPick({ ...pick, [`n${i}`]: !pick[`n${i}`] })} label="Include" /></Td><Td>{t.term}</Td><Td mono>{t.path}</Td><Td>{t.type}</Td></tr>)}</Table>}
        <Table head={['', 'Rule', 'Sentence', 'Source', 'Check']}>{d.rules.map((r: any, i: number) => <tr key={i}><Td>{r.ok ? <SelectBox checked={!!pick[`r${i}`]} onChange={() => setPick({ ...pick, [`r${i}`]: !pick[`r${i}`] })} label={`Include ${r.name}`} /> : null}</Td><Td>{r.name}</Td><Td className="!whitespace-normal text-[13px]">{r.canonical || r.sentence}</Td><Td className="!whitespace-normal text-[12px] text-[#525252]">{r.source}</Td><Td>{r.ok ? <Tag tone="green">Valid</Tag> : <span title={(r.errors || []).map((e: any) => e.message).join('\n')}><Tag tone="red">Needs fixing</Tag></span>}</Td></tr>)}</Table>
        {d.tests.length > 0 && <Table head={['', 'Test case', 'Expects']}>{d.tests.map((t: any, i: number) => <tr key={i}><Td><SelectBox checked={!!pick[`t${i}`]} onChange={() => setPick({ ...pick, [`t${i}`]: !pick[`t${i}`] })} label="Include" /></Td><Td>{t.name}</Td><Td className="text-[12px]">{(t.expectations || []).map((x: any) => `${x.kind} ${x.code || x.path || ''}`).join(' · ')}</Td></tr>)}</Table>}
        {mayEdit && <Panel>
          <div className="grid gap-4 items-end sm:grid-cols-[320px_auto]">
            <div><div className="text-[12px] text-[#525252] mb-1.5">Attach test cases to decision flow</div><Dropdown value={flow} onChange={setFlow} options={(flows as any[]).filter(f => f.kind === 'decision').map(f => ({ value: f.slug, label: f.name }))} /></div>
            <Btn onClick={() => apply.mutate()} disabled={apply.isPending}>Save selected as drafts</Btn>
          </div>
          {apply.data && <div className="mt-3"><Notice kind="success">Data {apply.data.terms} · draft rules {apply.data.rules.length} · test cases {apply.data.tests}{apply.data.errors.length ? ` · Errors ${apply.data.errors.join(', ')}` : ''}</Notice></div>}
        </Panel>}
      </>}
    </div>
  );
}

function Terms({ projectId, head }: { projectId: string; head: (h: Pick<FrameHeadProps, 'primary' | 'actions' | 'more'>) => React.ReactNode }) {
  const qc = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const askImport = useSearchParams()?.get('import') === '1';
  useEffect(() => { if (askImport) setImportOpen(true); }, [askImport]);
  const [aggOpen, setAggOpen] = useState<any>(null);
  const { data: sets = [] } = useQuery({ queryKey: ['value-sets', projectId], queryFn: () => api.get<any[]>(`/platform/value-sets?project_id=${projectId}`) });
  const blankT = { id: '', term: '', path: '', type: 'text', values: '', unit: '', valueSetId: '' };
  const [f, setF] = useState<any>(blankT);
  const { data: terms = [], isSuccess } = useQuery({ queryKey: ['vocab', projectId], queryFn: () => api.get<any[]>(`/platform/vocabulary?project_id=${projectId}`) });
  const { data: sug = [] } = useQuery({ queryKey: ['vocab-sug', projectId], queryFn: () => api.get<any[]>(`/platform/vocabulary/suggest?project_id=${projectId}`) });
  const save = useMutation({ meta: { silent: true }, mutationFn: (t: any) => api.post('/platform/vocabulary', { projectId, ...t }), onSuccess: r => { setAddOpen(false); afterSharedSave(qc, r); qc.invalidateQueries({ queryKey: ['vocab', projectId] }); qc.invalidateQueries({ queryKey: ['vocab-sug', projectId] }); setF(blankT); } });
  const [dev] = useDevMode(); const [q, setQ] = useState(''); const [page, setPage] = useState(0);
  const { data: usage } = useQuery({ queryKey: ['vocab-usage', projectId], queryFn: () => api.get<any>(`/platform/vocabulary-usage?project_id=${projectId}`) });
  // a tree that follows the data: a list, then its fields and inner lists; totals over lists last
  const depth = (p: string) => (p.startsWith('@') ? 0 : (p.match(/\[\]\./g) || []).length);
  const sortKey = (p: string) => (p.startsWith('@') ? `~${p}` : p.replace(/\[\]/g, '\u0001'));
  const shown = (terms as any[]).filter(t => !q || `${t.term} ${t.path} ${t.description || ''}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => Number(a.path.startsWith('@')) - Number(b.path.startsWith('@')) || (sortKey(a.path) < sortKey(b.path) ? -1 : sortKey(a.path) > sortKey(b.path) ? 1 : 0));
  // removing the last field of the last page must not leave an empty page
  const at = Math.min(page, Math.max(0, Math.ceil(shown.length / PAGE) - 1));
  const del = useListRemove<any>({ queryKey: ['vocab', projectId], also: [['vocab-sug', projectId]], noun: 'field', name: t => `"${t.term}"`,
    remove: t => api.del(`/platform/vocabulary/${t.id}`),
    restore: t => api.post('/platform/vocabulary', { projectId, term: t.term, path: t.path, type: t.type, unit: t.unit, description: t.description, values: t.labels ? [] : t.values || [], valueSetId: t.valueSetId || null, aggregate: t.aggregate || null }) });
  const can = useCan({ projectId }); const mayEdit = can('data');
  // a missing word is made while writing any rule: whoever writes rules may add one (the API asks the same); changing one takes the data right
  const mayAdd = mayEdit || can('products') || can('shared_rules') || can('models');
  const pick2 = useSelection<string>(); const again = useSentAgain(projectId);
  const removeAll = (ts: any[], done?: () => void) => again.ask({ words: ts.map(t => ({ id: t.id, removed: true })) }, () => { ts.forEach(t => del.request(t)); done?.(); }, 'Remove anyway');
  const edit = (t: any) => { if (t.aggregate) { if (mayEdit) setAggOpen(t); return; } save.reset(); setF({ id: t.id, term: t.term, path: t.path, type: t.type, unit: t.unit || '', values: t.labels ? '' : (t.values || []).join(', '), description: t.description, valueSetId: t.valueSetId || '' }); setAddOpen(true); };
  return (
    <div className="space-y-4">
      {head({ primary: mayAdd && <Btn onClick={() => { setF(blankT); setAddOpen(true); }}>Add data</Btn>, actions: mayEdit && <Btn kind="tertiary" onClick={() => setImportOpen(true)}>Import Excel</Btn>,
        more: mayAdd ? [{ label: 'Add a total over a list', onClick: () => setAggOpen({}) }] : undefined })}
      {aggOpen && <AggregateWord projectId={projectId} word={aggOpen.id ? aggOpen : undefined} onClose={() => setAggOpen(null)} />}
      {importOpen && mayEdit && <ImportTerms projectId={projectId} known={terms as any[]} onClose={() => setImportOpen(false)} />}
      {addOpen && <Modal title={f.id && !mayEdit ? f.term : f.id ? 'Edit data' : 'Add data'} onClose={() => setAddOpen(false)} wide onSubmit={(f.id ? !mayEdit : !mayAdd) ? undefined : () => { const t = { id: f.id || undefined, term: f.term, path: f.path, type: f.type, unit: f.unit, description: f.description, values: f.valueSetId ? [] : String(f.values || '').split(',').map((s: string) => s.trim()).filter(Boolean), valueSetId: f.valueSetId || null, ...(f.valueSetId ? { type: 'enum' } : {}) }; again.ask({ words: [t] }, () => save.mutate(t)); }} submitLabel={f.id ? 'Save' : 'Add'} submitDisabled={!f.term || !f.path || save.isPending || again.busy} error={save.error ? String((save.error as any).message) : null}>
        <ReadOnly when={f.id ? !mayEdit : !mayAdd} className="grid gap-4">
          <Input id="t-term" label="Name" value={f.term} onChange={(v: string) => setF({ ...f, term: v })} />
          <Input id="t-path" label="Data path" mono value={f.path} onChange={(v: string) => setF({ ...f, path: v })} placeholder="item.unitPrice" />
          <div><div className="text-[12px] text-[#525252] mb-1.5">Type</div><Dropdown value={f.type} onChange={v => setF({ ...f, type: v })} options={[{ value: 'text', label: 'Text' }, { value: 'number', label: 'Number' }, { value: 'money', label: 'Money' }, { value: 'date', label: 'Date' }, { value: 'enum', label: 'List of values' }, { value: 'boolean', label: 'Yes / no' }]} /></div>
          <Input id="t-unit" label="Unit" value={f.unit} onChange={(v: string) => setF({ ...f, unit: v })} placeholder="THB" />
          <div><div className="text-[12px] text-[#525252] mb-1.5">Values from</div><Dropdown value={f.valueSetId || ''} onChange={v => setF({ ...f, valueSetId: v })} options={[{ value: '', label: 'Typed below' }, ...(sets as any[]).map(s => ({ value: s.id, label: `${s.name} · ${s.rows.length} values` }))]} /></div>
          {!f.valueSetId && <Input id="t-vals" label="Allowed values" placeholder="Y, N" value={f.values} onChange={(v: string) => setF({ ...f, values: v })} />}
        </ReadOnly>
      </Modal>}
      <div className="flex items-center gap-3">
        <input value={q} onChange={e => { setQ(e.target.value); setPage(0); }} placeholder="Find data" aria-label="Find data" className="h-10 w-[280px] px-4 bg-white border-b border-[#8d8d8d] text-[14px] outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe]" />
        <span className="text-[13px] text-[#525252] tabular-nums">{shown.length.toLocaleString()} {shown.length === 1 ? "field" : "fields"}</span>
        <div className="flex-1"><Pager page={at} count={shown.length} onPage={setPage} noun="fields" /></div>
      </div>
      {mayEdit && <BulkBar count={pick2.size} actions={[{ label: 'Remove selected', disabled: again.busy, onClick: () => removeAll((shown as any[]).filter(t => pick2.has(t.id)), pick2.clear) }]} onCancel={pick2.clear} />}
      <Table head={[...(mayEdit ? [''] : []), 'Data', 'Type', 'Comes from', 'Used by', 'Action']} search={false}
        empty={!isSuccess || shown.length ? undefined : q ? <span className="flex items-center gap-4">No data matches &ldquo;{q}&rdquo;<Btn kind="tertiary" onClick={() => setQ('')}>Clear search</Btn></span>
          : <span className="flex items-center gap-4">No data yet. Import a sample request or a sheet to name the fields your rules read{mayEdit && <Btn kind="tertiary" onClick={() => setImportOpen(true)}>Import</Btn>}</span>}>
        {shown.slice(at * PAGE, (at + 1) * PAGE).map(t => {
          const by = (usage as any)?.[t.path] || [];
          const requested = String(t.description || '').startsWith('Requested');
          return (
            <tr key={t.id} className={del.isRemoved(t) ? 'text-[#8d8d8d] [&>td:not(:last-child)]:line-through' : 'cursor-pointer hover:bg-[#f4f4f4]'} onClick={() => !del.isBusy(t) && edit(t)}>
              {mayEdit && <Td className="w-10"><SelectBox checked={pick2.has(t.id)} onChange={() => pick2.toggle(t.id)} label={`Select ${t.term}`} /></Td>}
              <Td><div style={{ paddingLeft: depth(t.path) * 20 }} className={depth(t.path) ? 'border-l border-[#c6c6c6] ml-1' : ''}><span title={dev ? undefined : t.path} className={`text-[#161616] ${depth(t.path) ? 'pl-2' : ''}`}>{wordName(t.term)}</span>{dev && <div className={`font-mono text-[12px] text-[#525252] whitespace-normal break-all ${depth(t.path) ? 'pl-2' : ''}`}>{t.path}</div>}{t.valueSet ? <div className={`text-[12px] text-[#525252] whitespace-normal ${depth(t.path) ? 'pl-2' : ''}`}>Values from {t.valueSet.name}</div> : t.values?.length > 0 && <div className={`text-[12px] text-[#525252] whitespace-normal ${depth(t.path) ? 'pl-2' : ''}`}>{t.values.slice(0, 6).join(', ')}{t.values.length > 6 ? ` and ${t.values.length - 6} more` : ''}</div>}</div></Td>
              <Td>{t.aggregate ? 'Total over a list' : String(t.path).endsWith('[]') ? 'List' : TYPE_NAME[t.type] || t.type}{t.unit ? ` · ${t.unit}` : ''}</Td>
              <Td className="!whitespace-normal">{requested ? <span className="text-[#8a3800]">Asked from IT</span> : <span title={t.description || undefined} className="text-[#525252] line-clamp-2">{t.description || '—'}</span>}</Td>
              <Td className="!whitespace-normal">{by.length ? <span className="flex flex-wrap gap-x-3 gap-y-1" onClick={e => e.stopPropagation()}>{by.slice(0, 2).map((u: any) => <Chip key={u.id} item={{ kind: u.kind, id: u.id, name: u.name, href: u.href }} />)}{by.length > 2 && <span className="text-[#525252]">and {by.length - 2} more</span>}</span> : <span className="text-[#6f6f6f]">Not used by any rule</span>}</Td>
              <Td className="whitespace-nowrap">{mayEdit && (del.isRemoved(t) ? <RemovedCell onUndo={() => del.undo(t)} /> : <><button aria-label={`Edit ${(t.term || '')}`} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d]" disabled={del.isBusy(t)} onClick={e => { e.stopPropagation(); edit(t); }}>Edit</button><button aria-label={`Remove ${(t.term || '')}`} className="h-8 px-3 text-[#da1e28] hover:bg-[#fff1f1] disabled:text-[#8d8d8d]" disabled={del.isBusy(t) || again.busy} onClick={e => { e.stopPropagation(); removeAll([t]); }}>Remove</button></>)}</Td>
            </tr>
          );
        })}
      </Table>
      {again.dialog}
      {(sug as any[]).length > 0 && <>
        <h2 className="text-[16px] mt-6">Fields seen in real requests that have no name yet</h2>
        <Table head={['Field', 'Example', '']}>{(sug as any[]).slice(0, 30).map(s => <tr key={s.path}><Td mono>{s.path}</Td><Td mono>{String(s.example)}</Td><Td>{mayAdd && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => { setF({ ...blankT, path: s.path, type: s.type }); setAddOpen(true); }}>Name it</button>}</Td></tr>)}</Table>
      </>}
    </div>
  );
}
