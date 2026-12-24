'use client';
// Settings panel for the selected step.
import { useQuery } from '@tanstack/react-query';
import type { Node as RFNode } from '@xyflow/react';
type Node = RFNode<any>;
import { Plus, Trash2, X } from 'lucide-react';
import { api, rulesApi } from '@/lib/api';
import { namesOf, withDetails } from '@/lib/pick';
import { Dropdown } from './Dropdown';
import { ConditionBuilder } from './ConditionBuilder';
import { ConditionSettings, EngineSettings, MoreSettings } from './FlowBoxes';
import { metaFor } from './registry';
import { cronText } from './ui';
import { flowFields, inputFieldsOf } from '@/components/test/FieldsEditor';
import { InputMap } from './InputMap';
import { PriceField } from './OutsideCalls';
import { useTerms } from '@/lib/terms';
import { Locked, useReadOnly } from '@/components/rule/ReadOnly';

const csv = (v: any) => (Array.isArray(v) ? v.join(', ') : v || '');
const fromCsv = (s: string) => s.split(',').map(x => x.trim()).filter(Boolean);

function Field({ label, children, htmlFor }: { label: string; children: React.ReactNode; htmlFor?: string }) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-[12px] text-[#525252]">{label}</label>
      {children}
    </div>
  );
}
const Text = ({ id, value, onChange, mono, placeholder }: any) => (
  <input id={id} className={`input w-full ${mono ? 'font-mono text-[13px]' : ''}`} value={value ?? ''} placeholder={placeholder} onChange={e => onChange(e.target.value)} />
);
const Area = ({ id, value, onChange, rows = 5 }: any) => (
  <textarea id={id} rows={rows} className="input !h-auto w-full py-2 font-mono text-[13px]" value={value ?? ''} onChange={e => onChange(e.target.value)} />
);

export function StepInspector({ node, nodes = [], projectId, onChange, onRemove, onClose, ran = [] }: {
  node: Node; nodes?: Node[]; projectId: string; onChange: (id: string, data: any) => void; onRemove: (id: string) => void; onClose: () => void; ran?: any[];
}) {
  const readOnly = useReadOnly();
  const m = metaFor(node.type);
  const d = node.data || {};
  const set = (patch: any) => onChange(node.id, { ...d, ...patch });
  const k = node.type;
  const needsConns = k === 'source' || k === 'http';
  const needsSets = k === 'join' || k === 'enrich' || k === 'write' || k === 'lookup' || k === 'items';
  const { data: conns } = useQuery(namesOf('connection', projectId, needsConns));
  const { data: sets } = useQuery(namesOf('dataset', projectId, needsSets));
  // rules from every project the user can see; another project's rule is referenced as <project>/<slug>
  const isResponse = k === 'apiResponse' || k === 'apiresponse';
  const needsRules = k === 'ruleCall' || k === 'rulecall' || k === 'score' || isResponse || k === 'callDecisionFlow' || k === 'calldecisionflow';
  const { data: ruleNames } = useQuery(namesOf('rule', '_all', needsRules));
  // the results of a rule and the steps of a flow come with the ones this person may view
  const { data: rules } = useQuery({ queryKey: ['rules', '_all'], queryFn: () => rulesApi.list('_all'), enabled: needsRules });
  const ruleList: any[] = withDetails(ruleNames, rules);
  const ruleRef = (r: any) => (r.project?.slug && r.project.slug !== projectId && r.projectId !== projectId ? `${r.project.slug}/${r.slug}` : r.slug);
  const isCallFlow = k === 'callDecisionFlow' || k === 'calldecisionflow';
  const { data: flowNames } = useQuery(namesOf('flow', '_all', isCallFlow || isResponse));
  const { data: flowsFull } = useQuery({ queryKey: ['flows-all-decision'], queryFn: () => api.get<any[]>('/flows?project_id=_all'), enabled: isCallFlow || isResponse });
  const allFlows: any[] = withDetails(flowNames, flowsFull);
  const { label } = useTerms((allFlows.find(f => f.slug === d.flow) || {}).projectId);
  const flowOpts = allFlows.filter(f => (f.kind || 'decision') === 'decision').map(f => ({ value: f.slug, label: f.name, hint: f.status === 'published' ? `live v${f.version}` : 'draft' }));
  const own = useTerms(projectId);
  const isProduct = k === 'topicCall' || k === 'topiccall'; const topicId: string = d.topicId || d.topic || '';
  const { data: topics } = useQuery(namesOf('topic', projectId, isProduct)); const elsewhere = !!topicId && !topics?.some(t => t.id === topicId);   // of another project, or not read yet
  // what a product takes in, as its first test case has it
  const { data: takes = [] } = useQuery({ queryKey: ['topic-tests', topicId, 'inputs'], enabled: isProduct && !!topicId, retry: false, meta: { silent: true },
    queryFn: async () => { const c = await api.get<any>(`/platform/tests?project_id=${projectId}&targetType=topic&targetId=${topicId}`); const x = (c?.items || c || [])[0]?.input; return x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).map(name => ({ name })) : []; } });
  // a flow that chooses the product by the request needs none here
  const routes = nodes.some(n => String(n.type).toLowerCase() === 'routeproduct' || (n.data?.branches || []).some((b: any) => b?.product));
  const from = nodes.some(n => String(n.type).toLowerCase() === 'input') ? 'input.' : 'input.body.';
  const restConns = (conns || []).filter(c => c.type === 'http' && c.slug).map(c => ({ value: c.slug!, label: c.name || c.slug! }));
  const termOpts = own.terms.map(t => ({ value: t.path, label: t.term, hint: t.unit || t.type }));
  const setOpts = (sets || []).map((s: any) => ({ value: s.slug, label: s.slug, hint: s.name !== s.slug ? s.name : undefined }));

  return (
    <div className="w-[372px] shrink-0 bg-[#FBFCFC] border-l border-[#D3DAD8] flex flex-col min-h-0">
      <div className="h-14 px-4 flex items-center justify-between border-b border-[#e0e0e0]">
        <div>
          <div className="text-[11px] tracking-[0.06em] text-[#525252]">{m.label}</div>
          <div className="text-[16px] text-[#161616]">{d.label || m.title}</div>
        </div>
        <button className="h-8 w-8 flex items-center justify-center hover:bg-[#e8e8e8]" onClick={onClose} aria-label="Close"><X className="h-4 w-4" /></button>
      </div>
      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {ran.length > 0 && (
          <div className="border border-[#e0e0e0] bg-white">
            <div className="px-3 h-9 flex items-center gap-2 border-b border-[#e0e0e0] text-[13px]">
              <span className="font-semibold">Last try</span>
              <span className={ran[ran.length - 1].status === 'error' ? 'text-[#a2191f]' : 'text-[#198038]'}>{ran[ran.length - 1].status === 'error' ? 'Failed' : ran[ran.length - 1].status === 'skipped' ? 'Skipped' : 'Ran'}</span>
              <span className="ml-auto tabular-nums text-[#525252]">{ran[ran.length - 1].ms} ms</span>
            </div>
            {ran[ran.length - 1].note && <div className="px-3 py-2 text-[13px] text-[#525252] border-b border-[#e0e0e0]">{ran[ran.length - 1].note}</div>}
            {ran[ran.length - 1].input !== undefined && <><div className="px-3 pt-2 text-[12px] text-[#525252]">In</div><pre className="px-3 pb-2 font-mono text-[12px] whitespace-pre-wrap break-all max-h-40 overflow-auto">{JSON.stringify(ran[ran.length - 1].input, null, 2)}</pre></>}
            <div className="px-3 pt-2 text-[12px] text-[#525252]">Out</div>
            <pre className="px-3 pb-2 font-mono text-[12px] whitespace-pre-wrap break-all max-h-56 overflow-auto">{JSON.stringify(ran[ran.length - 1].output ?? null, null, 2)}</pre>
          </div>
        )}
        <Locked className="space-y-5">
        <Field label="Step name" htmlFor="st-label"><Text id="st-label" value={d.label} onChange={(v: string) => set({ label: v })} placeholder={m.title} /></Field>

        {k === 'trigger' && <Field label="Starts on"><Dropdown value={d.type || 'schedule'} onChange={v => set({ type: v })} options={[{ value: 'schedule', label: 'Schedule' }, { value: 'webhook', label: 'Incoming webhook' }, { value: 'manual', label: 'Manual' }]} /></Field>}
        {k === 'trigger' && d.type === 'webhook' && <Field label="Webhook secret (sent in X-Hook-Token)" htmlFor="st-sec"><Text id="st-sec" mono value={d.secret} onChange={(v: string) => set({ secret: v })} /></Field>}
        {k === 'trigger' && <Field label="Notify on failure (webhook URL)" htmlFor="st-nf"><Text id="st-nf" mono value={d.notifyUrl} onChange={(v: string) => set({ notifyUrl: v })} /></Field>}
        {k === 'trigger' && (d.type || 'schedule') === 'schedule' && <>
          <Field label="Schedule (cron)" htmlFor="st-cron"><Text id="st-cron" mono value={d.cron} onChange={(v: string) => set({ cron: v })} placeholder="0 23 * * *" />{d.cron && cronText(d.cron) !== d.cron && <div className="mt-1 text-[12px] text-[#525252]">{cronText(d.cron)}</div>}</Field>
          <Field label="Also run on events" htmlFor="st-ev"><Text id="st-ev" mono value={csv(d.events)} onChange={(v: string) => set({ events: fromCsv(v) })} placeholder="orders.published" /></Field>
          <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={d.enabled !== false} onChange={e => set({ enabled: e.target.checked })} /> Run on schedule</label>
        </>}

        {k === 'source' && <>
          <Field label="Connection"><Dropdown value={d.connection} onChange={v => set({ connection: v })} options={(conns || []).map((c: any) => ({ value: c.slug, label: c.slug, hint: c.type }))} /></Field>
          <Field label="Source type"><Dropdown value={d.file ? 'file' : d.path !== undefined ? 'http' : 'sql'} onChange={v => set(v === 'sql' ? { sql: d.sql || 'SELECT ', path: undefined, file: undefined } : v === 'http' ? { path: d.path || '/', sql: undefined, file: undefined } : { file: d.file || { url: '' }, sql: undefined, path: undefined })}
            options={[{ value: 'sql', label: 'SQL query' }, { value: 'http', label: 'REST API' }, { value: 'file', label: 'Excel / CSV file' }]} /></Field>
          {!d.file && d.path === undefined && <Field label="SQL (SELECT only)" htmlFor="st-sql"><Area id="st-sql" rows={8} value={d.sql} onChange={(v: string) => set({ sql: v })} /></Field>}
          {d.path !== undefined && <>
            <Field label="Path" htmlFor="st-path"><Text id="st-path" mono value={d.path} onChange={(v: string) => set({ path: v })} /></Field>
            <Field label="Path to the list in JSON" htmlFor="st-ip"><Text id="st-ip" mono value={d.itemsPath} onChange={(v: string) => set({ itemsPath: v })} placeholder="data.items" /></Field>
          </>}
          {d.file && <>
            <Field label="File URL" htmlFor="st-furl"><Text id="st-furl" mono value={d.file.url} onChange={(v: string) => set({ file: { ...d.file, url: v } })} /></Field>
            <Field label="Sheet" htmlFor="st-sheet"><Text id="st-sheet" value={d.sheet} onChange={(v: string) => set({ sheet: v })} /></Field>
          </>}
        </>}

        {k === 'map' && <KeyValue label="Target field = expression" value={d.fields || {}} onChange={(fields: any) => set({ fields })} keyPh="unitPrice" valPh="Number(unit_price)" />}
        {k === 'map' && <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={!!d.keep} onChange={e => set({ keep: e.target.checked })} /> Keep original columns</label>}

        {k === 'filter' && <Field label="Keep rows where" htmlFor="st-fx"><Text id="st-fx" mono value={d.expression} onChange={(v: string) => set({ expression: v })} placeholder="year >= 2025" /></Field>}

        {k === 'join' && <>
          <Field label="Data set"><Dropdown value={d.dataset} onChange={v => set({ dataset: v })} options={setOpts} /></Field>
          <Field label="Key (expressions, comma separated)" htmlFor="st-jk"><Text id="st-jk" mono value={csv(d.key)} onChange={(v: string) => set({ key: fromCsv(v) })} /></Field>
          <Field label="Write result to" htmlFor="st-as"><Text id="st-as" mono value={d.as} onChange={(v: string) => set({ as: v })} /></Field>
        </>}

        {k === 'quality' && <>
          <Checks value={d.checks || []} onChange={(checks: any) => set({ checks })} />
          <Field label="Must be unique" htmlFor="st-uq"><Text id="st-uq" mono value={csv(d.unique)} onChange={(v: string) => set({ unique: fromCsv(v) })} placeholder="productCode, year" /></Field>
          <Field label="Minimum rows vs previous run" htmlFor="st-mr"><Text id="st-mr" mono value={d.minRowRatio ?? ''} onChange={(v: string) => set({ minRowRatio: v === '' ? undefined : Number(v) })} placeholder="0.9" /></Field>
        </>}

        {k === 'write' && <>
          <Field label="Data set (existing or new name)" htmlFor="st-ds"><Text id="st-ds" mono value={d.dataset} onChange={(v: string) => set({ dataset: v })} /></Field>
          <Field label="Lookup key" htmlFor="st-kf"><Text id="st-kf" mono value={csv(d.keyFields)} onChange={(v: string) => set({ keyFields: fromCsv(v) })} placeholder="productCode, year" /></Field>
          <Field label="Personal data fields (not stored)" htmlFor="st-pii"><Text id="st-pii" mono value={csv(d.piiFields)} onChange={(v: string) => set({ piiFields: fromCsv(v) })} /></Field>
        </>}

        {k === 'notify' && <Field label="Webhook URL" htmlFor="st-nu"><Text id="st-nu" mono value={d.url} onChange={(v: string) => set({ url: v })} /></Field>}

        {k === 'enrich' && <>
          <Field label="Data set"><Dropdown value={d.dataset} onChange={v => set({ dataset: v })} options={setOpts} /></Field>
          <Field label="For each item in" htmlFor="st-fe"><Text id="st-fe" mono value={d.forEach} onChange={(v: string) => set({ forEach: v })} placeholder="input.items" /></Field>
          <Field label="Key (comma separated)" htmlFor="st-ek"><Text id="st-ek" mono value={csv(d.key)} onChange={(v: string) => set({ key: fromCsv(v) })} placeholder="{{item.productCode}}, {{input.context.year}}" /></Field>
          <Field label="Write value to" htmlFor="st-wt"><Text id="st-wt" mono value={d.writeTo} onChange={(v: string) => set({ writeTo: v })} placeholder="ref.listPrice" /></Field>
          <Field label="Timeout (ms)" htmlFor="st-to"><Text id="st-to" mono value={d.timeoutMs ?? 500} onChange={(v: string) => set({ timeoutMs: Number(v) || 500 })} /></Field>
          <Field label="If unavailable, skip rules" htmlFor="st-rc"><Text id="st-rc" mono value={csv(d.ruleCodes)} onChange={(v: string) => set({ ruleCodes: fromCsv(v) })} placeholder="RULE-001" /></Field>
        </>}

        {k === 'filecheck' && <>
          <Field label="Files list in input" htmlFor="st-ff"><Text id="st-ff" mono value={d.files} onChange={(v: string) => set({ files: v })} placeholder="input.files" /></Field>
          <Field label="Rule code" htmlFor="st-frc"><Text id="st-frc" mono value={d.ruleCode} onChange={(v: string) => set({ ruleCode: v })} placeholder="RULE-001" /></Field>
        </>}

        {(k === 'ruleCall' || k === 'rulecall') && <>
          <Field label="Rule"><Dropdown value={d.ruleSlug} onChange={v => { const r = ruleList.find((x: any) => ruleRef(x) === v); set({ ruleSlug: v, ...(!d.label || d.label === m.title ? { label: r?.name || d.label } : {}) }); }} options={ruleList.map((r: any) => ({ value: ruleRef(r), label: r.name || r.slug, hint: r.project?.name ? `${r.project.name} · ${r.type}` : r.type }))} /></Field>
          {d.ruleSlug && <InputMap key={`${node.id}${d.ruleSlug}`} d={d} set={set} to="rule" inputs={inputFieldsOf(ruleList.find((r: any) => ruleRef(r) === d.ruleSlug || r.slug === d.ruleSlug))} label={own.label} asItIs="The request as it is" from={from} />}
          <Field label="Rule code (adds its results to Findings)" htmlFor="st-rcode"><Text id="st-rcode" mono value={d.ruleCode} onChange={(v: string) => set({ ruleCode: v })} placeholder="RULE-001" /></Field>
          <Field label="Level when failed"><Dropdown value={d.severity || 'ERROR'} onChange={v => set({ severity: v })} options={[{ value: 'ERROR', label: 'ERROR · blocks submission' }, { value: 'WARNING', label: 'WARNING · allows submission' }]} /></Field>
          <Field label="Store result as" htmlFor="st-oa"><Text id="st-oa" mono value={d.outputAs} onChange={(v: string) => set({ outputAs: v })} /></Field>
        </>}

        {isProduct && <>
          <Field label="Product"><Dropdown value={topicId} placeholder="Choose a product" onChange={v => { const t = (topics || []).find(x => x.id === v); const name = t?.product || t?.name; set({ topicId: v || undefined, topic: undefined, topicName: name, steps: undefined, release: undefined, ...(name && (!d.label || d.label === m.title || d.label === d.topicName) ? { label: name } : {}) }); }}
            options={[...(routes ? [{ value: '', label: 'The product the flow chose' }] : []), ...(elsewhere ? [{ value: topicId, label: d.topicName || d.label || topicId }] : []), ...(topics || []).map(t => ({ value: t.id, label: t.product || t.name, hint: t.product ? t.name : undefined }))]} /></Field>
          {(topicId || routes) && <InputMap key={`${node.id}${topicId}`} d={d} set={set} to="product" inputs={takes} label={own.label} asItIs="The request body as it is" from={from} />}
          <Field label="Store result as" htmlFor="st-op"><Text id="st-op" mono value={d.outputAs} onChange={(v: string) => set({ outputAs: v })} placeholder="decision" /></Field>
        </>}

        {isResponse && <ResponseFields d={d} set={set} nodes={nodes} self={node.id} ruleList={ruleList} ruleRef={ruleRef} flows={allFlows} />}
        {(k === 'callDecisionFlow' || k === 'calldecisionflow') && <>
          <Field label="Decision flow"><Dropdown value={d.flow || ''} placeholder="Choose a decision flow" onChange={v => set({ flow: v, inputMap: d.inputMap || '{{input.body}}', outputAs: d.outputAs || 'decision' })} options={flowOpts} /></Field>
          {d.flow && <InputMap key={`${node.id}${d.flow}`} d={d} set={set} to="flow" inputs={flowFields(allFlows.find(f => f.slug === d.flow), ruleList).inputs} label={label} asItIs="The request body as it is" whole="{{input.body}}" from="input.body." />}
          <Field label="Store result as" htmlFor="st-oa2"><Text id="st-oa2" mono value={d.outputAs} onChange={(v: string) => set({ outputAs: v })} placeholder="decision" /></Field>
        </>}
        {k === 'lookup' && <>
          <Field label="Data set"><Dropdown value={d.dataset} onChange={v => set({ dataset: v })} options={setOpts} /></Field>
          <Field label="Key (comma separated)" htmlFor="st-lk"><Text id="st-lk" mono value={csv(d.key)} onChange={(v: string) => set({ key: fromCsv(v) })} placeholder="{{input.params.productCode}}, {{input.query.year}}" /></Field>
          <Field label="Store result as" htmlFor="st-lo"><Text id="st-lo" mono value={d.outputAs} onChange={(v: string) => set({ outputAs: v })} /></Field>
          <PriceField key={node.id} value={d.price} onChange={price => set({ price })} />
        </>}

        {k === 'items' && <>
          <Field label="Take items from"><Dropdown value={d.dataset ? 'dataset' : 'input'} onChange={v => set(v === 'dataset' ? { from: undefined, dataset: d.dataset || setOpts[0]?.value } : { dataset: undefined, from: d.from || 'input.items' })} options={[{ value: 'input', label: 'The request' }, { value: 'dataset', label: 'A data set' }]} /></Field>
          {d.dataset !== undefined ? <Field label="Data set"><Dropdown value={d.dataset} onChange={v => set({ dataset: v })} options={setOpts} /></Field>
            : <Field label="List in the request" htmlFor="st-if"><Text id="st-if" value={String(d.from || 'input.items').replace(/^input\./, '')} onChange={(v: string) => set({ from: `input.${v.replace(/^input\./, '')}` })} placeholder="requests" /></Field>}
        </>}
        {k === 'screen' && <>
          <ConditionBuilder key={node.id} value={d.condition || ''} onChange={(v: string) => set({ condition: v })} fields={own.terms.map(t => t.path).slice(0, 12)} />
          <Field label="Reason shown when an item is removed" htmlFor="st-sr"><Text id="st-sr" value={d.reason} onChange={(v: string) => set({ reason: v })} placeholder={`Did not pass "${d.label || 'Filter'}"`} /></Field>
        </>}
        {k === 'score' && <>
          <Field label="Score with"><Dropdown value={d.ruleSlug ? 'rule' : 'formula'} onChange={v => set(v === 'rule' ? { expression: undefined, ruleSlug: d.ruleSlug || '' } : { ruleSlug: undefined, expression: d.expression || '' })} options={[{ value: 'formula', label: 'A formula' }, { value: 'rule', label: 'A rule or scorecard' }]} /></Field>
          {d.ruleSlug !== undefined
            ? <Field label="Rule"><Dropdown value={d.ruleSlug} onChange={v => set({ ruleSlug: v })} options={ruleList.map((r: any) => ({ value: ruleRef(r), label: r.name || r.slug, hint: r.type }))} /></Field>
            : <Field label="Formula" htmlFor="st-sx"><Text id="st-sx" value={d.expression} onChange={(v: string) => set({ expression: v })} placeholder="impact × 10" /></Field>}
          <Field label="Store score as"><Dropdown value={d.outputAs || 'score'} onChange={v => set({ outputAs: v })} options={[{ value: 'score', label: 'score' }, ...termOpts.filter(o => o.value !== 'score')]} /></Field>
        </>}
        {k === 'rank' && <>
          <div className="text-[13px] text-[#525252]">Priority = {(d.weights || []).filter((w: any) => w.term).map((w: any) => `${w.weight} × ${own.label(w.term)}`).join(' + ') || '—'}</div>
          {(d.weights || []).map((w: any, i: number) => (
            <div key={i} className="space-y-1">
              <div className="flex gap-2 items-center">
                <div className="flex-1"><Dropdown value={w.term} placeholder="Choose a term" onChange={v => set({ weights: d.weights.map((x: any, j: number) => j === i ? { ...x, term: v } : x) })} options={[{ value: 'score', label: 'score' }, ...termOpts]} /></div>
                <button className="h-8 w-8 flex items-center justify-center hover:bg-[#e8e8e8]" aria-label="Remove weight" onClick={() => set({ weights: d.weights.filter((_: any, j: number) => j !== i) })}><X className="h-4 w-4" /></button>
              </div>
              <div className="flex items-center gap-3">
                <input type="range" min={0} max={10} step={0.5} value={Number(w.weight) || 0} aria-label={`Weight of ${w.term || 'term'}`} className="flex-1 accent-[#0f62fe]"
                  onChange={e => set({ weights: d.weights.map((x: any, j: number) => j === i ? { ...x, weight: Number(e.target.value) } : x) })} />
                <span className="w-10 text-right text-[14px] tabular-nums">{w.weight}</span>
              </div>
            </div>
          ))}
          <button className="h-8 text-[14px] text-[#0f62fe] flex items-center gap-1" onClick={() => set({ weights: [...(d.weights || []), { term: '', weight: 1 }] })}><Plus className="h-4 w-4" /> Add weight</button>
        </>}
        {k === 'pick' && <>
          <Field label="Pick"><Dropdown value={d.mode || 'top'} onChange={v => set({ mode: v })} options={[{ value: 'top', label: 'The top N' }, { value: 'budget', label: 'Down the ranking until the budget is used' }]} /></Field>
          {(d.mode || 'top') === 'top'
            ? <Field label="How many" htmlFor="st-pn"><Text id="st-pn" value={d.n ?? 1} onChange={(v: string) => set({ n: Number(v) || 1 })} /></Field>
            : <>
              <Field label="Budget (amount or request term)" htmlFor="st-pb"><Text id="st-pb" value={d.budget} onChange={(v: string) => set({ budget: /^[\d,.]+$/.test(v) ? Number(v.replace(/,/g, '')) : v })} placeholder="ceiling" /></Field>
              <Field label="Cost of each item"><Dropdown value={d.cost || ''} placeholder="Choose a term" onChange={v => set({ cost: v })} options={termOpts} /></Field>
              <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={!!d.partial} onChange={e => set({ partial: e.target.checked })} /> Fund the last item in part</label>
            </>}
        </>}
        {k === 'condition' && <ConditionSettings d={d} set={set} fields={['input.body.product', 'input.body.channel', ...Array.from(new Set(nodes.filter(n => n.id !== node.id && n.data?.outputAs).map(n => String(n.data.outputAs))))].slice(0, 8)} />}
        {(k === 'decisionEngine' || k === 'decisionengine') && <EngineSettings d={d} set={set} projectId={projectId} />}
        <MoreSettings key={node.id} k={String(k)} d={d} set={set} projectId={projectId} end={!!m.end} />
        {k === 'branch' && <ConditionBuilder key={node.id} value={d.condition || ''} onChange={(v: string) => set({ condition: v })}
          fields={Array.from(new Set(nodes.filter(n => n.id !== node.id && n.data?.outputAs).map(n => String(n.data.outputAs)))).slice(0, 8)} />}
        {(k === 'transform' || k === 'assign') && <>
          <Field label="Store as" htmlFor="st-tt"><Text id="st-tt" mono value={d.target} onChange={(v: string) => set({ target: v })} /></Field>
          <Field label="Expression" htmlFor="st-te"><Text id="st-te" mono value={d.expression} onChange={(v: string) => set({ expression: v })} /></Field>
        </>}
        {k === 'http' && <>
          <Field label="Method"><Dropdown value={d.method || 'GET'} onChange={v => set({ method: v })} options={['GET', 'POST'].map(x => ({ value: x, label: x }))} /></Field>
          <Field label="Connection"><Dropdown value={d.connection || ''} onChange={v => set({ connection: v || undefined, ...(v && { url: String(d.url || '').replace(/^https?:\/\/[^/{?#]*/i, '') }) })} options={[{ value: '', label: 'None' }, ...restConns]} /></Field>
          <Field label={d.connection ? 'Path' : 'URL'} htmlFor="st-hu"><Text id="st-hu" mono value={d.url} onChange={(v: string) => set({ url: v })} /></Field>
          {d.method === 'POST' && <Field label="Body" htmlFor="st-hb"><Text id="st-hb" mono value={d.body} onChange={(v: string) => set({ body: v })} /></Field>}
          <Field label="Store result as" htmlFor="st-ho"><Text id="st-ho" mono value={d.outputAs} onChange={(v: string) => set({ outputAs: v })} /></Field>
          <PriceField key={node.id} value={d.price} onChange={price => set({ price })} />
        </>}
        </Locked>
      </div>
      {!m.locked && !readOnly && (
        <div className="p-4 border-t border-[#e0e0e0]">
          <button title="Remove" aria-label="Remove" className="h-10 px-4 text-[14px] text-[#da1e28] hover:bg-[#fff1f1] flex items-center gap-2" onClick={() => onRemove(node.id)}>
            <Trash2 className="h-4 w-4" /> Delete step
          </button>
        </div>
      )}
    </div>
  );
}

function KeyValue({ label, value, onChange, keyPh, valPh }: any) {
  const rows: [string, string][] = Object.entries(value || {}) as any;
  const update = (i: number, k: string, v: string) => { const r = [...rows]; r[i] = [k, v]; onChange(Object.fromEntries(r)); };
  return (
    <div className="space-y-1.5">
      <div className="text-[12px] text-[#525252]">{label}</div>
      {rows.map(([k, v], i) => (
        <div key={i} className="flex gap-1">
          <input className="input w-[38%] font-mono text-[12px]" value={k} placeholder={keyPh} onChange={e => update(i, e.target.value, v)} />
          <input className="input flex-1 font-mono text-[12px]" value={v} placeholder={valPh} onChange={e => update(i, k, e.target.value)} />
          <button className="w-8 hover:bg-[#e8e8e8] flex items-center justify-center" onClick={() => onChange(Object.fromEntries(rows.filter((_, j) => j !== i)))} aria-label="Remove"><X className="h-3.5 w-3.5" /></button>
        </div>
      ))}
      <button className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] flex items-center gap-1" onClick={() => onChange({ ...value, [`field${rows.length + 1}`]: '' })}><Plus className="h-4 w-4" /> Add field</button>
    </div>
  );
}

function Checks({ value, onChange }: { value: any[]; onChange: (v: any[]) => void }) {
  const upd = (i: number, p: any) => onChange(value.map((c, j) => (j === i ? { ...c, ...p } : c)));
  return (
    <div className="space-y-2">
      <div className="text-[12px] text-[#525252]">Every row must pass</div>
      {value.map((c, i) => (
        <div key={i} className="bg-[#f4f4f4] p-2 space-y-1.5">
          <input className="input w-full font-mono text-[12px] !bg-white" value={c.expression || ''} placeholder="unitPrice > 0" onChange={e => upd(i, { expression: e.target.value, name: c.name || e.target.value })} />
          <div className="flex gap-1 items-center">
            <div className="flex-1"><Dropdown value={c.onFail || 'reject_row'} onChange={v => upd(i, { onFail: v })} options={[{ value: 'reject_row', label: 'Fail = drop the row' }, { value: 'fail_run', label: 'Fail = stop the run' }]} /></div>
            <button className="w-8 h-10 hover:bg-[#e8e8e8] flex items-center justify-center" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label="Remove"><X className="h-3.5 w-3.5" /></button>
          </div>
        </div>
      ))}
      <button className="h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] flex items-center gap-1" onClick={() => onChange([...value, { name: '', expression: '', onFail: 'reject_row' }])}><Plus className="h-4 w-4" /> Add check</button>
    </div>
  );
}

// API Response: what the caller gets back, picked from the earlier steps — no templates to type.
function ResponseFields({ d, set, nodes, self, ruleList, ruleRef, flows = [] }: { d: any; set: (p: any) => void; nodes: Node[]; self: string; ruleList: any[]; ruleRef: (r: any) => string; flows?: any[] }) {
  const mode: string = d.mode || (Array.isArray(d.fields) && d.fields.length ? 'fields' : d.body !== undefined && d.body !== '' ? 'custom' : 'all');
  // values the earlier steps produce
  const sources: { value: string; label: string; hint?: string }[] = [{ value: 'input.body', label: 'The request body', hint: 'request' }];
  // name results by the vocabulary of the project they come from
  const firstCall: any = nodes.find(n => String(n.type).toLowerCase() === 'calldecisionflow' && (n.data as any)?.flow);
  const termProject = (flows.find((f: any) => f.slug === firstCall?.data?.flow) || {}).projectId
    || (ruleList.find(r => nodes.some(n => (n.data as any)?.ruleSlug && (ruleRef(r) === (n.data as any).ruleSlug || r.slug === (n.data as any).ruleSlug))) || {}).projectId;
  const { label: termLabel } = useTerms(termProject);
  for (const n of nodes) {
    if (n.id === self) continue;
    const t = String(n.type).toLowerCase();
    const nd: any = n.data || {};
    if (t === 'rulecall' && nd.ruleSlug) {
      const key = nd.outputAs || String(nd.ruleSlug).split('/').pop()!.replace(/-/g, '_');
      const rule = ruleList.find(r => ruleRef(r) === nd.ruleSlug || r.slug === nd.ruleSlug);
      const outs: string[] = ((rule?.definition as any)?.outputs || []).map((o: any) => o.name).filter(Boolean);
      const step = nd.label || 'Rule';
      sources.push({ value: key, label: `${step}: whole result`, hint: rule?.name });
      outs.forEach(o => sources.push({ value: `${key}.${o}`, label: `${step}: ${termLabel(o)}`, hint: rule?.name }));
    } else if ((t === 'calldecisionflow') && nd.flow) {
      const key = nd.outputAs || 'decision';
      const fl = flows.find((f: any) => f.slug === nd.flow);
      sources.push({ value: key, label: `${fl?.name || nd.flow}: whole result` });
      flowFields(fl, ruleList).outputs.forEach(o => sources.push({ value: `${key}.${o}`, label: termLabel(o), hint: fl?.name || nd.flow }));
    } else if (nd.outputAs) {
      sources.push({ value: nd.outputAs, label: `${nd.label || t}: result` });
    }
  }
  const fields: { name: string; from: string }[] = Array.isArray(d.fields) && d.fields.length ? d.fields : [{ name: '', from: '' }];
  const setFields = (f: { name: string; from: string }[]) => set({ fields: f, mode: 'fields' });
  return <>
    <Field label="Status code" htmlFor="st-sc"><Text id="st-sc" mono value={d.status ?? 200} onChange={(v: string) => set({ status: Number(v) || 200 })} /></Field>
    <Field label="Respond with"><Dropdown value={mode} onChange={v => set({ mode: v, ...(v === 'all' ? { fields: [], body: '' } : v === 'fields' ? { body: '' } : { fields: [] }) })}
      options={[{ value: 'all', label: 'Everything the steps produced' }, { value: 'fields', label: 'Fields I choose' }, { value: 'custom', label: 'Custom JSON' }]} /></Field>
    {mode === 'fields' && <div className="space-y-2">
      <div className="grid grid-cols-[1fr_1.4fr_32px] gap-2 text-[12px] text-[#525252]"><span>Field name</span><span>Value</span><span /></div>
      {fields.map((f, i) => (
        <div key={i} className="grid grid-cols-[1fr_1.4fr_32px] gap-2 items-center">
          <input aria-label={`Field ${i + 1} name`} className="input w-full font-mono text-[13px] min-w-0"
            value={f.name} placeholder="decision" onChange={e => setFields(fields.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
          <Dropdown value={f.from} options={sources} onChange={v => setFields(fields.map((x, j) => j === i ? { from: v, name: x.name || v.split('.').pop()! } : x))} />
          <button aria-label={`Remove field ${i + 1}`} className="h-8 w-8 flex items-center justify-center hover:bg-[#e8e8e8]" onClick={() => setFields(fields.filter((_, j) => j !== i))}><Trash2 className="h-4 w-4" /></button>
        </div>
      ))}
      <button className="h-8 px-2 inline-flex items-center gap-1 text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setFields([...fields, { name: '', from: '' }])}><Plus className="h-4 w-4" />Add field</button>
    </div>}
    {mode === 'custom' && <Field label="Body (JSON; a value can be $result.decision)" htmlFor="st-body"><Area id="st-body" rows={8} value={typeof d.body === 'string' ? d.body : JSON.stringify(d.body ?? '', null, 2)} onChange={(v: string) => { try { set({ body: JSON.parse(v), mode: 'custom' }); } catch { set({ body: v, mode: 'custom' }); } }} /></Field>}
  </>;
}

