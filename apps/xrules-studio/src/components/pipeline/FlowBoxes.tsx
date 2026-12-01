'use client';
// Settings of the Condition box (ordered branches + Otherwise) and the Decision engine box (a product, rules or a scorecard).
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { api, rulesApi } from '@/lib/api';
import { Dropdown } from './Dropdown';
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

export function EngineSettings({ d, set, projectId }: { d: any; set: (p: any) => void; projectId: string }) {
  const mode = d.mode || 'topic';
  const { data: topics = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const { data: rules } = useQuery({ queryKey: ['rules', projectId], queryFn: () => rulesApi.list(projectId), enabled: mode !== 'topic' });
  const list: any[] = Array.isArray(rules) ? rules : ((rules as any)?.data || (rules as any)?.items || []);
  const pickable = list.filter(r => mode === 'scorecard' ? r.ruleType === 'SCORECARD' || r.type === 'SCORECARD' : true).map(r => ({ value: r.slug, label: r.name || r.slug, hint: r.status === 'PUBLISHED' ? 'released' : 'draft' }));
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
        <a className="h-8 text-[14px] text-[#0f62fe] flex items-center gap-1" href={`${process.env.NEXT_PUBLIC_BASE_PATH || ''}/projects/${projectId}/rules?new=1`} target="_blank" rel="noreferrer"><Plus className="h-4 w-4" /> New rule here</a>
      </>}
      <div className="space-y-1.5">
        <div className="text-[12px] text-[#525252]">Answer saved as</div>
        <input className="input w-full font-mono text-[13px]" value={d.outputAs || 'decision'} onChange={e => set({ outputAs: e.target.value })} aria-label="Answer saved as" />
      </div>
    </div>
  );
}
