'use client';
import { useCan, usePerms, ruleArea } from '@/lib/perms';
import { useAuth } from '@/lib/store';
import { rememberTopic } from '@/lib/carry';
import { browserPath } from '@/lib/tenant-path';
import { toastRemoved, toastChanged } from '@/lib/listRemove';
import { OverflowMenu } from '@/components/ui/frame';
import { LifecycleBar, stageOf } from '@/components/ui/Lifecycle';
import { UrlCopy, callUrl } from '@/components/pipeline/ApiAddress';
import { DraftLine } from '@/components/DraftLine';
import { kindName } from '@/lib/kinds';
import { LinksBar } from '@/components/links/Links';
import { fmtTime, Modal } from '@/components/pipeline/ui';
import { Select } from '@/components/ui/Select';
import { TestPanel } from '@/components/test/TestPanel';
import { TestBadge } from '@/components/test/TestBadge';

import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { useState, useMemo, useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Send, Sparkles, BookOpen, History, Settings, Code2, ListChecks, Save, Rocket, Lock, Unlock, GitCompare, Check, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { PageContent } from '@/components/layout/AppShell';
import { StatusPill, Pill } from '@/components/ui/Pill';
import { rulesApi, api } from '@/lib/api';
import { TableDesigner } from '@/components/rule/TableDesigner';
import { DecisionTableView } from '@/components/rule/DecisionTableView';
import { useTerms } from '@/lib/terms';
import { GoLive } from '@/components/GoLive';
import { TreeDesigner } from '@/components/rule/TreeDesigner';
import { ScriptingDesigner } from '@/components/rule/ScriptingDesigner';
import { CalcDesigner } from '@/components/rule/CalcDesigner';
import { TopicTestsLine } from '@/components/topic/TopicTests';
import { EditableName } from '@/components/ui/EditableName';
import { LookupDesigner } from '@/components/rule/LookupDesigner';
import { AIAgentDesigner } from '@/components/rule/AIAgentDesigner';
import { ScorecardDesigner } from '@/components/rule/ScorecardDesigner';
import { RuleFlowDesigner } from '@/components/rule/RuleFlowDesigner';
import { SchemaFields, toFields, toSchema, type SField } from '@/components/rule/SchemaFields';
import { PendingLock } from '@/components/PendingLock';
import { Locked, ReadOnly, useReadOnly } from '@/components/rule/ReadOnly';

const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false });

type TabKey = 'definition' | 'schemas' | 'test' | 'api' | 'versions' | 'settings';

const TABS: { key: TabKey; label: string; icon: any }[] = [
  { key: 'definition', label: 'Definition', icon: Code2 },
  { key: 'schemas',    label: 'Schemas',    icon: ListChecks },
  { key: 'test',       label: 'Test',       icon: Send },
  { key: 'api',        label: 'API',        icon: BookOpen },
  { key: 'versions',   label: 'Versions',   icon: History },
  { key: 'settings',   label: 'Settings',   icon: Settings },
];

/** What this person may do with this rule: its area, its product and its own id decide. */
function useRuleRights(rule: any, projectId: string) {
  const { data: topic } = useQuery({ queryKey: ['topic', rule?.topicId], queryFn: () => api.get<any>(`/platform/topics/${rule.topicId}`), enabled: !!rule?.topicId });
  const can = useCan({ projectId: rule?.projectId || projectId });
  const at = { product: topic?.product, topicId: rule?.topicId || undefined, ruleId: rule?.id, tags: rule?.tags || [] };
  // the product is not known yet: nothing is offered before it is
  const known = !!rule && (!rule.topicId || !!topic); const area = ruleArea(rule || {});
  return { topic, mayEdit: known && can(area, 'edit', at), maySubmit: known && can(area, 'submit', at) };
}

export default function RuleDetailPage() {
  const { projectId, ruleId } = useParams<{ projectId: string; ruleId: string }>();
  const qc = useQueryClient();
  // the open tab lives in the URL: /p/{project}/rules/{rule}/{tab}
  const pathname = usePathname() || '';
  const router = useRouter();
  const sp = useSearchParams();
  const seg = pathname.split('/')[5] || sp?.get('tab') || '';
  const tab: TabKey = (seg === 'tests' || seg === 'simulate' ? 'test' : (TABS.some(t => t.key === seg) ? seg : 'definition')) as TabKey;
  const setTab = (t: TabKey) => router.replace(`/p/${projectId}/rules/${ruleId}${t === 'definition' ? '' : `/${t === 'test' ? 'tests' : t}`}`, { scroll: false });

  const { data: rule, isLoading, error: loadError } = useQuery({
    queryKey: ['rule', ruleId],
    queryFn: () => rulesApi.get(ruleId),
    retry: false,
  });

  useEffect(() => { if (rule?.topicId) rememberTopic(projectId, rule.topicId); }, [projectId, rule?.topicId]);
  // ?line=N (from a failing case or an approval): scroll to that line and mark it
  useEffect(() => {
    const n = sp?.get('line'); if (!n || !rule) return;
    let tries = 0; const t = setInterval(() => { const el = document.querySelector<HTMLElement>(`[data-row="${n}"]`); if (el || ++tries > 30) { clearInterval(t); if (el) { el.scrollIntoView({ block: 'center' }); el.style.outline = '2px solid #0f62fe'; el.style.outlineOffset = '-2px'; } } }, 200);
    return () => clearInterval(t);
  }, [sp, rule?.id]);
  // Undo of a removal re-mounts the editor so it shows the restored definition
  const [defRev, setDefRev] = useState(0);
  useEffect(() => { const f = () => setDefRev(n => n + 1); window.addEventListener('xrules:def-restored', f); return () => window.removeEventListener('xrules:def-restored', f); }, []);
  const publish = useMutation({
    mutationFn: () => rulesApi.publish(ruleId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rule', ruleId] }),
  });

  const { topic, mayEdit, maySubmit } = useRuleRights(rule, projectId);
  const me = useAuth(s => s.user);

  if (loadError) return <PageContent><div className="bg-white px-5 py-6 text-[14px] text-[#161616]">This rule is not there or you have no access to its project. <Link href={`/p/${projectId}/rules`}>Rules</Link></div></PageContent>;
  if (isLoading || !rule) {
    return <PageContent><div className="h-9 w-64 bg-[#e0e0e0] mb-4" /><div className="h-64 bg-white" /></PageContent>;
  }

  // read-only: waiting for approval, locked, or not this person's to change (the server refuses the same)
  // a lock binds everybody but the person who set it
  const lockedOut = !!rule.locked && rule.lockedById !== (me as any)?.id;
  const readOnly = rule.reviewState === 'PENDING' || lockedOut || !mayEdit;
  return (
    <PageContent>
      <RuleHead rule={rule} projectId={projectId} topic={topic} readOnly={readOnly} mayEdit={mayEdit} maySubmit={maySubmit} onTests={() => setTab('test')} publish={() => publish.mutate()} publishing={publish.isPending} />

      <CompareModal ruleId={rule.id} currentVersion={rule.version} />

      <UsedIn ruleId={rule.id} home={projectId} />

      <div className="tabs-row mb-6" role="tablist">
        {TABS.filter(t => !(t.key === 'schemas' && ['DECISION_TABLE', 'FORMULA'].includes(String(rule.type || '').toUpperCase()))).map(({ key, label }) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`h-11 px-4 text-[14px] whitespace-nowrap border-b-2 -mb-px ${tab === key ? 'border-[#0f62fe] text-[#161616] font-semibold' : 'border-transparent text-[#525252] hover:text-[#161616]'}`}><span className="inline-grid"><span aria-hidden className="col-start-1 row-start-1 invisible font-semibold">{label}</span><span className="col-start-1 row-start-1">{label}</span></span></button>
        ))}
      </div>

      {rule.reviewState === 'PENDING' && <PendingLock projectId={projectId} targetType="rule" targetId={rule.id} invalidate={['rule', rule.id]} />}
      <ReadOnly when={readOnly} fields={false}>
      {tab === 'definition' && <DefinitionTab key={defRev} rule={rule} projectId={projectId} />}
      {tab === 'schemas'    && <SchemasTab    rule={rule} />}
      </ReadOnly>
      {/* kept mounted so what was typed survives switching tabs */}
      <div className={tab === 'test' ? '' : 'hidden'}>
        <TestPanel projectId={projectId} rule={rule} />
      </div>
      {tab === 'api'        && <ApiTab        rule={rule} />}
      {tab === 'versions'   && <VersionsTab   ruleId={ruleId} />}
      {tab === 'settings'   && <ReadOnly when={readOnly}><SettingsTab rule={rule} /></ReadOnly>}
    </PageContent>
  );
}

// =============================================================================

function DefinitionTab({ rule, projectId }: { rule: any; projectId: string }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (patch: any) => rulesApi.update(rule.id, patch),
    onSuccess: () => { setSaves(n => n + 1); qc.invalidateQueries({ queryKey: ['rule', rule.id] }); },
  });
  const [saves, setSaves] = useState(0);
  const readOnly = useReadOnly();
  // beside a topic's decision or calculation: the topic's test cases, run again after each save
  const withTests = (el: React.ReactNode) => rule.topicId
    ? <div>
        <div className="flex justify-end mb-2"><TopicTestsLine projectId={projectId} topicId={rule.topicId} runKey={saves} staleSince={rule.updatedAt}
          focus={{ id: rule.id, name: rule.name, fields: [...(rule.definition?.outputs || []), ...(rule.definition?.lines || [])].map((o: any) => String(o?.name || '')).filter(Boolean) }} /></div>
        {el}
      </div>
    : el;
  // every keystroke used to PUT straight away; replies could land out of order and leave an older definition saved
  const pending = useRef<any>({});
  const timer = useRef<any>(null);
  // one save at a time, in the order made: a later edit never lands before (and under) an earlier one
  const chain = useRef<Promise<any>>(Promise.resolve());
  const flush = () => { clearTimeout(timer.current); const p = pending.current; pending.current = {}; if (Object.keys(p).length) chain.current = chain.current.catch(() => {}).then(() => save.mutateAsync(p)).catch(() => {}); };
  useEffect(() => () => flush(), []);   // leaving the tab saves what is pending
  // a change that removes anything (row, column, band, condition…) says so and can be undone
  const lastDef = useRef<any>(rule.definition);
  const count = (x: any): number => Array.isArray(x) ? x.length + x.reduce((a, y) => a + count(y), 0) : x && typeof x === 'object' ? Object.values(x).reduce((a: number, y) => a + count(y), 0) : 0;
  const mut = { mutate: (patch: any) => {
    if (readOnly) return;   // nobody can be made to save what the screen does not let them change
    if (patch.definition !== undefined) {
      const prev = lastDef.current; lastDef.current = patch.definition;
      if (prev && count(patch.definition) < count(prev) && !(globalThis as any).__xrUndoShown) {
        (globalThis as any).__xrUndoShown = true; setTimeout(() => { (globalThis as any).__xrUndoShown = false; }, 50);
        toastRemoved(`Removed from ${rule.name}`, async () => { flush(); await chain.current; await rulesApi.update(rule.id, { definition: prev }); await qc.invalidateQueries({ queryKey: ['rule', rule.id] }); window.dispatchEvent(new CustomEvent('xrules:def-restored')); });
      }
    }
    Object.assign(pending.current, patch); clearTimeout(timer.current); timer.current = setTimeout(flush, 500); } };
  const t = String(rule.type || '').toUpperCase();

  if (t === 'DECISION_TABLE') {
    return withTests(<DecisionTableView rule={rule} projectId={projectId} onChange={(def) => mut.mutate({ definition: def })} />);
  }
  if (t === 'DECISION_TREE') {
    return (
      <Locked><TreeDesigner
        definition={rule.definition}
        inputSchema={rule.inputSchema}
        outputSchema={rule.outputSchema}
        onChange={(def) => mut.mutate({ definition: def })}
      /></Locked>
    );
  }
  if (t === 'FORMULA' && (Array.isArray(rule.definition?.lines) || !rule.definition?.code)) {
    return withTests(<CalcDesigner rule={rule} projectId={projectId} onChange={(def) => mut.mutate({ definition: def })} />);
  }
  if (t === 'SCRIPT' || t === 'FORMULA') {
    return (
      <ScriptingDesigner
        definition={rule.definition}
        ruleVariables={rule.ruleVariables}
        onChange={(def) => mut.mutate({ definition: def })}
        onVariablesChange={(vars) => mut.mutate({ ruleVariables: vars })}
      />
    );
  }
  if (t === 'LOOKUP') {
    return (
      <LookupDesigner
        definition={rule.definition}
        onChange={(def) => mut.mutate({ definition: def })}
      />
    );
  }
  if (t === 'AI_AGENT') {
    return (
      <AIAgentDesigner
        definition={rule.definition}
        projectId={projectId}
        inputSchema={rule.inputSchema}
        ruleVariables={rule.ruleVariables}
        onChange={(def) => mut.mutate({ definition: def })}
      />
    );
  }
  if (t === 'SCORECARD') {
    return (
      <ScorecardDesigner
        definition={rule.definition}
        onChange={(def) => mut.mutate({ definition: def })}
      />
    );
  }
  if (t === 'RULE_FLOW') {
    return (
      <RuleFlowDesigner
        definition={rule.definition}
        onChange={(def) => mut.mutate({ definition: def })}
      />
    );
  }

  if (t === 'NEXT_BEST_OFFER') return <Locked><NextBestOfferDefinition rule={rule} projectId={projectId} onSave={(d) => mut.mutate({ definition: d })} saving={save.isPending} /></Locked>;
  if (t === 'MODEL_CALL') return <Locked><ModelCallDefinition rule={rule} projectId={projectId} onSave={(d) => mut.mutate({ definition: d })} saving={save.isPending} /></Locked>;

  // Fallback raw JSON for any other type
  return <RawJsonDefinition rule={rule} onSave={(d) => mut.mutate({ definition: d })} />;
}

function NextBestOfferDefinition({ rule, projectId, onSave, saving }: { rule: any; projectId: string; onSave: (d: any) => void; saving: boolean }) {
  const [setId, setSetId] = useState<string>(rule.definition?.setId || '');
  const { data: sets = [] } = useQuery({ queryKey: ['offer-sets', projectId], queryFn: () => api.get<any[]>(`/adaptive/offer-sets?project_id=${projectId}`) });
  return (
    <div className="bg-white p-4 max-w-[640px] space-y-3">
      <div className="text-[12px] text-[#525252]">Offer set</div>
      <Dropdown value={setId} placeholder="Choose an offer set" onChange={setSetId} options={(sets as any[]).map(x => ({ value: x.id, label: x.name, hint: `${x.offers} offers · top ${x.topN}` }))} />
      {setId && <Link className="text-[14px] text-[#0f62fe] hover:underline" href={`/p/${projectId}/offers?id=${setId}`}>Open the offer set</Link>}
      <div data-edit><button type="button" disabled={saving || !setId || setId === rule.definition?.setId} onClick={() => onSave({ ...(rule.definition || {}), setId })} className="h-10 px-4 bg-[#0f62fe] text-white text-[14px] disabled:opacity-40">Save</button></div>
    </div>
  );
}

function ModelCallDefinition({ rule, projectId, onSave, saving }: { rule: any; projectId: string; onSave: (d: any) => void; saving: boolean }) {
  const d0 = rule.definition || {};
  const [d, setD] = useState({ model: d0.model || '', version: d0.version ? String(d0.version) : '', forEach: d0.forEach || '', fields: (d0.fields || []).join(', ') });
  const { data: models = [] } = useQuery({ queryKey: ['models', projectId], queryFn: () => api.get<any[]>(`/models?project_id=${projectId}`) });
  const picked = (models as any[]).find(m => m.slug === d.model);
  const { data: versions = [] } = useQuery({ queryKey: ['model-versions', picked?.id], queryFn: () => api.get<any[]>(`/models/${picked.id}/versions`), enabled: !!picked?.id });
  const usable = (versions as any[]).filter(v => ['published', 'retired'].includes(v.status));
  return (
    <div className="card p-5 space-y-4 max-w-3xl">
      <div>
        <label className="label-section block mb-1.5">Model</label>
        <div className="flex flex-wrap gap-1.5">{(models as any[]).map(m => (
          <button key={m.id} type="button" aria-pressed={d.model === m.slug} onClick={() => setD({ ...d, model: m.slug, version: '' })}
            className={`h-8 px-3 text-[13px] border ${d.model === m.slug ? 'bg-[#0f62fe] text-white border-[#0f62fe]' : 'bg-white border-[#c6c6c6] hover:bg-[#e8e8e8]'}`}>{m.name}</button>
        ))}</div>
      </div>
      {d.model && <div>
        <label className="label-section block mb-1.5">Version</label>
        <div className="flex flex-wrap gap-1.5">
          <button type="button" aria-pressed={!d.version} onClick={() => setD({ ...d, version: '' })}
            className={`h-8 px-3 text-[13px] border ${!d.version ? 'bg-[#0f62fe] text-white border-[#0f62fe]' : 'bg-white border-[#c6c6c6] hover:bg-[#e8e8e8]'}`}>Published (follows new publishes)</button>
          {usable.map(v => (
            <button key={v.id} type="button" aria-pressed={d.version === String(v.version)} onClick={() => setD({ ...d, version: String(v.version) })}
              className={`h-8 px-3 text-[13px] border font-mono ${d.version === String(v.version) ? 'bg-[#0f62fe] text-white border-[#0f62fe]' : 'bg-white border-[#c6c6c6] hover:bg-[#e8e8e8]'}`}>v{v.version} · {v.status}</button>
          ))}
        </div>
      </div>}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div><label htmlFor="mc-each" className="label-section block mb-1.5">Predict for each item in (optional)</label><input id="mc-each" className="input w-full font-mono" value={d.forEach} onChange={e => setD({ ...d, forEach: e.target.value })} placeholder="items" /></div>
        <div><label htmlFor="mc-fields" className="label-section block mb-1.5">Input fields (comma separated, optional)</label><input id="mc-fields" className="input w-full font-mono" value={d.fields} onChange={e => setD({ ...d, fields: e.target.value })} placeholder="amount, qty, strategy" /></div>
      </div>
      <button data-edit className="btn-primary disabled:opacity-50" disabled={!d.model || saving}
        onClick={() => onSave({ model: d.model, ...(d.version ? { version: Number(d.version) } : {}), ...(d.forEach ? { forEach: d.forEach } : {}), ...(d.fields.trim() ? { fields: d.fields.split(',').map((x: string) => x.trim()).filter(Boolean) } : {}) })}>Save</button>
    </div>
  );
}

function RawJsonDefinition({ rule, onSave }: { rule: any; onSave: (d: any) => void }) {
  const readOnly = useReadOnly();
  const [val, setVal] = useState(JSON.stringify(rule.definition || {}, null, 2));
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="card overflow-hidden">
      <div className="px-4 py-2.5 border-b border-border flex items-center justify-between">
        <span className="label-section">{rule.type?.toLowerCase().replace('_', ' ')} · raw json</span>
        {!readOnly && <button className="btn-ghost text-xs" onClick={() => {
          try { onSave(JSON.parse(val)); setError(null); } catch (e: any) { setError(e.message); }
        }}>Save</button>}
      </div>
      <MonacoEditor
        height="540px"
        language="json"
        value={val}
        onChange={(v) => setVal(v || '')}
        options={{ readOnly, minimap: { enabled: false }, fontSize: 13 }}
      />
      {error && <div className="px-4 py-2 pill pill-danger m-3">{error}</div>}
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
    try { setInF(toFields(JSON.parse(inJ))); setOutF(toFields(JSON.parse(outJ))); setMode(m); } catch (e: any) { setErr('JSON is not valid — ' + e.message); }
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
      <div className="flex items-center gap-3">
        <div className="flex border border-[#c6c6c6]">
          {(['fields', 'json'] as const).map(m => (
            <button key={m} className={`h-8 px-3 text-[13px] ${mode === m ? 'bg-[#161616] text-white' : 'text-[#525252] hover:bg-[#f4f4f4]'}`} onClick={() => mode !== m && switchMode(m)}>{m === 'fields' ? 'Fields' : 'JSON'}</button>
          ))}
        </div>
        {err && <span className="text-[13px] text-[#da1e28] truncate">{err}</span>}
        <div className="ml-auto flex items-center gap-3">
          {savedAt && !mut.isPending && <span className="text-[13px] text-[#24a148] flex items-center gap-1"><Check className="h-4 w-4" /> Saved</span>}
          {!readOnly && <button className="btn-primary" onClick={() => mut.mutate()} disabled={mut.isPending}><Save className="h-3.5 w-3.5" />{mut.isPending ? 'Saving' : 'Save'}</button>}
        </div>
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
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

function VersionsTab({ ruleId }: { ruleId: string }) {
  const { data: versions = [] } = useQuery({ queryKey: ['rule-versions', ruleId], queryFn: () => rulesApi.versions(ruleId) });
  const [all, setAll] = useState(false);
  if (!versions.length) return <div className="bg-white border border-[#e0e0e0] px-5 py-8 text-[14px] text-[#525252]">No published versions yet</div>;
  // versions whose content is the same as the one before them add nothing; fold them into it
  const sorted = [...(versions as any[])].sort((a, b) => b.version - a.version);
  const key = (v: any) => JSON.stringify(v.definition ?? null);
  const rows = sorted.map((v, i) => ({ ...v, same: sorted.slice(i + 1).find(o => v.definition !== undefined && key(o) === key(v))?.version }));
  const isPub = (v: any) => String(v.status).toLowerCase() === 'published';
  // only the newest published version is live; the older published ones were live before it
  const liveV = Math.max(0, ...rows.filter(isPub).map(r => r.version));
  const shown = all ? rows : rows.filter(r => !r.same || isPub(r));
  const hidden = rows.length - shown.length;
  return (
    <div className="space-y-2">
      <div className="bg-white border border-[#e0e0e0]">
        <div className="grid grid-cols-[90px_130px_1fr_170px] bg-[#e0e0e0] text-[12px] font-semibold"><div className="px-4 h-10 flex items-center">Version</div><div className="px-4 h-10 flex items-center">Status</div><div className="px-4 h-10 flex items-center">Change</div><div className="px-4 h-10 flex items-center justify-end">Published</div></div>
        {shown.map((v: any) => (
          <div key={v.id} className="grid grid-cols-[90px_130px_1fr_170px] border-t border-[#e0e0e0] text-[14px]">
            <div className="px-4 py-3 tabular-nums">v{v.version}</div>
            <div className="px-4 py-3">{isPub(v) && v.version !== liveV ? <Pill tone="subtle">Was live</Pill> : <StatusPill status={v.status} />}</div>
            <div className="px-4 py-3 text-[#525252]">{v.same ? `Same content as v${v.same}` : v.message && !/^Version \d+$/.test(v.message) ? v.message : isPub(v) ? `Went live${v.author?.name ? ` · ${v.author.name}` : ''}` : '—'}</div>
            <div className="px-4 py-3 text-right text-[13px] text-[#525252] tabular-nums">{fmtTime(v.createdAt)}</div>
          </div>
        ))}
      </div>
      {(hidden > 0 || all) && <button className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setAll(!all)}>{all ? 'Hide versions with no change' : `Show ${hidden} version${hidden === 1 ? '' : 's'} with no change`}</button>}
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
    <div className="card p-4 space-y-4">
      <dl className="grid grid-cols-[120px_minmax(0,1fr)] gap-y-2 text-[14px] max-w-md m-0">
        <dt className="text-[#525252]">Slug</dt><dd className="m-0 font-mono">{rule.slug}</dd>
        <dt className="text-[#525252]">Engine</dt><dd className="m-0">{rule.engine}</dd>
      </dl>
      <div>
        <label htmlFor="rs-tags" className="label-section block mb-1.5">Tags</label>
        <div className="flex gap-2 max-w-md">
          <input id="rs-tags" className="input flex-1" placeholder="e.g. pricing, kyc" value={tags} onChange={e => setTags(e.target.value)} />
          <button data-edit className="btn-primary disabled:opacity-40" disabled={!tagsDirty || saveTags.isPending} onClick={() => saveTags.mutate()}>Save tags</button>
        </div>
      </div>
      <div className="pt-4 border-t border-border flex items-center gap-2">
        {archived ? (
          <><span className="text-sm text-subtle">This rule is archived.</span>
            <button data-edit className="btn-outline" onClick={() => setStatus.mutate('draft')} disabled={setStatus.isPending}>Restore as draft</button></>
        ) : confirm ? (
          <><span className="text-sm">Archive {rule.name}? Flows that call it keep their pinned version.</span>
            <button className="btn-outline text-danger border-danger/30 hover:bg-danger/10" onClick={() => setStatus.mutate('archived')} disabled={setStatus.isPending}>Archive</button>
            <button className="btn-ghost" onClick={() => setConfirm(false)}>Cancel</button></>
        ) : (
          <button data-edit className="btn-outline text-danger border-danger/30 hover:bg-danger/10" onClick={() => setConfirm(true)}>Archive rule</button>
        )}
        {setStatus.error && <span className="pill pill-danger">{(setStatus.error as any).message}</span>}
      </div>
    </div>
  );
}


function CompareModal({ ruleId, currentVersion }: { ruleId: string; currentVersion: number }) {
  const [open, setOpen] = useState(false);
  const [a, setA] = useState(1);
  const [b, setB] = useState(currentVersion);
  const [data, setData] = useState<any>(null);
  const { data: versions = [] } = useQuery({ queryKey: ['rule-versions', ruleId], queryFn: () => rulesApi.versions(ruleId), enabled: open });
  const nums = useMemo(() => Array.from(new Set([...(versions as any[]).map(v => v.version), currentVersion])).sort((x, y) => y - x), [versions, currentVersion]);

  useEffect(() => {
    const on = (e: any) => { if (e.detail?.ruleId === ruleId) { setOpen(true); setData(null); } };
    window.addEventListener('xrules:open-compare', on);
    return () => window.removeEventListener('xrules:open-compare', on);
  }, [ruleId]);
  useEffect(() => { if (open) setB(currentVersion); }, [open, currentVersion]);
  useEffect(() => { if (open && a !== b) api.get<any>(`/rules/${ruleId}/compare?a=${a}&b=${b}`).then(setData).catch(() => setData(null)); }, [open, a, b, ruleId]);

  if (!open) return null;
  return (
    <Modal title="Compare versions" wide="xl" onClose={() => setOpen(false)}>
      <div className="flex items-end gap-3">
        <div><div className="text-[12px] text-[#525252] mb-1.5">From</div>
          <Select aria-label="From version" className="w-32" value={a} onChange={e => setA(Number(e.target.value))}>{nums.map(n => <option key={n} value={n}>v{n}</option>)}</Select></div>
        <div><div className="text-[12px] text-[#525252] mb-1.5">To</div>
          <Select aria-label="To version" className="w-32" value={b} onChange={e => setB(Number(e.target.value))}>{nums.map(n => <option key={n} value={n}>v{n}</option>)}</Select></div>
        {a === b && <span className="text-[14px] text-[#525252] pb-2">Same version</span>}
      </div>
      {data?.diff?.definition && (
        <div>
          <div className="text-[12px] text-[#525252] mb-1.5">Changes ({data.diff.definition.length})</div>
          <ul className="space-y-1 font-mono text-[12px]">
            {data.diff.definition.map((d: any, i: number) => (
              <li key={i} className={d.op === 'add' ? 'text-[#198038]' : d.op === 'remove' ? 'text-[#da1e28]' : 'text-[#8e6a00]'}>[{d.op}] {d.path}</li>
            ))}
          </ul>
        </div>
      )}
      {data && <div className="grid grid-cols-2 gap-4 font-mono text-[12px]">
        <div><div className="text-[12px] text-[#525252] mb-1.5 font-sans">v{a}</div><pre className="bg-[#f4f4f4] p-3 whitespace-pre-wrap max-h-[50vh] overflow-auto">{JSON.stringify(data.a?.definition, null, 2)}</pre></div>
        <div><div className="text-[12px] text-[#525252] mb-1.5 font-sans">v{b}</div><pre className="bg-[#f4f4f4] p-3 whitespace-pre-wrap max-h-[50vh] overflow-auto">{JSON.stringify(data.b?.definition, null, 2)}</pre></div>
      </div>}
    </Modal>
  );
}


// a draft of a rule that was live can be thrown away: the rule goes back to the live version
function DiscardDraft({ rule }: { rule: any }) {
  const qc = useQueryClient();
  const [ask, setAsk] = useState(false);
  const { data: versions = [] } = useQuery({ queryKey: ['rule-versions', rule.id], queryFn: () => rulesApi.versions(rule.id) });
  const live = Math.max(0, ...(versions as any[]).filter(v => String(v.status).toLowerCase() === 'published').map(v => v.version));
  const go = useMutation({ mutationFn: () => api.post<any>(`/rules/${rule.id}/discard-draft`, {}), onSuccess: () => { setAsk(false); qc.invalidateQueries({ queryKey: ['rule', rule.id] }); qc.invalidateQueries({ queryKey: ['rule-versions', rule.id] }); if (rule.topicId) qc.invalidateQueries({ queryKey: ['topic', rule.topicId] }); } });
  if (!live) return null;
  return (<>
    <button className="h-10 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setAsk(true)}>Discard draft</button>
    {ask && <Modal title="Discard draft" danger onClose={() => setAsk(false)} onSubmit={() => go.mutate()} submitLabel={go.isPending ? 'Discarding' : 'Discard draft'} submitDisabled={go.isPending} error={go.error ? String((go.error as any).message) : null}>
      <p>The changes since v{live} are removed and {rule.name} goes back to v{live}, which stays live.</p>
    </Modal>}
  </>);
}

const KIND: Record<string, string> = { DECISION_TABLE: 'Who qualifies', DECISION_TREE: 'Who qualifies', FORMULA: 'Calculation', SCORECARD: 'Scorecard', SCRIPT: 'Script', LOOKUP: 'Lookup', MODEL_CALL: 'Model', AI_AGENT: 'AI agent' };
function RuleHead({ rule, projectId, topic, readOnly, mayEdit, maySubmit, onTests, publish, publishing }: { rule: any; projectId: string; topic?: any; readOnly: boolean; mayEdit: boolean; maySubmit: boolean; onTests: () => void; publish: () => void; publishing: boolean }) {
  const qc = useQueryClient(); const perms = usePerms(); const me = useAuth(s => s.user);
  const st = String(rule.status).toLowerCase();
  // models (scorecards, model calls): Validation signs off before the approver decides
  const { data: revs = [] } = useQuery({ queryKey: ['reviews', projectId], queryFn: () => api.get<any[]>(`/platform/reviews?project_id=${projectId}`), enabled: rule.reviewState === 'PENDING' });
  const pendingRev = (revs as any[]).find(r => r.targetId === rule.id && r.status === 'PENDING');
  const needsSignOff = /SCORECARD|MODEL/.test(String(rule.type).toUpperCase()) && !pendingRev?.signedOffAt;
  return (<>
    <div className="page-head">
      <div className="flex flex-wrap items-center gap-x-2 text-[13px] mb-2">
        {rule.topicId
          ? <><Link href={`/p/${projectId}/topics`} className="text-[#0f62fe] hover:underline">Products</Link><span className="text-[#6f6f6f]">/</span><Link href={`/p/${projectId}/topics/${rule.topicId}`} className="text-[#0f62fe] hover:underline">{topic?.name || 'Product'}</Link></>
          : <Link href={`/p/${projectId}/rules`} className="text-[#0f62fe] hover:underline">Rules</Link>}
      </div>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex-1 min-w-[min(100%,320px)]">
          <h1 className="m-0 text-[28px] leading-9 font-normal text-[#161616] break-words"><EditableName name={rule.name} canEdit={!readOnly} label="Rule name" className="text-[28px] leading-9"
            onSave={async n => { await rulesApi.update(rule.id, { name: n }); qc.invalidateQueries({ queryKey: ['rule', rule.id] }); if (rule.topicId) qc.invalidateQueries({ queryKey: ['topic', rule.topicId] }); }} /></h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[#525252]">
            <span>{kindName(rule.type)}</span><span className="text-[#c6c6c6]">|</span>
            <DraftLine ruleId={rule.id} status={st} version={rule.version} />
            {rule.locked && <><span className="text-[#c6c6c6]">|</span><span className="text-[#8a3800]">Locked</span></>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {!rule.topicId && <TestBadge targetType="rule" targetId={rule.id} onOpen={onTests} changedAt={rule.updatedAt} />}
          {mayEdit && st === 'draft' && !rule.locked && rule.reviewState !== 'PENDING' && <DiscardDraft rule={rule} />}
          <OverflowMenu items={[
            { label: 'Compare versions', onClick: () => window.dispatchEvent(new CustomEvent('xrules:open-compare', { detail: { ruleId: rule.id } })) },
            { label: rule.locked ? 'Unlock' : 'Lock', hidden: rule.locked && rule.lockedById !== (me as any)?.id ? !perms.admin : !mayEdit, onClick: async () => { await api.patch(rule.locked ? `/rules/${rule.id}/unlock` : `/rules/${rule.id}/lock`); qc.invalidateQueries({ queryKey: ['rule', rule.id] }); } },
            { label: 'Delete rule', danger: true, hidden: !mayEdit || !perms.admin, onClick: async () => {
              const r: any = await api.del<any>(`/rules/${rule.id}`); qc.invalidateQueries({ queryKey: ['rules'] });
              const ref = r?.deletedItem;
              const here = window.location.href;
              toastChanged(`Deleted rule ${rule.name}`, undefined, ref ? async () => { await api.post('/tenant/deleted/restore', { ref }); window.location.href = here; } : undefined);
              window.history.length > 1 ? window.history.back() : (window.location.href = browserPath('/'));
            } },
          ]} />
          <div className="min-w-[180px] flex justify-end">
          {rule.topicId && st !== 'published' && rule.reviewState !== 'PENDING'
            ? maySubmit && <Link href={`/p/${projectId}/topics/${rule.topicId}?step=approval`} className="h-10 pl-4 pr-8 inline-flex items-center text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline">Submit for approval</Link>
            : (maySubmit || rule.reviewState === 'PENDING') && <GoLive submitLabel={/SCORECARD|MODEL/.test(String(rule.type).toUpperCase()) ? 'Submit for validation' : 'Submit for approval'} targetType="rule" targetId={rule.id} reviewState={rule.reviewState} onPublish={publish} publishing={publishing} disabled={rule.locked} invalidate={[['rule', rule.id]]} />}
          </div>
        </div>
      </div>
      <div className="mt-3"><LifecycleBar stage={stageOf({ status: rule.status, pendingReview: rule.reviewState === 'PENDING', approved: rule.reviewState === 'APPROVED' })}
        waitingOn={rule.reviewState === 'PENDING' ? (needsSignOff ? 'Validation' : 'approver') : st === 'published' ? undefined : 'you'} /></div>
    </div>
      {rule.description && <p className="text-[14px] text-[#525252] mb-2">{rule.description}</p>}
      <div className="mb-5"><LinksBar kind="rule" id={rule.id} name={rule.name} href={`/p/${projectId}/rules/${rule.id}`} /></div>
  </>);
}

/** Where this rule is used: flows and REST API operations, as plain links on one line. */
function UsedIn({ ruleId, home }: { ruleId: string; home?: string }) {
  const { data } = useQuery({ queryKey: ['used-by', 'rule', ruleId], queryFn: () => api.get<any>(`/rules/${ruleId}/used-by`), enabled: !!ruleId });
  if (!data || (!data.flows?.length && !data.operations?.length)) return null;
  const name = (x: any) => `${x.name || x.slug}${x.project?.slug && x.project.slug !== home ? ` · ${x.project.name}` : ''}`;
  return (
    <div className="mb-4 text-[14px] text-[#525252] flex flex-wrap gap-x-6 gap-y-2">
      {data.flows.length > 0 && <span>Used in {data.flows.map((f: any, i: number) => <span key={f.id}>{i ? ', ' : ''}<Link href={(f.project?.id || f.projectId) ? `/p/${f.project?.id || f.projectId}/flows/${f.id}` : `/flows/${f.id}`} className="text-[#0f62fe] hover:underline">{name(f)}</Link></span>)}</span>}
      {data.operations.length > 0 && <span>REST API {data.operations.map((o: any, i: number) => <span key={o.id}>{i ? ', ' : ''}<Link href={`/apis/${o.spec.id}`} className="text-[#0f62fe] hover:underline">{o.method} {o.spec.basePath}/v{o.spec.version}{o.path}</Link></span>)}</span>}
    </div>
  );
}

/** Editor with the test strip beside it (wide) or below it (narrow). The layout only switches while nothing in the
 *  editor has the focus, so a pane resize never moves the boxes under the caret mid-typing. */
