'use client';
import { useCan } from '@/lib/perms';
import { ReadOnly } from '@/components/rule/ReadOnly';
import { BulkBar, Empty, SelectBox, useSelection, type FrameHeadProps } from '@/components/ui/frame';
import { useSearchParams } from 'next/navigation';
import { useDevMode } from '@/lib/devmode';
import { Chip } from '@/components/links/Links';
const TYPE_NAME: Record<string, string> = { text: 'Text', number: 'Number', money: 'Money', date: 'Date', enum: 'List of values', boolean: 'Yes / no', list: 'List' };
import { useEffect, useState } from 'react';
import { useParams, usePathname, useRouter } from 'next/navigation';
import { ImportTerms } from '@/components/vocab/ImportTerms';
import { wordName } from '@/lib/terms';
import { ReasonCodes } from '@/components/vocab/ReasonCodes';
import { SegmentList } from '@/components/segments/Segments';
import { ValueSets } from '@/components/vocab/ValueSets';
import { AggregateWord } from '@/components/vocab/AggregateWord';
import { PAGE, Pager } from '@/components/vocab/Pager';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { PageHead, Table, Td, Tag, Btn, Input, TextArea, Panel, Notice, DropZone, Modal, SearchBox } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useListRemove, RemovedCell } from '@/lib/listRemove';
import { afterSharedSave } from '@/lib/saved-note';
import { useSentAgain } from '@/components/vocab/SentAgain';

const TABS = [{ key: '', label: 'Data' }, { key: 'values', label: 'Lists of values' }, { key: 'reasons', label: 'Reasons' }, { key: 'segments', label: 'Segments' }, { key: 'write', label: 'Write rules', dev: true }, { key: 'cowork', label: 'Rule Cowork', dev: true }];

export default function VocabularyPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const pathname = usePathname() || ''; const router = useRouter();
  const seg = pathname.split('/')[4] || '';
  const tab = TABS.find(t => t.key === seg) || TABS[0];
  const [devView] = useDevMode();
  // each tab puts its own main button at the top right of the one page head
  const head = (h: Pick<FrameHeadProps, 'primary' | 'actions' | 'more'> = {}) => <PageHead title="Data" {...h} tabs={TABS.map(t => ({ key: t.key, label: t.label, hidden: !(devView || !t.dev || t.key === seg) }))} tab={tab.key}
    onTab={k => router.replace(`/p/${projectId}/vocabulary${k ? `/${k}` : ''}`, { scroll: false })} />;
  return (
    <div className="page-pad">
      {tab.key === '' && <Terms projectId={projectId} head={head} />}
      {tab.key === 'values' && <ValueSets projectId={projectId} head={head} />}
      {tab.key === 'reasons' && <ReasonCodes projectId={projectId} head={head} />}
      {tab.key === 'segments' && <SegmentList projectId={projectId} head={head} />}
      {tab.key === 'write' && <Writer projectId={projectId} head={head} />}
      {tab.key === 'cowork' && <Cowork projectId={projectId} head={head} />}
    </div>
  );
}

type Head = (h: Pick<FrameHeadProps, 'primary' | 'actions' | 'more'>) => React.ReactNode;
function Writer({ projectId, head }: { projectId: string; head: Head }) {
  const [sentence, setSentence] = useState('IF amount GREATER THAN 100,000 THEN WARN "Amount needs a second approval" LEVEL WARNING CODE RULE-001');
  const [name, setName] = useState('');
  const { data: terms = [] } = useQuery({ queryKey: ['vocab', projectId], queryFn: () => api.get<any[]>(`/platform/vocabulary?project_id=${projectId}`) });
  const mayEdit = useCan({ projectId })('shared_rules');
  const check = useMutation({ mutationFn: () => api.post<any>('/platform/vocabulary/check', { projectId, sentence }) });
  const save = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/vocabulary/rules', { projectId, name, sentence }) });
  const insert = (w: string) => setSentence(s => `${s.trimEnd()} ${w} `);
  return (<>
    {head({ primary: mayEdit && <Btn onClick={() => save.mutate()} disabled={!check.data?.ok || !name || save.isPending}>Save as draft</Btn>, actions: mayEdit && !(check.data?.ok && name) ? <span className="text-[13px] text-[#525252]">{check.data?.ok ? 'Give the rule a name first' : 'Check the sentence first'}</span> : undefined })}
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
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
          {mayEdit && <Input id="rule-name" label="Rule name" value={name} onChange={setName} placeholder="tor-4-4-1-3" className="max-w-[420px]" />}
          {save.isSuccess && <Notice kind="success">Saved rule {save.data.slug} as a draft · test it and send it for review before publishing</Notice>}
          {save.error && <Notice kind="error">{String((save.error as any).message)}</Notice>}
        </div> : <div className="mt-4 space-y-2">{check.data.errors.map((e: any, i: number) => <Notice key={i} kind="error">{e.message}{e.suggestions?.length ? <div className="mt-1 flex flex-wrap gap-1">{e.suggestions.map((s: string) => <button key={s} className="h-6 px-2 text-[12px] bg-white border border-[#c6c6c6]" onClick={() => insert(s)}>{s}</button>)}</div> : null}</Notice>)}</div>)}
      </Panel>
      <Panel title="Data">
        <div className="space-y-1">{(terms as any[]).map(t => <button key={t.id} className="w-full text-left h-8 px-2 hover:bg-[#e8e8e8] text-[14px] flex justify-between" onClick={() => insert(t.term)}><span>{t.term}</span><span className="text-[12px] text-[#6f6f6f]">{TYPE_NAME[t.type] || t.type}</span></button>)}</div>
      </Panel>
    </div>
  </>);
}

function Cowork({ projectId, head }: { projectId: string; head: Head }) {
  const [text, setText] = useState('');
  const mayEdit = useCan({ projectId })('shared_rules');
  const [flow, setFlow] = useState('');
  const [pick, setPick] = useState<Record<string, boolean>>({});
  const { data: flows = [] } = useQuery(namesOf('flow', projectId));
  const draft = useMutation({ meta: { silent: true }, mutationFn: () => api.post<any>('/platform/cowork/draft', { projectId, text }), onSuccess: d => setPick(Object.fromEntries([...d.rules.map((r: any, i: number) => [`r${i}`, r.ok]), ...d.tests.map((_: any, i: number) => [`t${i}`, true]), ...d.newTerms.map((_: any, i: number) => [`n${i}`, true])])) });
  const apply = useMutation({ mutationFn: () => api.post<any>('/platform/cowork/apply', { projectId, flow: flow || undefined,
    newTerms: draft.data.newTerms.filter((_: any, i: number) => pick[`n${i}`]), rules: draft.data.rules.filter((_: any, i: number) => pick[`r${i}`]), tests: draft.data.tests.filter((_: any, i: number) => pick[`t${i}`]) }) });
  const d = draft.data;
  const onFile = async (f: File) => setText(await f.text());
  return (
    <div className="space-y-4">
      {head({ actions: !text.trim() ? <span className="text-[13px] text-[#525252]">Describe the conditions first</span> : undefined, primary: <Btn onClick={() => draft.mutate()} disabled={!text.trim() || draft.isPending}>{draft.isPending ? 'AI is drafting' : 'Draft rules with AI'}</Btn> })}
      <Panel title="Describe the conditions or paste a document">
        <TextArea id="cw-text" rows={8} mono={false} value={text} onChange={setText} />
        <div className="mt-3"><DropZone accept=".txt,.md,.csv" onFile={onFile} label="or drop a text file (.txt / .md)" /></div>
        {draft.error && <div className="mt-3"><Notice kind="error">{String((draft.error as any).message)}</Notice></div>}
      </Panel>
      {d && <>
        {d.questions.length > 0 && <Notice kind="warning"><b>The AI needs answers first:</b><ul className="list-disc ml-5 mt-1">{d.questions.map((q: string, i: number) => <li key={i}>{q}</li>)}</ul></Notice>}
        {d.newTerms.length > 0 && <Table head={['', 'New data', 'Means', 'Type']}>{d.newTerms.map((t: any, i: number) => <tr key={i}><td data-cell="pick" className="w-10 px-4 h-11 border-b border-[#e0e0e0]"><SelectBox checked={!!pick[`n${i}`]} onChange={() => setPick({ ...pick, [`n${i}`]: !pick[`n${i}`] })} label={`Include ${t.term}`} /></td><td data-cell="title" className="px-4 h-11 py-2 border-b border-[#e0e0e0] break-words">{t.term}</td><Td mono>{t.path}</Td><Td>{t.type}</Td></tr>)}</Table>}
        <Table head={['', 'Rule', 'Sentence', 'Source', 'Check']}>{d.rules.map((r: any, i: number) => <tr key={i}><td data-cell="pick" className="w-10 px-4 h-11 border-b border-[#e0e0e0]">{r.ok ? <SelectBox checked={!!pick[`r${i}`]} onChange={() => setPick({ ...pick, [`r${i}`]: !pick[`r${i}`] })} label={`Include ${r.name}`} /> : null}</td><td data-cell="title" className="px-4 h-11 py-2 border-b border-[#e0e0e0] break-words">{r.name}</td><Td className="!whitespace-normal text-[13px]">{r.canonical || r.sentence}</Td><Td className="!whitespace-normal text-[12px] text-[#525252]">{r.source}</Td><Td>{r.ok ? <Tag tone="green">Valid</Tag> : <span title={(r.errors || []).map((e: any) => e.message).join('\n')}><Tag tone="red">Needs fixing</Tag></span>}</Td></tr>)}</Table>
        {d.tests.length > 0 && <Table head={['', 'Test case', 'Expects']}>{d.tests.map((t: any, i: number) => <tr key={i}><td data-cell="pick" className="w-10 px-4 h-11 border-b border-[#e0e0e0]"><SelectBox checked={!!pick[`t${i}`]} onChange={() => setPick({ ...pick, [`t${i}`]: !pick[`t${i}`] })} label={`Include ${t.name}`} /></td><td data-cell="title" className="px-4 h-11 py-2 border-b border-[#e0e0e0] break-words">{t.name}</td><Td className="text-[12px]">{(t.expectations || []).map((x: any) => `${x.kind} ${x.code || x.path || ''}`).join(' · ')}</Td></tr>)}</Table>}
        {mayEdit && <Panel>
          <div className="flex flex-wrap items-end gap-4">
            <div className="w-[320px]"><div className="text-[12px] text-[#525252] mb-1.5">Attach test cases to decision flow</div><Dropdown value={flow} onChange={setFlow} options={(flows as any[]).filter(f => f.kind === 'decision').map(f => ({ value: f.slug, label: f.name }))} /></div>
            <Btn kind="tertiary" onClick={() => apply.mutate()} disabled={apply.isPending}>Save selected as drafts</Btn>
          </div>
          {apply.data && <div className="mt-3"><Notice kind="success">Data {apply.data.terms} · draft rules {apply.data.rules.length} · test cases {apply.data.tests}{apply.data.errors.length ? ` · Errors ${apply.data.errors.join(', ')}` : ''}</Notice></div>}
        </Panel>}
      </>}
    </div>
  );
}

function Terms({ projectId, head }: { projectId: string; head: Head }) {
  const qc = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const askImport = useSearchParams()?.get('import') === '1';
  useEffect(() => { if (askImport) setImportOpen(true); }, [askImport]);
  const [aggOpen, setAggOpen] = useState<any>(null);
  const { data: sets = [] } = useQuery({ queryKey: ['value-sets', projectId], queryFn: () => api.get<any[]>(`/platform/value-sets?project_id=${projectId}`) });
  const [more, setMore] = useState(false);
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
  const edit = (t: any) => { if (t.aggregate) { if (mayEdit) setAggOpen(t); return; } save.reset(); setF({ id: t.id, term: t.term, path: t.path, type: t.type, unit: t.unit || '', values: t.labels ? '' : (t.values || []).join(', '), description: t.description, valueSetId: t.valueSetId || '' }); setMore(!!(t.unit || t.valueSetId || t.values?.length)); setAddOpen(true); };
  return (
    <div className="space-y-4">
      {head({ primary: mayAdd && <Btn onClick={() => { save.reset(); setF(blankT); setMore(false); setAddOpen(true); }}>Add data</Btn>, actions: mayEdit && <Btn kind="tertiary" onClick={() => setImportOpen(true)}>Import Excel</Btn>,
        more: mayAdd ? [{ label: 'Add a total over a list', onClick: () => setAggOpen({}) }] : undefined })}
      {aggOpen && <AggregateWord projectId={projectId} word={aggOpen.id ? aggOpen : undefined} onClose={() => setAggOpen(null)} />}
      {importOpen && mayEdit && <ImportTerms projectId={projectId} known={terms as any[]} onClose={() => setImportOpen(false)} />}
      {addOpen && <Modal title={f.id && !mayEdit ? f.term : f.id ? 'Edit data' : 'Add data'} onClose={() => setAddOpen(false)} wide onSubmit={(f.id ? !mayEdit : !mayAdd) ? undefined : () => { const t = { id: f.id || undefined, term: f.term, path: f.path, type: f.type, unit: f.unit, description: f.description, values: f.valueSetId ? [] : String(f.values || '').split(',').map((s: string) => s.trim()).filter(Boolean), valueSetId: f.valueSetId || null, ...(f.valueSetId ? { type: 'enum' } : {}) }; again.ask({ words: [t] }, () => save.mutate(t)); }} submitLabel={f.id ? 'Save' : 'Add'} submitDisabled={!f.term || !f.path || save.isPending || again.busy} error={save.error ? String((save.error as any).message) : null}>
        <ReadOnly when={f.id ? !mayEdit : !mayAdd} className="grid gap-4">
          <Input id="t-term" label="Name" value={f.term} onChange={(v: string) => setF({ ...f, term: v })} />
          <Input id="t-path" label="Data path" mono value={f.path} onChange={(v: string) => setF({ ...f, path: v })} placeholder="item.unitPrice" />
          <div><div className="text-[12px] text-[#525252] mb-1.5">Type</div><Dropdown value={f.type} onChange={v => { setF({ ...f, type: v }); if (v === 'enum') setMore(true); }} options={[{ value: 'text', label: 'Text' }, { value: 'number', label: 'Number' }, { value: 'money', label: 'Money' }, { value: 'date', label: 'Date' }, { value: 'enum', label: 'List of values' }, { value: 'boolean', label: 'Yes / no' }]} /></div>
          <details open={more} onToggle={e => setMore(e.currentTarget.open)}><summary className="h-8 leading-8 cursor-pointer text-[14px] text-[#0f62fe]">More options</summary><div className="grid gap-4 mt-2">
          <Input id="t-unit" label="Unit" value={f.unit} onChange={(v: string) => setF({ ...f, unit: v })} placeholder="THB" />
          <div><div className="text-[12px] text-[#525252] mb-1.5">Values from</div><Dropdown value={f.valueSetId || ''} onChange={v => setF({ ...f, valueSetId: v })} options={[{ value: '', label: 'Typed below' }, ...(sets as any[]).map(s => ({ value: s.id, label: `${s.name} · ${s.rows.length} values` }))]} /></div>
          {!f.valueSetId && <Input id="t-vals" label="Allowed values" placeholder="Y, N" value={f.values} onChange={(v: string) => setF({ ...f, values: v })} />}
          </div></details>
        </ReadOnly>
      </Modal>}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <SearchBox label="Find data" value={q} onChange={v => { setQ(v); setPage(0); }} className="flex-1 basis-[280px]" />
        {shown.length > PAGE ? <Pager page={at} count={shown.length} onPage={setPage} noun="fields" /> : <span className="text-[13px] text-[#525252] tabular-nums">{shown.length.toLocaleString()} {shown.length === 1 ? "field" : "fields"}</span>}
      </div>
      {mayEdit && <BulkBar count={pick2.size} actions={[{ label: 'Remove selected', disabled: again.busy, onClick: () => removeAll((shown as any[]).filter(t => pick2.has(t.id)), pick2.clear) }]} onCancel={pick2.clear} />}
      <Table head={[...(mayEdit ? [''] : []), { label: 'Data', width: '34%' }, 'Type', 'Comes from', 'Used by', ...(mayEdit ? [''] : [])]} search={false}
        empty={!isSuccess ? <></> : shown.length ? undefined : q ? <Empty action={<Btn kind="tertiary" onClick={() => setQ('')}>Clear search</Btn>}>No data matches &ldquo;{q}&rdquo;</Empty>
          : <Empty>No data yet</Empty>}>
        {shown.slice(at * PAGE, (at + 1) * PAGE).map(t => {
          const by = (usage as any)?.[t.path] || [];
          const requested = String(t.description || '').startsWith('Requested');
          return (
            <tr key={t.id} className={del.isRemoved(t) ? 'text-[#8d8d8d] [&>td:not(:last-child)]:line-through' : 'cursor-pointer hover:bg-[#f4f4f4]'} onClick={() => !del.isBusy(t) && edit(t)}>
              {mayEdit && <td data-cell="pick" className="w-10 px-4 h-11 border-b border-[#e0e0e0]"><SelectBox checked={pick2.has(t.id)} onChange={() => pick2.toggle(t.id)} label={`Select ${t.term}`} /></td>}
              <td data-cell="title" className="px-4 h-11 py-2 border-b border-[#e0e0e0] [overflow-wrap:anywhere]"><div style={{ paddingLeft: depth(t.path) * 20 }} className={depth(t.path) ? 'border-l border-[#c6c6c6] ml-1' : ''}><span title={dev ? undefined : t.path} className={`text-[#161616] ${depth(t.path) ? 'pl-2' : ''}`}>{wordName(t.term)}</span>{dev && <div title={t.path} className={`font-mono text-[12px] text-[#525252] ${depth(t.path) ? 'pl-2' : ''}`}>{t.path}</div>}{t.valueSet ? <div className={`text-[12px] text-[#525252] truncate max-w-[320px] ${depth(t.path) ? 'pl-2' : ''}`}>Values from {t.valueSet.name}</div> : t.values?.length > 0 && <div title={t.values.join(', ')} className={`text-[12px] text-[#525252] truncate max-w-[320px] ${depth(t.path) ? 'pl-2' : ''}`}>{t.values.slice(0, 6).join(', ')}{t.values.length > 6 ? ` and ${t.values.length - 6} more` : ''}</div>}</div></td>
              <Td>{t.aggregate ? 'Total over a list' : String(t.path).endsWith('[]') ? 'List' : TYPE_NAME[t.type] || t.type}{t.unit ? ` · ${t.unit}` : ''}</Td>
              <Td className="!whitespace-normal">{requested ? <span className="text-[#8a3800]">Asked from IT</span> : <span title={t.description || undefined} className="text-[#525252] line-clamp-2">{t.description || '—'}</span>}</Td>
              <Td className="!whitespace-normal">{by.length ? <span className="flex flex-wrap gap-x-3 gap-y-1" onClick={e => e.stopPropagation()}>{by.slice(0, 2).map((u: any) => <Chip key={u.id} item={{ kind: u.kind, id: u.id, name: u.name, href: u.href }} />)}{by.length > 2 && <span className="text-[#525252]">and {by.length - 2} more</span>}</span> : <span className="text-[#6f6f6f]">Not used by any rule</span>}</Td>
              {mayEdit && <Td className="whitespace-nowrap">{del.isRemoved(t) ? <RemovedCell onUndo={() => del.undo(t)} /> : <><button aria-label={`Edit ${(t.term || '')}`} className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8] disabled:text-[#8d8d8d]" disabled={del.isBusy(t)} onClick={e => { e.stopPropagation(); edit(t); }}>Edit</button><button aria-label={`Remove ${(t.term || '')}`} className="h-8 px-3 text-[#da1e28] hover:bg-[#fff1f1] disabled:text-[#8d8d8d]" disabled={del.isBusy(t) || again.busy} onClick={e => { e.stopPropagation(); removeAll([t]); }}>Remove</button></>}</Td>}
            </tr>
          );
        })}
      </Table>
      {again.dialog}
      {(sug as any[]).length > 0 && <>
        <h2 className="text-[16px] text-[#161616] !mt-8">Seen in real requests, not named yet</h2>
        <Table head={['Field', { label: 'Example', width: '30%' }, { label: '', width: '110px' }]}>{(sug as any[]).slice(0, 30).map(s => <tr key={s.path}><Td mono className="!whitespace-normal break-all">{s.path}</Td><Td mono className="max-w-0 truncate"><span title={String(s.example)}>{String(s.example)}</span></Td><Td>{mayAdd && <button className="h-8 px-3 text-[#0f62fe] hover:bg-[#e8e8e8]" aria-label={`Name ${s.path}`} onClick={() => { save.reset(); setF({ ...blankT, path: s.path, type: s.type }); setMore(false); setAddOpen(true); }}>Name it</button>}</Td></tr>)}</Table>
      </>}
    </div>
  );
}
