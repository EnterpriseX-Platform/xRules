'use client';
import { DraftLine } from '@/components/DraftLine';
import { kindName } from '@/lib/kinds';
import { LinksBar } from '@/components/links/Links';
import { fmtTime, Modal } from '@/components/pipeline/ui';
import { Select } from '@/components/ui/Select';
import { CodeToggle, InputFields, ResultView, inputFieldsOf, outputFieldsOf } from '@/components/test/FieldsEditor';
import { TestSheet, useTestCases } from '@/components/test/TestSheet';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { TestBadge } from '@/components/test/TestBadge';

import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useState, useMemo, useEffect, useRef } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Send, Sparkles, BookOpen, History, Settings, Code2, ListChecks, Save, Rocket, Lock, Unlock, GitCompare, Check, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { PageContent } from '@/components/layout/AppShell';
import { StatusPill, Pill } from '@/components/ui/Pill';
import { rulesApi, simulationsApi, api } from '@/lib/api';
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

const MonacoEditor = dynamic(() => import('@monaco-editor/react'), { ssr: false });

type TabKey = 'definition' | 'schemas' | 'test' | 'simulate' | 'api' | 'versions' | 'settings';

const TABS: { key: TabKey; label: string; icon: any }[] = [
  { key: 'definition', label: 'Definition', icon: Code2 },
  { key: 'schemas',    label: 'Schemas',    icon: ListChecks },
  { key: 'test',       label: 'Test',       icon: Send },
  { key: 'simulate',   label: 'Simulate',   icon: Sparkles },
  { key: 'api',        label: 'API',        icon: BookOpen },
  { key: 'versions',   label: 'Versions',   icon: History },
  { key: 'settings',   label: 'Settings',   icon: Settings },
];

export default function RuleDetailPage() {
  const { projectId, ruleId } = useParams<{ projectId: string; ruleId: string }>();
  const qc = useQueryClient();
  // the open tab lives in the URL: /p/{project}/rules/{rule}/{tab}
  const pathname = usePathname() || '';
  const router = useRouter();
  const sp = useSearchParams();
  const seg = pathname.split('/')[5] || sp?.get('tab') || '';
  const tab: TabKey = (seg === 'tests' ? 'test' : (TABS.some(t => t.key === seg) ? seg : 'definition')) as TabKey;
  const setTab = (t: TabKey) => router.replace(`/p/${projectId}/rules/${ruleId}${t === 'definition' ? '' : `/${t === 'test' ? 'tests' : t}`}`, { scroll: false });

  const { data: rule, isLoading } = useQuery({
    queryKey: ['rule', ruleId],
    queryFn: () => rulesApi.get(ruleId),
  });

  const publish = useMutation({
    mutationFn: () => rulesApi.publish(ruleId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['rule', ruleId] }),
  });

  if (isLoading || !rule) {
    return <PageContent><div /></PageContent>;
  }

  return (
    <PageContent>
      <RuleHead rule={rule} projectId={projectId} onTests={() => setTab('test')} publish={() => publish.mutate()} publishing={publish.isPending} />

      <CompareModal ruleId={rule.id} currentVersion={rule.version} />

      <UsedIn ruleId={rule.id} home={projectId} />

      <div className="tabs-row mb-6" role="tablist">
        {TABS.filter(t => !(t.key === 'schemas' && ['DECISION_TABLE', 'FORMULA'].includes(String(rule.type || '').toUpperCase()))).map(({ key, label }) => (
          <button key={key} role="tab" aria-selected={tab === key} onClick={() => setTab(key)}
            className={`h-11 px-4 text-[14px] whitespace-nowrap border-b-2 -mb-px ${tab === key ? 'border-[#0f62fe] text-[#161616] font-semibold' : 'border-transparent text-[#525252] hover:text-[#161616]'}`}>{label}</button>
        ))}
      </div>

      {/* Tab content */}
      {tab === 'definition' && <DefinitionTab rule={rule} projectId={projectId} />}
      {tab === 'schemas'    && <SchemasTab    rule={rule} />}
      {/* kept mounted so what was typed survives switching tabs */}
      <div className={tab === 'test' ? 'space-y-8' : 'hidden'}>
        <TestSheet targetType="rule" targetId={rule.id} inputs={inputFieldsOf(rule)} outputs={outputFieldsOf(rule)} projectId={projectId} />
        <div>
          <div className="text-[16px] text-[#161616] mb-3">Try once</div>
          <TestTab rule={rule} projectId={projectId} />
        </div>
      </div>
      {tab === 'simulate'   && <SimulateTab   rule={rule} projectId={projectId} />}
      {tab === 'api'        && <ApiTab        rule={rule} />}
      {tab === 'versions'   && <VersionsTab   ruleId={ruleId} />}
      {tab === 'settings'   && <SettingsTab   rule={rule} />}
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
  const mut = { mutate: (patch: any) => { Object.assign(pending.current, patch); clearTimeout(timer.current); timer.current = setTimeout(flush, 500); } };
  const t = String(rule.type || '').toUpperCase();

  if (t === 'DECISION_TABLE') {
    return withTests(<DecisionTableView rule={rule} projectId={projectId} onChange={(def) => mut.mutate({ definition: def })} />);
  }
  if (t === 'DECISION_TREE') {
    return (
      <TreeDesigner
        definition={rule.definition}
        inputSchema={rule.inputSchema}
        outputSchema={rule.outputSchema}
        onChange={(def) => mut.mutate({ definition: def })}
      />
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

  if (t === 'MODEL_CALL') return <ModelCallDefinition rule={rule} projectId={projectId} onSave={(d) => mut.mutate({ definition: d })} saving={save.isPending} />;

  // Fallback raw JSON for any other type
  return <RawJsonDefinition rule={rule} onSave={(d) => mut.mutate({ definition: d })} />;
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
      <button className="btn-primary disabled:opacity-50" disabled={!d.model || saving}
        onClick={() => onSave({ model: d.model, ...(d.version ? { version: Number(d.version) } : {}), ...(d.forEach ? { forEach: d.forEach } : {}), ...(d.fields.trim() ? { fields: d.fields.split(',').map((x: string) => x.trim()).filter(Boolean) } : {}) })}>Save</button>
    </div>
  );
}

function RawJsonDefinition({ rule, onSave }: { rule: any; onSave: (d: any) => void }) {
  const [val, setVal] = useState(JSON.stringify(rule.definition || {}, null, 2));
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="card overflow-hidden">
      <div className="px-4 py-2.5 border-b border-border flex items-center justify-between">
        <span className="label-section">{rule.type?.toLowerCase().replace('_', ' ')} · raw json</span>
        <button className="btn-ghost text-xs" onClick={() => {
          try { onSave(JSON.parse(val)); setError(null); } catch (e: any) { setError(e.message); }
        }}>Save</button>
      </div>
      <MonacoEditor
        height="540px"
        language="json"
        value={val}
        onChange={(v) => setVal(v || '')}
        options={{ minimap: { enabled: false }, fontSize: 13 }}
      />
      {error && <div className="px-4 py-2 pill pill-danger m-3">{error}</div>}
    </div>
  );
}

function SchemasTab({ rule }: { rule: any }) {
  const qc = useQueryClient();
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
      {mode === 'fields' ? <SchemaFields fields={f} onChange={x => { setF(x); setSavedAt(null); }} />
        : <MonacoEditor height="420px" language="json" value={j} onChange={v => { setJ(v || ''); setSavedAt(null); }} options={{ minimap: { enabled: false }, fontSize: 13 }} />}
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
          <button className="btn-primary" onClick={() => mut.mutate()} disabled={mut.isPending}><Save className="h-3.5 w-3.5" />{mut.isPending ? 'Saving' : 'Save'}</button>
        </div>
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {box('Input', inF, setInF, inJ, setInJ)}
        {box('Output', outF, setOutF, outJ, setOutJ)}
      </div>
    </div>
  );
}

function TestTab({ rule, projectId }: { rule: any; projectId: string }) {
  const { label } = useTerms(projectId);
  // sample from the input schema; a Decision Table without one gets its condition columns
  const sampleInput = useMemo(() => {
    const fromSchema = sampleFromSchema(rule.inputSchema);
    const out: Record<string, any> = fromSchema && typeof fromSchema === 'object' && !Array.isArray(fromSchema) ? { ...fromSchema } : {};
    // the field's own type decides the starting value: number → 0, yes/no → false, anything else → empty
    for (const f of inputFieldsOf(rule)) {
      if (!f?.name) continue;
      const t = String(f.type || '').toLowerCase();
      out[f.name] = ['number', 'integer', 'money'].includes(t) ? 0 : t === 'boolean' ? false : (typeof out[f.name] === 'string' ? out[f.name] : '');
    }
    return out;
  }, [rule.inputSchema, rule.definition]);
  const [input, setInput] = useState(() => JSON.stringify(sampleInput, null, 2));
  const edited = useRef(false);
  useEffect(() => { if (!edited.current) setInput(JSON.stringify(sampleInput, null, 2)); }, [sampleInput]);
  const [output, setOutput] = useState<any>(null);
  const [duration, setDuration] = useState<number | null>(null);
  const [executionId, setExecutionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [inCode, setInCode] = useState(false);

  async function run() {
    setError(null); setOutput(null); setExecutionId(null); setDuration(null);
    let parsed: any;
    try { parsed = JSON.parse(input); } catch (e: any) { setError(`Input is not valid JSON — ${e.message}`); return; }
    setRunning(true);
    try {
      const t0 = Date.now();
      const res = await fetch(`${process.env.NEXT_PUBLIC_BACKEND_URL || 'http://localhost:4000'}/execute`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${localStorage.getItem('xrules_token')}` },
        body: JSON.stringify({ rule_id: rule.id, input: parsed, context: {} }),
      });
      const json = await res.json();
      setDuration(Date.now() - t0);
      if (!json.success && json.error) {
        setError(json.error.message || 'Failed');
      } else {
        const data = json.data || json;
        setOutput(data.output);
        setExecutionId(data.id || null);
        // Persist trace globally so TableDesigner picks it up on remount.
        try {
          (window as any).__xrulesLastTrace = { ruleId: rule.id, input: parsed, output: data.output };
        } catch {}
        window.dispatchEvent(new CustomEvent('xrules:test-trace', {
          detail: { ruleId: rule.id, output: data.output, input: parsed }
        }));
      }
    } catch (e: any) {
      setError(e.message);
    } finally {
      setRunning(false);
    }
  }

  function reset() {
    edited.current = false;
    setInput(JSON.stringify(sampleInput, null, 2));
    setOutput(null); setError(null); setDuration(null); setExecutionId(null);
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="card overflow-hidden">
        <div className="h-12 px-4 border-b border-border flex items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <span className="text-[14px] font-semibold text-[#161616]">Input</span>
            <button onClick={reset} className="text-[12px] text-[#0f62fe] hover:underline">Reset</button>
            <CodeToggle code={inCode} onToggle={() => setInCode(c => !c)} />
          </div>
          <button onClick={run} disabled={running} className="h-8 px-4 inline-flex items-center gap-2 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] disabled:opacity-50">
            <Send className="h-3.5 w-3.5" />
            {running ? 'Running' : 'Run'}
          </button>
        </div>
        <div className="p-4 h-[450px] overflow-auto">
          <InputFields title="" code={inCode} label={label} fields={inputFieldsOf(rule).length ? inputFieldsOf(rule) : Object.keys(sampleInput || {}).map(name => ({ name }))}
            value={(() => { try { return JSON.parse(input || '{}'); } catch { return {}; } })()}
            onChange={v => { edited.current = true; setInput(JSON.stringify(v, null, 2)); }} />
        </div>
      </div>
      <div className="card overflow-hidden">
        <div className="h-12 px-4 border-b border-border flex items-center justify-between gap-4">
          <span className="text-[14px] font-semibold text-[#161616]">Output</span>
          <div className="flex items-center gap-3 font-mono text-[11px] text-subtle tabular-nums">
            {duration !== null && <span>{duration}ms</span>}
            {executionId && <span className="opacity-60">{executionId.slice(0, 10)}…</span>}
          </div>
        </div>
        <div className="p-4 h-[450px] overflow-auto font-mono text-xs">
          {error && (
            <div className="pill pill-danger mb-2">
              <X className="h-3 w-3" /> {error}
            </div>
          )}
          {output !== null && output !== undefined && (
            <>
              <div className="pill pill-ok mb-2">
                <Check className="h-3 w-3" /> Success
              </div>
              <ResultView value={output} label={label} />
            </>
          )}

        </div>
      </div>
    </div>
  );
}

// Generate a plausible sample object from a JSON Schema 2020-12 subset.
function sampleFromSchema(schema: any): any {
  if (!schema || typeof schema !== 'object') return {};
  if (schema.example !== undefined) return schema.example;
  if (schema.default !== undefined) return schema.default;
  if (schema.type === 'object' || schema.properties) {
    const out: any = {};
    for (const [k, v] of Object.entries<any>(schema.properties || {})) {
      out[k] = sampleFromSchema(v);
    }
    return out;
  }
  if (schema.type === 'array') return [sampleFromSchema(schema.items || {})];
  if (schema.type === 'string') return schema.enum?.[0] ?? (schema.format === 'date-time' ? new Date().toISOString() : '');
  if (schema.type === 'number' || schema.type === 'integer') return schema.minimum ?? 0;
  if (schema.type === 'boolean') return false;
  if (schema.enum) return schema.enum[0];
  return null;
}

function SimulateTab({ rule, projectId }: { rule: any; projectId: string }) {
  const { label } = useTerms(projectId);
  const [mode, setMode] = useState<'diff' | 'replay' | 'sweep'>('diff');
  // versions to compare: snapshots on publish plus the draft being edited now
  const { data: versions = [] } = useQuery({ queryKey: ['rule-versions', rule.id], queryFn: () => rulesApi.versions(rule.id) });
  const sorted = useMemo(() => [...(versions as any[])].sort((a, b) => b.version - a.version), [versions]);
  const live = sorted.find(v => String(v.status).toUpperCase() === 'PUBLISHED') || sorted[0];
  const verOptions = useMemo(() => [
    { value: 'draft', label: 'Draft', hint: 'current edits' },
    ...sorted.map(v => ({ value: String(v.version), label: `v${v.version}`, hint: v.id === live?.id && String(v.status).toUpperCase() === 'PUBLISHED' ? 'live' : String(v.status || '').toLowerCase() })),
  ], [sorted, live]);
  const [verA, setVerA] = useState<string>('');
  const [verB, setVerB] = useState<string>('draft');
  const a = verA || (live ? String(live.version) : 'draft');
  const toVer = (v: string) => (v === 'draft' ? 'draft' : Number(v));

  // inputs: the saved test cases of this rule (and of its topic), or a custom input
  const { data: ruleCases = [] } = useTestCases('rule', rule.id);
  const { data: topicCases = [] } = useTestCases('topic', rule.topicId);
  const cases = useMemo(() => [
    ...(ruleCases as any[]).map(c => ({ key: `r:${c.id}`, name: c.name, input: c.input || {}, from: 'rule' })),
    ...(topicCases as any[]).map(c => ({ key: `t:${c.id}`, name: c.name, input: c.input || {}, from: 'topic' })),
  ], [ruleCases, topicCases]);
  const [pick, setPick] = useState<string>('');
  const src = pick || (cases.length ? 'all' : 'custom');
  const [replaySrc, setReplaySrc] = useState<string>('');
  const rsrc = replaySrc || (cases.length ? 'all' : 'recent');
  const [input, setInput] = useState('{}');
  const fields = useMemo(() => {
    const names = inputFieldsOf(rule).map(f => f.name);
    const leaves = (o: any, p = ''): string[] => o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o).flatMap(([k, v]) => leaves(v, p ? `${p}.${k}` : k)) : [p];
    cases.forEach(c => leaves(c.input).forEach(k => { if (k && !names.includes(k)) names.push(k); }));
    return names;
  }, [rule, cases]);
  const [axis, setAxis] = useState('');
  const [values, setValues] = useState('1, 2, 3, 4, 5');
  const [result, setResult] = useState<any>(null);
  const [err, setErr] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  // a topic case runs the whole topic with this rule at each version; a rule case (and custom input) runs the rule alone
  const chosen = (s: string): { name: string; input: any; scope: string }[] => {
    if (s === 'all') return cases.map(c => ({ name: c.name, input: c.input, scope: c.from }));
    if (s === 'custom') return [{ name: 'Custom input', input: JSON.parse(input || '{}'), scope: 'rule' }];
    const c = cases.find(x => x.key === s);
    return c ? [{ name: c.name, input: c.input, scope: c.from }] : [];
  };
  const caseOptions = (withAll: boolean) => [
    ...(withAll && cases.length ? [{ value: 'all', label: `All saved cases`, hint: `${cases.length}` }] : []),
    ...cases.map(c => ({ value: c.key, label: c.name || '(no name)', hint: c.from === 'topic' ? 'topic case' : undefined })),
    { value: 'custom', label: 'Custom input' },
  ];

  async function run() {
    setRunning(true); setResult(null); setErr(null);
    try {
      const body: any = { projectId, ruleId: rule.id, name: `${mode} ${rule.slug}` };
      let res: any;
      if (mode === 'diff') res = await simulationsApi.diff({ ...body, versionA: toVer(a), versionB: toVer(verB), cases: chosen(src) });
      if (mode === 'replay') res = await simulationsApi.replay({ ...body, versionA: toVer(a), versionB: toVer(verB), ...(rsrc === 'recent' ? { sampleSize: 50 } : { cases: chosen(rsrc) }) });
      if (mode === 'sweep') {
        const base = src === 'all' ? chosen(cases[0]?.key || 'custom')[0] : chosen(src)[0];
        const vals = values.split(',').map(x => x.trim()).filter(Boolean).map(x => (x !== '' && !isNaN(Number(x)) ? Number(x) : x));
        res = await simulationsApi.sweep({ ...body, version: toVer(verB), baseInput: base?.input || {}, scope: base?.scope, axis: axis || fields[0] || 'value', values: vals });
      }
      setResult(res);
    } catch (e: any) { setErr(e?.message || String(e)); } finally { setRunning(false); }
  }

  const verPick = (id: string, title: string, v: string, set: (x: string) => void) => (
    <div><label htmlFor={id} className="label-section block mb-1.5">{title}</label><Dropdown id={id} value={v} options={verOptions} onChange={set} /></div>
  );
  const custom = (s: string) => s === 'custom' && (
    <div>
      <label className="label-section block mb-1.5">Custom input</label>
      <MonacoEditor height="180px" language="json" value={input} onChange={(v) => setInput(v || '{}')} options={{ minimap: { enabled: false }, fontSize: 13 }} />
    </div>
  );
  const r = result?.result;
  // a sweep row shows the results that move across the values (a topic run returns every word it worked out)
  const sweepShow = (o: any, pts: any[]) => {
    if (!o || typeof o !== 'object') return JSON.stringify(o);
    const ks = Object.keys(o).filter(k => new Set(pts.map(p => JSON.stringify(p.output?.[k]))).size > 1);
    if (!ks.length) return o.outcome !== undefined ? `${label('outcome')}: ${JSON.stringify(o.outcome)}` : JSON.stringify(o).length <= 240 ? JSON.stringify(o) : 'No change';
    return ks.map(k => `${label(k)}: ${JSON.stringify(o[k])}`).join(' · ');
  };

  return (
    <div className="space-y-4">
      <div className="card p-4">
        <div className="tabs-row mb-4">
          {(['diff', 'replay', 'sweep'] as const).map((m) => (
            <button key={m} className={`tab ${mode === m ? 'tab-active' : ''}`} onClick={() => { setMode(m); setResult(null); setErr(null); }}>{m}</button>
          ))}
        </div>

        {mode !== 'sweep' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {verPick('sim-a', mode === 'replay' ? 'Version A (champion)' : 'Version A', a, setVerA)}
              {verPick('sim-b', mode === 'replay' ? 'Version B (challenger)' : 'Version B', verB, setVerB)}
              <div><label htmlFor="sim-in" className="label-section block mb-1.5">Inputs</label>
                {mode === 'diff'
                  ? <Dropdown id="sim-in" value={src} options={caseOptions(true)} onChange={setPick} />
                  : <Dropdown id="sim-in" value={rsrc} options={[{ value: 'recent', label: 'Last 50 live executions' }, ...caseOptions(true)]} onChange={setReplaySrc} />}
              </div>
            </div>
            {custom(mode === 'diff' ? src : rsrc)}
          </div>
        )}

        {mode === 'sweep' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
              {verPick('sim-v', 'Version', verB, setVerB)}
              <div><label htmlFor="sim-base" className="label-section block mb-1.5">Base input</label>
                <Dropdown id="sim-base" value={src === 'all' ? (cases[0]?.key || 'custom') : src} options={caseOptions(false)} onChange={setPick} /></div>
              <div><label htmlFor="sim-axis" className="label-section block mb-1.5">Vary field</label>
                <Dropdown id="sim-axis" value={axis || fields[0] || ''} options={fields.map(f => ({ value: f, label: label(f), hint: label(f) !== f ? f : undefined }))} onChange={setAxis} /></div>
              <div><label htmlFor="sim-vals" className="label-section block mb-1.5">Values (comma separated)</label>
                <input id="sim-vals" className="input w-full" value={values} onChange={e => setValues(e.target.value)} /></div>
            </div>
            {custom(src)}
          </div>
        )}

        <div className="flex justify-end mt-4">
          <button className="btn-primary" onClick={run} disabled={running || (mode === 'sweep' ? false : (mode === 'diff' ? src : rsrc) !== 'recent' && (mode === 'diff' ? src : rsrc) !== 'custom' && !cases.length)}>
            <Sparkles className="h-3.5 w-3.5" />
            {running ? 'Running' : 'Run simulation'}
          </button>
        </div>
      </div>

      {err && <div className="text-[14px] text-[#da1e28]">{err}</div>}
      {r && Array.isArray(r.cases) && <CaseDiff r={r} label={label} />}
      {r && !Array.isArray(r.cases) && mode === 'replay' && (
        <div className="card p-4 space-y-2">
          <div className="text-[14px] text-[#161616]"><span className="font-semibold tabular-nums">{r.diverged}</span> of <span className="tabular-nums">{r.total}</span> executions changed</div>
          {(r.samples || []).length > 0 && <pre className="font-mono text-xs whitespace-pre-wrap overflow-auto max-h-[400px]">{JSON.stringify(r.samples, null, 2)}</pre>}
        </div>
      )}
      {r && mode === 'sweep' && Array.isArray(r.points) && (
        <div className="bg-white border border-[#e0e0e0]">
          <div className="grid grid-cols-[180px_1fr] bg-[#e0e0e0] text-[12px] font-semibold"><div className="px-4 h-10 flex items-center">{label(r.axis)}</div><div className="px-4 h-10 flex items-center">Result</div></div>
          {r.points.map((p: any, i: number) => (
            <div key={i} className="grid grid-cols-[180px_1fr] border-t border-[#e0e0e0] text-[14px]">
              <div className="px-4 py-3 tabular-nums">{String(p.value)}</div>
              <div className="px-4 py-3 font-mono text-[12px] break-all">{p.error ? <span className="text-[#da1e28]">{p.error}</span> : sweepShow(p.output, r.points)}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// per-case result of running the same cases on two versions
function CaseDiff({ r, label }: { r: any; label: (k: string) => string }) {
  const [onlyChanged, setOnlyChanged] = useState(false);
  const vn = (v: any) => (v === 'draft' ? 'Draft' : `v${v}`);
  const show = (o: any, f: string[]) => {
    if (o === undefined) return '—';
    if (o && typeof o === 'object' && f.length) return f.map(k => `${label(k)}: ${JSON.stringify(o[k])}`).join(' · ');
    return JSON.stringify(o);
  };
  // a case with the same result shows only its outcome (a topic run returns every word it worked out)
  const brief = (o: any) => (o && typeof o === 'object' ? (o.outcome !== undefined ? `${label('outcome')}: ${JSON.stringify(o.outcome)}` : JSON.stringify(o).length <= 240 ? JSON.stringify(o) : '—') : JSON.stringify(o));
  const rows: any[] = onlyChanged ? r.cases.filter((c: any) => c.changed) : r.cases;
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-4">
        <div className="text-[14px] text-[#161616]"><span className="font-semibold tabular-nums">{r.changed}</span> of <span className="tabular-nums">{r.total}</span> cases have a different result between {vn(r.versionA)} and {vn(r.versionB)}</div>
        {r.total > 1 && <button className="ml-auto h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setOnlyChanged(!onlyChanged)}>{onlyChanged ? 'Show all cases' : 'Show changed only'}</button>}
      </div>
      <div className="bg-white border border-[#e0e0e0] overflow-x-auto">
        <div className="grid grid-cols-[minmax(160px,1fr)_110px_minmax(200px,2fr)_minmax(200px,2fr)] min-w-[720px] bg-[#e0e0e0] text-[12px] font-semibold">
          <div className="px-4 h-10 flex items-center">Case</div><div className="px-4 h-10 flex items-center">Result</div>
          <div className="px-4 h-10 flex items-center">{vn(r.versionA)}</div><div className="px-4 h-10 flex items-center">{vn(r.versionB)}</div>
        </div>
        {rows.map((c: any, i: number) => (
          <div key={i} className="grid grid-cols-[minmax(160px,1fr)_110px_minmax(200px,2fr)_minmax(200px,2fr)] min-w-[720px] border-t border-[#e0e0e0] text-[14px]">
            <div className="px-4 py-3 break-words">{c.name}</div>
            <div className={`px-4 py-3 ${c.changed ? 'text-[#da1e28] font-semibold' : 'text-[#525252]'}`}>{c.changed ? 'Changed' : 'Same'}</div>
            <div className="px-4 py-3 font-mono text-[12px] break-all">{c.errorA ? <span className="text-[#da1e28]">{c.errorA}</span> : c.changed ? show(c.a, c.fields) : brief(c.a)}</div>
            <div className="px-4 py-3 font-mono text-[12px] break-all">{c.errorB ? <span className="text-[#da1e28]">{c.errorB}</span> : c.changed ? show(c.b, c.fields) : brief(c.b)}</div>
          </div>
        ))}
        {rows.length === 0 && <div className="px-4 py-6 text-[14px] text-[#525252] border-t border-[#e0e0e0]">No case has a different result</div>}
      </div>
    </div>
  );
}

function ApiTab({ rule }: { rule: any }) {
  // Outside systems call a rule through a REST API (Integration › REST APIs) with a key that may call that API.
  const { data } = useQuery({ queryKey: ['used-by', 'rule', rule.id], queryFn: () => api.get<any>(`/rules/${rule.id}/used-by`) });
  const [tenant] = useState(() => { try { return JSON.parse(localStorage.getItem('xrules-auth') || '{}')?.state?.workspace?.slug || ''; } catch { return ''; } });
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  const apiBase = `${origin}${process.env.NEXT_PUBLIC_BACKEND_URL || ''}/api/${tenant}`;
  const sample: Record<string, any> = {};
  ((rule.definition as any)?.inputs || []).forEach((c: any) => { if (c?.name) sample[c.name] = c.type === 'number' ? 0 : ''; });
  const ops: any[] = data?.operations || [];
  return (
    <div className="space-y-4">
      {ops.length === 0 && (
        <div className="card p-4 flex items-center justify-between gap-4">
          <div className="text-[14px] text-[#161616]">Not on a REST API yet</div>
          <Link href="/apis" className="btn-primary">REST APIs</Link>
        </div>
      )}
      {ops.map((o: any) => {
        const url = `${apiBase}/${o.spec.basePath}/v${o.spec.version}${o.path}`;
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
    <div className="card p-6 space-y-4">
      <div>
        <label htmlFor="rs-slug" className="label-section block mb-1.5">Slug</label>
        <input id="rs-slug" className="input w-full max-w-md font-mono" defaultValue={rule.slug} disabled />
      </div>
      <div>
        <label htmlFor="rs-engine" className="label-section block mb-1.5">Engine</label>
        <input id="rs-engine" className="input w-full max-w-md font-mono" defaultValue={rule.engine} disabled />
      </div>
      <div>
        <label htmlFor="rs-tags" className="label-section block mb-1.5">Tags</label>
        <div className="flex gap-2 max-w-xl">
          <input id="rs-tags" className="input flex-1" placeholder="e.g. pricing, kyc" value={tags} onChange={e => setTags(e.target.value)} />
          <button className="btn-primary disabled:opacity-40" disabled={!tagsDirty || saveTags.isPending} onClick={() => saveTags.mutate()}>Save tags</button>
        </div>
      </div>
      <div className="pt-4 border-t border-border flex items-center gap-2">
        {archived ? (
          <><span className="text-sm text-subtle">This rule is archived.</span>
            <button className="btn-outline" onClick={() => setStatus.mutate('draft')} disabled={setStatus.isPending}>Restore as draft</button></>
        ) : confirm ? (
          <><span className="text-sm">Archive {rule.name}? Flows that call it keep their pinned version.</span>
            <button className="btn-outline text-danger border-danger/30 hover:bg-danger/10" onClick={() => setStatus.mutate('archived')} disabled={setStatus.isPending}>Archive</button>
            <button className="btn-ghost" onClick={() => setConfirm(false)}>Cancel</button></>
        ) : (
          <button className="btn-outline text-danger border-danger/30 hover:bg-danger/10" onClick={() => setConfirm(true)}>Archive rule</button>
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
function RuleHead({ rule, projectId, onTests, publish, publishing }: { rule: any; projectId: string; onTests: () => void; publish: () => void; publishing: boolean }) {
  const qc = useQueryClient();
  const { data: topic } = useQuery({ queryKey: ['topic', rule.topicId], queryFn: () => api.get<any>(`/platform/topics/${rule.topicId}`), enabled: !!rule.topicId });
  const st = String(rule.status).toLowerCase();
  return (
    <div className="mb-5">
      <div className="flex flex-wrap items-center gap-x-2 text-[13px] mb-2">
        {rule.topicId
          ? <><Link href={`/p/${projectId}/topics`} className="text-[#0f62fe] hover:underline">Products</Link><span className="text-[#6f6f6f]">/</span><Link href={`/p/${projectId}/topics/${rule.topicId}`} className="text-[#0f62fe] hover:underline">{topic?.name || 'Topic'}</Link></>
          : <Link href={`/p/${projectId}/rules`} className="text-[#0f62fe] hover:underline">Rules</Link>}
      </div>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="flex-1 min-w-[min(100%,320px)]">
          <h1 className="m-0 text-[28px] leading-9 font-normal text-[#161616] break-words"><EditableName name={rule.name} label="Rule name" className="text-[28px] leading-9"
            onSave={async n => { await rulesApi.update(rule.id, { name: n }); qc.invalidateQueries({ queryKey: ['rule', rule.id] }); if (rule.topicId) qc.invalidateQueries({ queryKey: ['topic', rule.topicId] }); }} /></h1>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-[#525252]">
            <span>{kindName(rule.type)}</span><span className="text-[#c6c6c6]">|</span>
            <DraftLine ruleId={rule.id} status={st} version={rule.version} />
            {rule.locked && <><span className="text-[#c6c6c6]">|</span><span className="text-[#8a3800]">Locked</span></>}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {!rule.topicId && <TestBadge targetType="rule" targetId={rule.id} onOpen={onTests} changedAt={rule.updatedAt} />}
          <button className="h-10 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => window.dispatchEvent(new CustomEvent('xrules:open-compare', { detail: { ruleId: rule.id } }))}>Compare versions</button>
          {st === 'draft' && !rule.locked && <DiscardDraft rule={rule} />}
          <button className="h-10 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={async () => { await api.patch(rule.locked ? `/rules/${rule.id}/unlock` : `/rules/${rule.id}/lock`); qc.invalidateQueries({ queryKey: ['rule', rule.id] }); }}>{rule.locked ? 'Unlock' : 'Lock'}</button>
          {rule.topicId && st !== 'published' && rule.reviewState !== 'PENDING'
            ? <Link href={`/p/${projectId}/topics/${rule.topicId}?step=approval`} className="h-10 pl-4 pr-8 inline-flex items-center text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] hover:no-underline">Request approval</Link>
            : <GoLive targetType="rule" targetId={rule.id} reviewState={rule.reviewState} onPublish={publish} publishing={publishing} disabled={rule.locked} invalidate={[['rule', rule.id]]} />}
        </div>
      </div>
      {rule.description && <p className="text-[14px] text-[#525252] mt-2">{rule.description}</p>}
      <div className="mt-4"><LinksBar kind="rule" id={rule.id} name={rule.name} href={`/p/${projectId}/rules/${rule.id}`} /></div>
    </div>
  );
}

/** Where this rule is used: flows and REST API operations, as plain links on one line. */
function UsedIn({ ruleId, home }: { ruleId: string; home?: string }) {
  const { data } = useQuery({ queryKey: ['used-by', 'rule', ruleId], queryFn: () => api.get<any>(`/rules/${ruleId}/used-by`), enabled: !!ruleId });
  if (!data || (!data.flows?.length && !data.operations?.length)) return null;
  const name = (x: any) => `${x.name || x.slug}${x.project?.slug && x.project.slug !== home ? ` · ${x.project.name}` : ''}`;
  return (
    <div className="mb-4 text-[14px] text-[#525252] flex flex-wrap gap-x-6 gap-y-2">
      {data.flows.length > 0 && <span>Used in {data.flows.map((f: any, i: number) => <span key={f.id}>{i ? ', ' : ''}<Link href={`/p/${f.project?.id || f.projectId}/flows/${f.id}`} className="text-[#0f62fe] hover:underline">{name(f)}</Link></span>)}</span>}
      {data.operations.length > 0 && <span>REST API {data.operations.map((o: any, i: number) => <span key={o.id}>{i ? ', ' : ''}<Link href={`/apis/${o.spec.id}`} className="text-[#0f62fe] hover:underline">{o.method} {o.spec.basePath}/v{o.spec.version}{o.path}</Link></span>)}</span>}
    </div>
  );
}

/** Editor with the test strip beside it (wide) or below it (narrow). The layout only switches while nothing in the
 *  editor has the focus, so a pane resize never moves the boxes under the caret mid-typing. */
