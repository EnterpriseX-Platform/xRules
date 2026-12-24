'use client';
// What is set once or looked up rarely about a rule: what it is and where it is used, its API address, its schemas, its
// tags and archiving. Opened from the "..." menu; the addresses these had as tabs (/api, /schemas, /settings) open it too.
import { useState } from 'react';
import Link from 'next/link';
import dynamic from 'next/dynamic';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { api, rulesApi } from '@/lib/api';
import { moreHidden } from '@/lib/pick';
import { kindName } from '@/lib/kinds';
import type { DetailsPart } from '@/lib/rule-page';
import { UrlCopy, callUrl } from '@/components/pipeline/ApiAddress';
import { Modal } from '@/components/pipeline/ui';
import { TabRow } from '@/components/ui/frame';
import type { LinkItem } from '@/components/links/Links';
import { RuleDates } from './Dates';
import { Locked, ReadOnly, useReadOnly } from './ReadOnly';
import { SchemaFields, toFields, toSchema, type SField } from './SchemaFields';

const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false });

export function RuleDetails({ rule, projectId, part, readOnly, onPart, onClose }: { rule: any; projectId: string; part: DetailsPart; readOnly: boolean; onPart: (p: DetailsPart) => void; onClose: () => void }) {
  // tables and calculations work their schemas out from their lines, so the tab is there only when the address asks for it
  const own = ['DECISION_TABLE', 'FORMULA'].includes(String(rule.type || '').toUpperCase());
  return (
    <Modal title="Details" wide onClose={onClose}>
      <nav aria-label="Details"><TabRow tab={part} onTab={k => onPart(k as DetailsPart)} tabs={[{ key: 'about', label: 'About' }, { key: 'api', label: 'API' }, { key: 'schemas', label: 'Schemas', hidden: own && part !== 'schemas' }, { key: 'settings', label: 'Settings' }]} /></nav>
      {part === 'about' && <About rule={rule} projectId={projectId} />}
      {part === 'api' && <ApiTab rule={rule} />}
      {part === 'schemas' && <ReadOnly when={readOnly} fields={false}><SchemasTab rule={rule} /></ReadOnly>}
      {part === 'settings' && <ReadOnly when={readOnly}><SettingsTab rule={rule} /></ReadOnly>}
    </Modal>
  );
}

const A = 'text-[#0f62fe] hover:underline break-words';
/** What the rule is, what it reads and who reads it. */
function About({ rule, projectId }: { rule: any; projectId: string }) {
  const { data: links } = useQuery({ queryKey: ['links', 'decision', rule.id], queryFn: () => api.get<any>(`/platform/links/rule/${rule.id}`) });
  const { data: used } = useQuery({ queryKey: ['used-by', 'rule', rule.id], queryFn: () => api.get<any>(`/rules/${rule.id}/used-by`) });
  const [all, setAll] = useState(false);
  const uses: LinkItem[] = links?.uses || []; const shown = all ? uses : uses.slice(0, 10);
  // a flow or an API of another project carries that project's name
  const name = (x: any) => `${x.name || x.slug}${x.project?.slug && x.project.slug !== projectId ? ` · ${x.project.name}` : ''}`;
  const readers: { key: string; href?: string; name: string; what: string }[] = [
    ...((links?.usedBy || []) as LinkItem[]).filter(u => u.kind === 'decision').map(u => ({ key: `d${u.id}`, href: u.href, name: u.name, what: 'rule' })),
    ...(used?.flows || []).map((f: any) => ({ key: `f${f.id}`, href: (f.project?.id || f.projectId) ? `/p/${f.project?.id || f.projectId}/flows/${f.id}` : `/flows/${f.id}`, name: name(f), what: 'flow' })),
    ...(used?.operations || []).map((o: any) => ({ key: `o${o.id}`, href: `/apis/${o.spec.id}`, name: `${o.method} ${o.spec.basePath}/v${o.spec.version}${o.path}`, what: 'REST API' }))];
  const hidden: number = used?.hidden || 0;
  const H = ({ children }: { children: React.ReactNode }) => <h3 className="m-0 mb-2 text-[14px] font-semibold text-[#161616]">{children}</h3>;
  const row = (key: string, href: string | undefined, text: string, what: string) => <li key={key} className="py-1 flex gap-3"><span className="min-w-0 flex-1">{href ? <Link className={A} href={href}>{text}</Link> : text}</span><span className="text-[#525252] shrink-0">{what}</span></li>;
  return (
    <div className="space-y-6">
      {rule.description && <p className="m-0 text-[14px] text-[#161616] whitespace-pre-wrap">{rule.description}</p>}
      <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-y-2 text-[14px] m-0">
        <dt className="text-[#525252]">Kind</dt><dd className="m-0">{kindName(rule.type)}</dd>
        <dt className="text-[#525252]">Slug</dt><dd className="m-0 font-mono break-all">{rule.slug}</dd>
        <dt className="text-[#525252]">Engine</dt><dd className="m-0">{rule.engine}</dd>
        {links?.checks?.total > 0 && <><dt className="text-[#525252]">Its own cases</dt><dd className={`m-0 ${links.checks.fail ? 'text-[#da1e28]' : ''}`}>{links.checks.pass} of {links.checks.total} pass</dd></>}
      </dl>
      <section><H>Reads{uses.length ? ` (${uses.length})` : ''}</H>
        {uses.length ? <ul className="m-0 p-0 list-none">{shown.map(u => row(`${u.kind}${u.id}`, u.href, u.name, u.kind === 'word' ? (u.note === 'requested' ? 'asked from IT' : 'data') : u.kind === 'data' ? 'data set' : 'rule'))}</ul> : links && <div className="text-[#525252]">Nothing</div>}
        {uses.length > shown.length && <button type="button" className="h-8 text-[#0f62fe] hover:underline" onClick={() => setAll(true)}>Show all {uses.length}</button>}</section>
      <section><H>Used by{readers.length + hidden ? ` (${readers.length + hidden})` : ''}</H>
        {readers.length ? <ul className="m-0 p-0 list-none">{readers.map(r => row(r.key, r.href, r.name, r.what))}</ul> : links && used && !hidden && <div className="text-[#525252]">Not used anywhere yet</div>}
        {hidden > 0 && <div className="py-1 text-[#525252]">{moreHidden(hidden, readers.length)}</div>}</section>
    </div>
  );
}

function SchemasTab({ rule }: { rule: any }) {
  const qc = useQueryClient();
  const readOnly = useReadOnly();
  const [inF, setInF] = useState<SField[]>(() => toFields(rule.inputSchema));
  const [outF, setOutF] = useState<SField[]>(() => toFields(rule.outputSchema));
  const [mode, setMode] = useState<'fields' | 'json'>('fields');
  const [inJ, setInJ] = useState('');
  const [outJ, setOutJ] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const toJson = () => { setInJ(JSON.stringify(toSchema(inF, rule.inputSchema), null, 2)); setOutJ(JSON.stringify(toSchema(outF, rule.outputSchema), null, 2)); };
  const switchMode = (m: 'fields' | 'json') => {
    setErr(null);
    if (m === 'json') { toJson(); setMode(m); return; }
    try { setInF(toFields(JSON.parse(inJ))); setOutF(toFields(JSON.parse(outJ))); setMode(m); } catch (e: any) { setErr(`This is not valid JSON: ${e.message}`); }
  };
  const mut = useMutation({
    mutationFn: () => {
      let i: any, o: any;
      if (mode === 'json') { i = JSON.parse(inJ); o = JSON.parse(outJ); } else { i = toSchema(inF, rule.inputSchema); o = toSchema(outF, rule.outputSchema); }
      return rulesApi.update(rule.id, { inputSchema: i, outputSchema: o });
    },
    onMutate: () => setErr(null),
    onSuccess: () => { setSavedAt(Date.now()); qc.invalidateQueries({ queryKey: ['rule', rule.id] }); },
    onError: (e: any) => setErr(e.message),
  });
  const box = (title: string, f: SField[], setF: (x: SField[]) => void, j: string, setJ: (x: string) => void) => (
    <div className="card overflow-hidden">
      <div className="px-4 h-11 flex items-center border-b border-border text-[14px] font-semibold text-[#161616]">{title}</div>
      {mode === 'fields' ? <Locked><SchemaFields fields={f} onChange={x => { setF(x); setSavedAt(null); }} /></Locked>
        : <MonacoEditor height="420px" language="json" value={j} onChange={v => { setJ(v || ''); setSavedAt(null); }} options={{ readOnly, minimap: { enabled: false }, fontSize: 13 }} />}
    </div>
  );
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex border border-[#c6c6c6]">
          {(['fields', 'json'] as const).map(m => (
            <button key={m} className={`h-8 px-3 text-[13px] ${mode === m ? 'bg-[#edf5ff] text-[#0043ce] font-semibold' : 'text-[#525252] hover:bg-[#f4f4f4]'}`} onClick={() => mode !== m && switchMode(m)}>{m === 'fields' ? 'Fields' : 'JSON'}</button>
          ))}
        </div>
        <div className="ml-auto flex items-center gap-3">
          {savedAt && !mut.isPending && <span className="text-[13px] text-[#24a148] flex items-center gap-1"><Check className="h-4 w-4" /> Saved</span>}
          {!readOnly && <button className="btn-primary" onClick={() => mut.mutate()} disabled={mut.isPending}>{mut.isPending ? 'Saving' : 'Save schemas'}</button>}
        </div>
      </div>
      {err && <div role="alert" className="text-[14px] text-[#da1e28] break-words">{err}</div>}
      <div className="space-y-4">
        {box('Input', inF, setInF, inJ, setInJ)}
        {box('Output', outF, setOutF, outJ, setOutJ)}
      </div>
    </div>
  );
}

function ApiTab({ rule }: { rule: any }) {
  // Outside systems call a rule through a REST API (Integration › REST APIs) with a key that may call that API.
  const { data } = useQuery({ queryKey: ['used-by', 'rule', rule.id], queryFn: () => api.get<any>(`/rules/${rule.id}/used-by`) });
  const [tenant] = useState(() => { try { return JSON.parse(localStorage.getItem('xrules-auth') || '{}')?.state?.workspace?.slug || ''; } catch { return ''; } });
  const sample: Record<string, any> = {};
  ((rule.definition as any)?.inputs || []).forEach((c: any) => { if (c?.name) sample[c.name] = c.type === 'number' ? 0 : ''; });
  const ops: any[] = data?.operations || [];
  const direct = callUrl(`/${tenant}/v1/decisions/${rule.alias || rule.slug}`);
  return (
    <div className="space-y-4">
      {String(rule.status).toUpperCase() === 'PUBLISHED' && <div className="card p-4"><UrlCopy url={direct} /></div>}
      {ops.length === 0 && (
        <div className="card p-4 flex items-center justify-between gap-4">
          <div className="text-[14px] text-[#161616]">No REST API calls {rule.name} yet</div>
          <Link href="/apis" className="h-10 px-3 inline-flex items-center text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">Add it to a REST API</Link>
        </div>
      )}
      {ops.map((o: any) => {
        const url = callUrl(`/${tenant}/v${o.spec.version}/decisions${o.spec.basePath === 'decisions' ? '' : `/${o.spec.basePath}`}`);
        const curl = `curl -X ${o.method} '${url}' \\\n  -H 'Content-Type: application/json' \\\n  -H 'X-API-Key: YOUR_API_KEY'${o.method === 'GET' ? '' : ` \\\n  -d '${JSON.stringify(sample)}'`}`;
        return (
          <div key={o.id} className="card p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="font-mono text-[14px] break-all"><span className="text-[#0f62fe]">{o.method}</span> {url}</div>
              <Link href={`/apis/${o.spec.id}`} className="btn-ghost">Open API</Link>
            </div>
            <pre className="p-3 overflow-x-auto text-xs font-mono text-text bg-[#f4f4f4] m-0">{curl}</pre>
          </div>
        );
      })}
    </div>
  );
}

function SettingsTab({ rule }: { rule: any }) {
  const qc = useQueryClient();
  const [tags, setTags] = useState((rule.tags || []).join(', '));
  const [confirm, setConfirm] = useState(false);
  const refresh = () => { qc.invalidateQueries({ queryKey: ['rule'] }); qc.invalidateQueries({ queryKey: ['rules'] }); };
  const saveTags = useMutation({ mutationFn: () => rulesApi.update(rule.id, { tags: tags.split(',').map((t: string) => t.trim()).filter(Boolean) }), onSuccess: refresh });
  const setStatus = useMutation({ meta: { silent: true }, mutationFn: (status: string) => rulesApi.update(rule.id, { status }), onSuccess: () => { setConfirm(false); refresh(); } });
  const archived = String(rule.status).toLowerCase() === 'archived';
  const tagsDirty = tags !== (rule.tags || []).join(', ');
  return (
    <div className="space-y-4">
      <RuleDates rule={rule} />
      <div>
        <label htmlFor="rs-tags" className="block text-[12px] text-[#525252] mb-1.5">Tags</label>
        <div className="flex gap-2 max-w-md">
          <input id="rs-tags" className="input flex-1" placeholder="pricing, kyc" value={tags} onChange={e => setTags(e.target.value)} />
          <button data-edit className="btn-primary disabled:opacity-40" disabled={!tagsDirty || saveTags.isPending} onClick={() => saveTags.mutate()}>Save tags</button>
        </div>
      </div>
      <div className="pt-4 border-t border-border flex flex-wrap items-center gap-2 text-[14px]">
        {archived ? (
          <><span className="text-[#525252]">This rule is archived</span>
            <button data-edit className="btn-outline" onClick={() => setStatus.mutate('draft')} disabled={setStatus.isPending}>Restore as draft</button></>
        ) : confirm ? (
          <><span>Archive {rule.name}? Flows that call it keep their pinned version.</span>
            <button className="btn-outline text-danger border-danger/30 hover:bg-danger/10" onClick={() => setStatus.mutate('archived')} disabled={setStatus.isPending}>Archive</button>
            <button className="btn-ghost" onClick={() => setConfirm(false)}>Cancel</button></>
        ) : (
          <button data-edit className="btn-outline text-danger border-danger/30 hover:bg-danger/10" onClick={() => setConfirm(true)}>Archive rule</button>
        )}
        {setStatus.error && <span role="alert" className="text-[#da1e28]">{(setStatus.error as any).message}</span>}
      </div>
    </div>
  );
}
