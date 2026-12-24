'use client';
// Settings of the Condition box (ordered branches + Otherwise) and the Decision engine box (a product, rules or a scorecard).
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Modal } from './ui';
import { STEP_COLOURS } from './PipelineNode';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { api, rulesApi } from '@/lib/api';
import { isReleased, isScorecard, namesOf, type Named } from '@/lib/pick';
import { Dropdown } from './Dropdown';
import { PriceField } from './OutsideCalls';
import { RefuseEmptyKey } from './RefuseEmptyKey';
import { ConditionBuilder, parseCondition } from './ConditionBuilder';

type Branch = { id: string; label?: string; condition?: string; product?: string; auto?: boolean };

/** Plain-word problems with the branch list: never fires, same as an earlier branch, empty. */
export function branchProblems(branches: Branch[]): string[] {
  const out: string[] = [];
  const rows = branches.map(b => { const p = parseCondition(b.condition || ''); return p && p.rows.every(r => r.field.trim()) ? { join: p.join, set: p.rows.map(r => `${r.field.trim()} ${r.op} ${String(r.value).trim()}`) } : null; });
  branches.forEach((b, i) => {
    const name = b.label || `Branch ${i + 1}`;
    if (!(b.condition || '').trim()) { out.push(`${name} has no condition, so it never fires.`); return; }
    for (let j = 0; j < i; j++) {
      const a = rows[j]; const me = rows[i];
      if (!a || !me) continue;
      // an earlier "all of" branch whose conditions are all part of this one catches every request this one would
      const covers = a.join === '&&' && (me.join === '&&' || me.set.length === 1) && a.set.every(x => me.set.includes(x));
      if (covers) { out.push(`${name} never fires: ${branches[j].label || `Branch ${j + 1}`} comes first and catches the same requests.`); break; }
    }
  });
  return out;
}

export function ConditionSettings({ d, set, fields }: { d: any; set: (p: any) => void; fields: string[] }) {
  const branches: Branch[] = d.branches || [];
  const put = (bs: Branch[]) => set({ branches: bs });
  const move = (i: number, by: number) => { const bs = [...branches]; const [x] = bs.splice(i, 1); bs.splice(i + by, 0, x); put(bs); };
  const problems = branchProblems(branches);
  return (
    <div className="space-y-4">
      <div className="text-[12px] text-[#525252]">Branches, first match wins</div>
      {branches.map((b, i) => (
        <div key={b.id} className="border border-[#e0e0e0] bg-white p-3 space-y-2">
          <div className="flex items-center gap-1">
            <input className="input flex-1 min-w-0 text-[13px]" value={b.label || ''} placeholder={`Branch ${i + 1}`} aria-label="Branch name"
              onChange={e => put(branches.map((x, j) => j === i ? { ...x, label: e.target.value } : x))} />
            <button className="h-8 w-7 grid place-items-center hover:bg-[#e8e8e8] disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp className="h-3.5 w-3.5" /></button>
            <button className="h-8 w-7 grid place-items-center hover:bg-[#e8e8e8] disabled:opacity-30" disabled={i === branches.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown className="h-3.5 w-3.5" /></button>
            <button className="h-8 w-7 grid place-items-center hover:bg-[#e8e8e8]" onClick={() => put(branches.filter((_, j) => j !== i))} aria-label="Remove branch"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
          <ConditionBuilder key={b.id} value={b.condition || ''} fields={fields} onChange={v => put(branches.map((x, j) => j === i ? { ...x, condition: v } : x))} />
          {b.product !== undefined && <div className="text-[12px] text-[#525252]">Sends to product <span className="font-mono text-[#161616]">{b.product}</span></div>}
        </div>
      ))}
      <button className="h-8 text-[14px] text-[#0f62fe] flex items-center gap-1"
        onClick={() => put([...branches, { id: `b${Date.now().toString(36)}`, label: '', condition: '' }])}><Plus className="h-4 w-4" /> Add branch</button>
      <div className="border border-dashed border-[#c6c6c6] px-3 py-2 text-[13px] text-[#525252]">Otherwise: every request no branch matched</div>
      {problems.map(p => <div key={p} className="text-[13px] text-[#a2191f]">{p}</div>)}
    </div>
  );
}

const ruleOpts = (rows: Named[]) => rows.filter(r => r.slug).map(r => ({ value: r.slug!, label: r.name || r.slug!, hint: isReleased(r) ? 'released' : 'draft' }));
const scorecards = (rows: Named[]) => ruleOpts(rows.filter(isScorecard));

export function EngineSettings({ d, set, projectId }: { d: any; set: (p: any) => void; projectId: string }) {
  const mode = d.mode || 'topic';
  const { data: topics = [] } = useQuery(namesOf('topic', projectId));
  const { data: list = [] } = useQuery(namesOf('rule', projectId, mode !== 'topic'));
  const pickable = mode === 'scorecard' ? scorecards(list) : ruleOpts(list);
  const chosen: string[] = d.rules || [];
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <div className="text-[12px] text-[#525252]">Runs</div>
        <Dropdown value={mode} onChange={v => set({ mode: v, rules: v === d.mode ? d.rules : [] })}
          options={[{ value: 'topic', label: 'A product' }, { value: 'rules', label: 'Rules from the Library, in order' }, { value: 'scorecard', label: 'A scorecard' }]} />
      </div>
      {mode === 'topic' && (
        <div className="space-y-1.5">
          <div className="text-[12px] text-[#525252]">Product</div>
          <Dropdown value={d.topicId} placeholder="Choose a product" onChange={v => { const t: any = (topics as any[]).find(x => x.id === v); set({ topicId: v, topicName: t?.product || t?.name, label: d.label && d.label !== 'Decision engine' ? d.label : (t?.product || t?.name) }); }}
            options={(topics as any[]).map(t => ({ value: t.id, label: t.product || t.name, hint: t.product ? t.name : undefined }))} />
          <div className="text-[12px] text-[#525252]">Runs the product's live release, with its champion / challenger split</div>
        </div>
      )}
      {mode !== 'topic' && <>
        {chosen.map((slug, i) => (
          <div key={`${slug}-${i}`} className="flex items-center gap-1">
            <span className="w-5 text-[12px] text-[#525252] tabular-nums">{i + 1}</span>
            <div className="flex-1 min-w-0"><Dropdown value={slug} options={pickable} onChange={v => set({ rules: chosen.map((x, j) => j === i ? v : x) })} /></div>
            <button className="h-8 w-7 grid place-items-center hover:bg-[#e8e8e8]" onClick={() => set({ rules: chosen.filter((_, j) => j !== i) })} aria-label="Remove"><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        ))}
        {(mode === 'rules' || !chosen.length) && (
          <div className="space-y-1.5">
            <Dropdown value="" placeholder={mode === 'scorecard' ? 'Choose a scorecard' : 'Add a rule'} options={pickable} onChange={v => set({ rules: mode === 'scorecard' ? [v] : [...chosen, v] })} />
          </div>
        )}
        <NewRuleHere projectId={projectId} scorecard={mode === 'scorecard'} onMade={slug => set({ rules: mode === 'scorecard' ? [slug] : [...chosen, slug] })} />
      </>}
      <div className="space-y-1.5">
        <div className="text-[12px] text-[#525252]">Answer saved as</div>
        <input className="input w-full font-mono text-[13px]" value={d.outputAs || 'decision'} onChange={e => set({ outputAs: e.target.value })} aria-label="Answer saved as" />
      </div>
    </div>
  );
}

const Lbl = ({ children }: { children: React.ReactNode }) => <div className="text-[12px] text-[#525252]">{children}</div>;
const In = ({ value, onChange, placeholder, mono, label }: { value?: any; onChange: (v: string) => void; placeholder?: string; mono?: boolean; label: string }) => (
  <input className={`input w-full min-w-0 ${mono ? 'font-mono text-[13px]' : 'text-[13px]'}`} aria-label={label} value={value ?? ''} placeholder={placeholder} onChange={e => onChange(e.target.value)} />
);

/** Rows of two fields with add / remove (name ← from, column ← from, name = expression). */
function Pairs({ rows, onChange, a, b, aLabel, bLabel, bMono = true }: { rows: any[]; onChange: (r: any[]) => void; a: string; b: string; aLabel: string; bLabel: string; bMono?: boolean }) {
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-[1fr_1fr_28px] gap-1"><Lbl>{aLabel}</Lbl><Lbl>{bLabel}</Lbl><span /></div>
      {rows.map((r, i) => (
        <div key={i} className="grid grid-cols-[1fr_1fr_28px] gap-1 items-center">
          <In label={aLabel} value={r[a]} onChange={v => onChange(rows.map((x, j) => j === i ? { ...x, [a]: v } : x))} />
          <In label={bLabel} mono={bMono} value={r[b]} onChange={v => onChange(rows.map((x, j) => j === i ? { ...x, [b]: v } : x))} />
          <button className="h-8 w-7 grid place-items-center hover:bg-[#e8e8e8]" aria-label="Remove" onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 className="h-3.5 w-3.5" /></button>
        </div>
      ))}
      <button className="h-8 text-[14px] text-[#0f62fe] flex items-center gap-1" onClick={() => onChange([...rows, {}])}><Plus className="h-4 w-4" /> Add</button>
    </div>
  );
}

/** Settings of the Scorecard, Model, Split, Calculation, Set values, Database lookup and Write to database boxes, and the "If it fails" line every step has. */
export function MoreSettings({ k, d, set, projectId, end }: { k: string; d: any; set: (p: any) => void; projectId: string; end: boolean }) {
  const { data: list = [] } = useQuery(namesOf('rule', projectId, k === 'scorecard'));
  const { data: models = [] } = useQuery({ queryKey: ['models', projectId], queryFn: () => api.get<any[]>(`/models?project_id=${projectId}`), enabled: k === 'model' });
  const { data: sets = [] } = useQuery({ queryKey: ['offer-sets', projectId], queryFn: () => api.get<any[]>(`/adaptive/offer-sets?project_id=${projectId}`), enabled: k === 'nextBestOffer' });
  const { data: conns = [] } = useQuery(namesOf('connection', projectId, k === 'dblookup' || k === 'dbwrite'));
  const connOpts = (conns as any[]).map(c => ({ value: c.slug, label: c.name || c.slug, hint: c.type }));
  const saveAs = (def: string) => <div className="space-y-1.5"><Lbl>Answer saved as</Lbl><In label="Answer saved as" mono value={d.outputAs ?? def} onChange={v => set({ outputAs: v })} /></div>;
  return (
    <div className="space-y-4">
      {k === 'switch' && <>
        <div className="space-y-1.5"><Lbl>Value</Lbl><In label="Value" mono value={d.value} placeholder="input.body.channel" onChange={v => set({ value: v })} /></div>
        <Lbl>Lines (values as a comma list)</Lbl>
        {(d.cases || []).map((c: any, i: number) => (
          <div key={c.id} className="grid grid-cols-[1fr_1fr_28px] gap-1 items-center">
            <In label="Name" value={c.label} placeholder={`Line ${i + 1}`} onChange={v => set({ cases: d.cases.map((x: any, j: number) => j === i ? { ...x, label: v } : x) })} />
            <In label="Values" value={c.equals} placeholder="Tablet, Kiosk" onChange={v => set({ cases: d.cases.map((x: any, j: number) => j === i ? { ...x, equals: v } : x) })} />
            <button className="h-8 w-7 grid place-items-center hover:bg-[#e8e8e8]" aria-label="Remove" onClick={() => set({ cases: d.cases.filter((_: any, j: number) => j !== i) })}><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
        ))}
        <button className="h-8 text-[14px] text-[#0f62fe] flex items-center gap-1" onClick={() => set({ cases: [...(d.cases || []), { id: `c${Date.now().toString(36)}`, equals: '' }] })}><Plus className="h-4 w-4" /> Add line</button>
        {(() => { const seen = new Map<string, string>(); const dup: string[] = []; (d.cases || []).forEach((c: any, i: number) => String(c.equals || '').split(',').map((x: string) => x.trim().toLowerCase()).filter(Boolean).forEach((v: string) => { if (seen.has(v)) dup.push(`"${v}" is on ${seen.get(v)} and ${c.label || `line ${i + 1}`}; only the first is used.`); else seen.set(v, c.label || `line ${i + 1}`); })); return dup.map(t => <div key={t} className="text-[13px] text-[#a2191f]">{t}</div>); })()}
      </>}
      {k === 'wait' && <div className="space-y-1.5"><Lbl>Wait (ms, at most 30,000)</Lbl><In label="Wait" value={d.ms ?? 0} onChange={v => set({ ms: Math.min(30000, Math.max(0, Number(v) || 0)) })} /></div>}
      {k === 'stop' && <>
        <div className="space-y-1.5"><Lbl>Status (APIs; empty: return to the caller)</Lbl><In label="Status" value={d.status ?? ''} onChange={v => set({ status: v ? Number(v) || undefined : undefined })} /></div>
        <div className="space-y-1.5"><Lbl>Answer with the field</Lbl><In label="Answer" mono value={d.from} placeholder="decision" onChange={v => set({ from: v || undefined })} /></div>
      </>}
      {k === 'decisiontable' && <>
        <div className="space-y-1.5"><Lbl>Rows that apply</Lbl><Dropdown value={d.hit || 'first'} onChange={v => set({ hit: v })} options={[{ value: 'first', label: 'The first that matches' }, { value: 'all', label: 'Every match, later rows win' }]} /></div>
        {(d.rows || []).map((r: any, i: number) => (
          <div key={i} className="border border-[#e0e0e0] bg-white p-3 space-y-2">
            <div className="flex items-center justify-between"><span className="text-[12px] text-[#525252]">Row {i + 1} — when</span>
              <button className="h-7 w-7 grid place-items-center hover:bg-[#e8e8e8]" aria-label="Remove row" onClick={() => set({ rows: d.rows.filter((_: any, j: number) => j !== i) })}><Trash2 className="h-3.5 w-3.5" /></button></div>
            <ConditionBuilder value={r.when || ''} onChange={v => set({ rows: d.rows.map((x: any, j: number) => j === i ? { ...x, when: v } : x) })} />
            <Lbl>Then set</Lbl>
            <Pairs rows={r.set || []} onChange={rs => set({ rows: d.rows.map((x: any, j: number) => j === i ? { ...x, set: rs } : x) })} a="name" b="value" aLabel="Name" bLabel="Value" bMono={false} />
          </div>
        ))}
        <button className="h-8 text-[14px] text-[#0f62fe] flex items-center gap-1" onClick={() => set({ rows: [...(d.rows || []), { when: '', set: [] }] })}><Plus className="h-4 w-4" /> Add row</button>
        {(d.rows || []).some((r: any, i: number) => !String(r.when || '').trim() && i < (d.rows || []).length - 1 && (d.hit || 'first') === 'first') && <div className="text-[13px] text-[#a2191f]">A row with no condition matches everything, so the rows after it never apply.</div>}
        {saveAs('table')}
      </>}
      {k === 'filterlist' && <>
        <div className="space-y-1.5"><Lbl>List</Lbl><In label="List" mono value={d.from} placeholder="input.body.items" onChange={v => set({ from: v })} /></div>
        <div className="space-y-1.5"><Lbl>Keep the items where</Lbl><In label="Keep where" mono value={d.where} placeholder="outcome === 'Approve'" onChange={v => set({ where: v })} /></div>
        {saveAs('kept')}
      </>}
      {k === 'sortlist' && <>
        <div className="space-y-1.5"><Lbl>List</Lbl><In label="List" mono value={d.from} placeholder="kept" onChange={v => set({ from: v })} /></div>
        <div className="space-y-1.5"><Lbl>By</Lbl><In label="Sort by" mono value={d.by} placeholder="line" onChange={v => set({ by: v })} /></div>
        <div className="space-y-1.5"><Lbl>Order</Lbl><Dropdown value={d.order || 'asc'} onChange={v => set({ order: v })} options={[{ value: 'asc', label: 'Low first' }, { value: 'desc', label: 'High first' }]} /></div>
        <div className="space-y-1.5"><Lbl>Keep the first (empty: all)</Lbl><In label="Top" value={d.top ?? ''} onChange={v => set({ top: v ? Number(v) || undefined : undefined })} /></div>
        {saveAs('sorted')}
      </>}
      {k === 'cache' && <>
        <div className="space-y-1.5"><Lbl>Does</Lbl><Dropdown value={d.mode || 'get'} onChange={v => set({ mode: v })} options={[{ value: 'get', label: 'Read a kept value' }, { value: 'set', label: 'Keep a value' }]} /></div>
        <div className="space-y-1.5"><Lbl>Key</Lbl><In label="Key" mono value={d.key} placeholder="offer-{{input.body.applicationId}}" onChange={v => set({ key: v })} /></div>
        {d.mode === 'set' ? <>
          <div className="space-y-1.5"><Lbl>Value from</Lbl><In label="Value" mono value={d.from} placeholder="decision" onChange={v => set({ from: v })} /></div>
          <div className="space-y-1.5"><Lbl>Keep for (seconds)</Lbl><In label="Seconds" value={d.ttlSeconds ?? 300} onChange={v => set({ ttlSeconds: Math.max(1, Number(v) || 300) })} /></div>
        </> : saveAs('cached')}
      </>}
      {(k === 'notifyStep' || k === 'notifystep') && <>
        <div className="space-y-1.5"><Lbl>Webhook address (Teams, Slack or any)</Lbl><In label="Address" mono value={d.url} onChange={v => set({ url: v })} /></div>
        <div className="space-y-1.5"><Lbl>Message</Lbl><In label="Message" value={d.message} placeholder="{{decision.outcome}} for {{input.body.applicationId}}" onChange={v => set({ message: v })} /></div>
        <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={!!d.withData} onChange={e => set({ withData: e.target.checked })} /> Send the decision with it</label>
        <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={!!d.wait} onChange={e => set({ wait: e.target.checked })} /> Wait for the reply</label>
      </>}
      {k === 'humantask' && <>
        <div className="space-y-1.5"><Lbl>Team</Lbl><In label="Team" value={d.team} onChange={v => set({ team: v })} /></div>
        <div className="space-y-1.5"><Lbl>Title</Lbl><In label="Title" value={d.title} placeholder="Review {{input.body.applicationId}}" onChange={v => set({ title: v })} /></div>
        <div className="space-y-1.5"><Lbl>Due within (hours)</Lbl><In label="Hours" value={d.slaHours ?? 24} onChange={v => set({ slaHours: Math.max(1, Number(v) || 24) })} /></div>
        <div className="space-y-1.5"><Lbl>Answer meanwhile</Lbl><In label="Outcome" value={d.outcome ?? 'Refer'} onChange={v => set({ outcome: v })} /></div>
        {saveAs('task')}
      </>}
      {k === 'parallel' && <div className="space-y-1.5"><Lbl>At most this many at once</Lbl><In label="Limit" placeholder="All" value={d.limit ?? ''} onChange={v => set({ limit: v ? Math.max(1, Number(v) || 1) : undefined })} /></div>}
      {k === 'join' && <>
        <div className="space-y-1.5"><Lbl>Wait for</Lbl><Dropdown value={d.wait || 'all'} onChange={v => set({ wait: v })} options={[{ value: 'all', label: 'Every line' }, { value: 'any', label: 'The first answer' }, { value: 'first', label: 'The first few answers' }]} /></div>
        {d.wait === 'first' && <div className="space-y-1.5"><Lbl>How many</Lbl><In label="How many" value={d.n ?? 1} onChange={v => set({ n: Math.max(1, Number(v) || 1) })} /></div>}
        <div className="space-y-1.5"><Lbl>Stop waiting after (ms, empty: no limit)</Lbl><In label="Timeout" value={d.timeoutMs ?? ''} onChange={v => set({ timeoutMs: v ? Number(v) || undefined : undefined })} /></div>
        <div className="space-y-1.5"><Lbl>Answers</Lbl><Dropdown value={d.strategy || 'combine'} onChange={v => set({ strategy: v })} options={[{ value: 'combine', label: 'Combine every field' }, { value: 'first', label: 'Keep the fastest' }, { value: 'priority', label: 'Keep the first by priority' }]} /></div>
        {d.strategy === 'priority' && <div className="space-y-1.5"><Lbl>Priority (step names, comma list)</Lbl><In label="Priority" value={(d.priority || []).join(', ')} onChange={v => set({ priority: v.split(',').map(x => x.trim()).filter(Boolean) })} /></div>}
        <div className="space-y-1.5"><Lbl>When a line fails</Lbl><Dropdown value={d.onError || 'continue'} onChange={v => set({ onError: v })} options={[{ value: 'continue', label: 'Go on with the other answers' }, { value: 'stop', label: 'Stop the flow' }]} /></div>
        {saveAs('parallel')}
      </>}
      {k === 'foreach' && <>
        <div className="space-y-1.5"><Lbl>List</Lbl><In label="List" mono value={d.list} placeholder="input.body.items" onChange={v => set({ list: v })} /></div>
        <div className="space-y-1.5"><Lbl>Each item is called</Lbl><In label="Item name" mono value={d.itemAs ?? 'item'} onChange={v => set({ itemAs: v })} /></div>
        <div className="space-y-1.5"><Lbl>For each item run a rule (slug)</Lbl><In label="Rule" mono value={d.rule} onChange={v => set({ rule: v })} /></div>
        <div className="space-y-1.5"><Lbl>At most this many at once</Lbl><In label="Limit" value={d.limit ?? 4} onChange={v => set({ limit: Math.max(1, Number(v) || 1) })} /></div>
        <div className="space-y-1.5"><Lbl>Longest list it takes (a longer one stops the flow)</Lbl><In label="Longest list" value={d.max ?? ''} placeholder="10000" onChange={v => set({ max: Number(v) > 0 ? Math.min(100_000, Math.floor(Number(v))) : undefined })} /></div>
        <div className="space-y-1.5"><Lbl>When an item fails</Lbl><Dropdown value={d.onItemError || 'stop'} onChange={v => set({ onItemError: v })} options={[{ value: 'stop', label: 'Stop the flow' }, { value: 'continue', label: 'Go on with the other items' }]} /></div>
        {saveAs('results')}
      </>}
      {k === 'aggregate' && <>
        <div className="space-y-1.5"><Lbl>Over the list</Lbl><In label="List" mono value={d.from ?? 'parallel.list'} onChange={v => set({ from: v })} /></div>
        <div className="space-y-1.5"><Lbl>Measures</Lbl>
          {(d.measures || []).map((m: any, i: number) => (
            <div key={i} className="grid grid-cols-[1fr_96px_1fr_28px] gap-1 items-center">
              <In label="Name" value={m.name} onChange={v => set({ measures: d.measures.map((x: any, j: number) => j === i ? { ...x, name: v } : x) })} />
              <Dropdown value={m.op || 'count'} onChange={v => set({ measures: d.measures.map((x: any, j: number) => j === i ? { ...x, op: v } : x) })}
                options={['count', 'sum', 'min', 'max', 'avg', 'any', 'all', 'best', 'worst', 'list'].map(o => ({ value: o, label: o }))} />
              <In label="Field" mono value={m.field} placeholder="value" onChange={v => set({ measures: d.measures.map((x: any, j: number) => j === i ? { ...x, field: v } : x) })} />
              <button className="h-8 w-7 grid place-items-center hover:bg-[#e8e8e8]" aria-label="Remove" onClick={() => set({ measures: d.measures.filter((_: any, j: number) => j !== i) })}><Trash2 className="h-3.5 w-3.5" /></button>
              <div className="col-span-4"><In label="Only rows where" mono value={m.where} placeholder="only rows where, e.g. outcome === 'Approve'" onChange={v => set({ measures: d.measures.map((x: any, j: number) => j === i ? { ...x, where: v } : x) })} /></div>
            </div>
          ))}
          <button className="h-8 text-[14px] text-[#0f62fe] flex items-center gap-1" onClick={() => set({ measures: [...(d.measures || []), { name: '', op: 'count' }] })}><Plus className="h-4 w-4" /> Add measure</button>
        </div>
        <div className="space-y-1.5"><Lbl>Group by (empty: one summary)</Lbl><In label="Group by" mono value={d.groupBy} onChange={v => set({ groupBy: v || undefined })} /></div>
        {saveAs('summary')}
      </>}
      {(k === 'errorHandler' || k === 'errorhandler') && <>
        <Lbl>Fallback values (the failure is kept as error)</Lbl>
        <Pairs rows={d.fields || []} onChange={r => set({ fields: r })} a="name" b="value" aLabel="Name" bLabel="Value" bMono={false} />
        {saveAs('fallback')}
      </>}
      {k === 'scorecard' && <>
        <div className="space-y-1.5"><Lbl>Scorecard</Lbl>
          <Dropdown value={d.rule} placeholder="Choose a scorecard" onChange={v => set({ rule: v })}
            options={scorecards(list)} /></div>
        {saveAs('score')}
      </>}
      {k === 'model' && <>
        <div className="space-y-1.5"><Lbl>Model (its published version runs)</Lbl>
          <Dropdown value={d.model} placeholder="Choose a model" onChange={v => set({ model: v })} options={(models as any[]).map(m => ({ value: m.slug, label: m.name || m.slug, hint: m.kind || m.algorithm }))} /></div>
        <Lbl>Model inputs (empty: the whole request)</Lbl>
        <Pairs rows={d.fields || []} onChange={r => set({ fields: r })} a="name" b="from" aLabel="Model input" bLabel="From" />
        {saveAs('model')}
      </>}
      {k === 'nextBestOffer' && <>
        <div className="space-y-1.5"><Lbl>Offer set</Lbl>
          <Dropdown value={d.setId} placeholder="Choose an offer set" onChange={v => set({ setId: v, setName: (sets as any[]).find(x => x.id === v)?.name })} options={(sets as any[]).map(x => ({ value: x.id, label: x.name, hint: `${x.offers} offers · top ${x.topN}` }))} /></div>
        <div className="space-y-1.5"><Lbl>Customer data from (empty: the whole request)</Lbl><In label="Customer data from" mono value={d.from} placeholder="input.body.customer" onChange={v => set({ from: v })} /></div>
        {saveAs('offers')}
      </>}
      {k === 'split' && <>
        <div className="space-y-1.5"><Lbl>Share that goes to the challenger (%)</Lbl><In label="Challenger share" value={d.percent ?? 10} onChange={v => set({ percent: Math.max(0, Math.min(100, Number(v) || 0)) })} /></div>
        <div className="space-y-1.5"><Lbl>Same answer for the same</Lbl><In label="Split key" mono value={d.key} placeholder="input.body.applicationId" onChange={v => set({ key: v })} /></div>
      </>}
      {k === 'calculation' && <>
        <Pairs rows={d.items || []} onChange={r => set({ items: r })} a="name" b="expression" aLabel="Name" bLabel="Calculation" />
        {saveAs('calc')}
      </>}
      {k === 'setvalues' && <>
        <Pairs rows={d.fields || []} onChange={r => set({ fields: r })} a="name" b="from" aLabel="Name" bLabel="From field" />
        {saveAs('values')}
      </>}
      {k === 'dblookup' && <>
        <div className="space-y-1.5"><Lbl>Connection</Lbl><Dropdown value={d.connection} placeholder="Choose a connection" onChange={v => set({ connection: v })} options={connOpts} /></div>
        <div className="space-y-1.5"><Lbl>Query</Lbl>
          <textarea className="input !h-auto w-full py-2 font-mono text-[13px]" rows={4} aria-label="Query" value={d.sql || ''} placeholder="SELECT * FROM customers WHERE id = {{input.body.customerId}}" onChange={e => set({ sql: e.target.value })} /></div>
        <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={!!d.many} onChange={e => set({ many: e.target.checked })} /> Keep every row</label>
        {d.many && <div className="space-y-1.5"><Lbl>Most rows it keeps (more stop the flow)</Lbl><In label="Most rows" value={d.maxRows ?? ''} placeholder="1000" onChange={v => set({ maxRows: Number(v) > 0 ? Math.min(50_000, Math.floor(Number(v))) : undefined })} /></div>}
        {saveAs('found')}
        <PriceField value={d.price} onChange={price => set({ price })} />
      </>}
      {k === 'dbwrite' && <>
        <div className="space-y-1.5"><Lbl>Connection</Lbl><Dropdown value={d.connection} placeholder="Choose a connection" onChange={v => set({ connection: v })} options={connOpts} /></div>
        <div className="space-y-1.5"><Lbl>Table</Lbl><In label="Table" mono value={d.table} onChange={v => set({ table: v })} /></div>
        <Pairs rows={d.fields || []} onChange={r => set({ fields: r })} a="column" b="from" aLabel="Column" bLabel="From field" />
        <div className="space-y-1.5"><Lbl>Update the row with the same (columns, comma list)</Lbl><In label="Key columns" mono value={(d.key || []).join(', ')} onChange={v => set({ key: v.split(',').map(x => x.trim()).filter(Boolean) })} /></div>
        <RefuseEmptyKey data={d} set={set} />
      </>}
      <div className="space-y-1.5">
        <Lbl>Colour</Lbl>
        <Dropdown value={d.color || ''} onChange={v => set({ color: v || undefined })} options={[{ value: '', label: 'Default' }, ...STEP_COLOURS.map(c => ({ value: c.name, label: c.name[0].toUpperCase() + c.name.slice(1) }))]} />
      </div>
      {!end && !/^(input|apiInput|apiinput|trigger)$/.test(k) && (
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1.5"><Lbl>If it fails, try again</Lbl><In label="Tries" value={d.retries ?? 0} onChange={v => set({ retries: Math.max(0, Math.min(5, Number(v) || 0)) || undefined })} /></div>
          <div className="space-y-1.5"><Lbl>Wait between (ms)</Lbl><In label="Wait between tries" value={d.retryWaitMs ?? 200} onChange={v => set({ retryWaitMs: Math.max(0, Math.min(10000, Number(v) || 0)) })} /></div>
        </div>
      )}
      {!end && !/^(input|apiInput|apiinput|trigger)$/.test(k) && (
        <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" checked={!!d.onError} onChange={e => set({ onError: e.target.checked })} /> If it fails, go another way</label>
      )}
    </div>
  );
}

const KINDS = [
  { value: 'DECISION_TABLE', label: 'Check and give reasons' },
  { value: 'FORMULA', label: 'Work out a value' },
  { value: 'SCORECARD', label: 'Points (scorecard)' },
  { value: 'LOOKUP', label: 'Look up a value' },
];

/** Make a Library rule owned by the project and edit it here, in the same editor as the Rules page. */
function NewRuleHere({ projectId, scorecard, onMade }: { projectId: string; scorecard?: boolean; onMade: (slug: string) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(''); const [type, setType] = useState(scorecard ? 'SCORECARD' : 'DECISION_TABLE');
  const [made, setMade] = useState<any | null>(null); const [err, setErr] = useState<string | null>(null); const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true); setErr(null);
    try {
      const r: any = await rulesApi.create({ project_id: projectId, name: name.trim(), type, ...(type === 'FORMULA' && { definition: { lines: [] } }) });
      setMade(r); onMade(r.slug); qc.invalidateQueries({ queryKey: ['rules', projectId] });
    } catch (e: any) { setErr(String(e?.message || e)); } finally { setBusy(false); }
  };
  const close = () => { setOpen(false); setMade(null); setName(''); qc.invalidateQueries({ queryKey: ['rules', projectId] }); };
  return <>
    <button className="h-8 text-[14px] text-[#0f62fe] flex items-center gap-1" onClick={() => setOpen(true)}><Plus className="h-4 w-4" /> New rule here</button>
    {open && !made && (
      <Modal title="New rule" onClose={close} onSubmit={create} submitLabel="Create" submitDisabled={!name.trim() || busy} error={err}>
        <div className="grid gap-4">
          <div className="space-y-1.5"><div className="text-[12px] text-[#525252]">Name</div>
            <input className="input w-full" aria-label="Rule name" value={name} onChange={e => setName(e.target.value)} /></div>
          <div className="space-y-1.5"><div className="text-[12px] text-[#525252]">Kind</div>
            <Dropdown value={type} onChange={setType} options={scorecard ? KINDS.filter(k => k.value === 'SCORECARD') : KINDS} /></div>
        </div>
      </Modal>
    )}
    {open && made && (
      <Modal title={made.name} onClose={close} wide="xl">
        <iframe title={made.name} className="w-full h-[70vh] border-0 bg-white" src={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/p/${projectId}/rules/${made.id}?embed=1`} />
      </Modal>
    )}
  </>;
}
