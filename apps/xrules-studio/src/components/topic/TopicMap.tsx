'use client';
// A product's rules: a list by step to find and open them, or the same rules as a map: what comes in (words), what is decided
// (numbered boxes), what goes out. In the map a press on a box keeps the rules it uses and those using it, the rest fade.
// Find, the filter, List or Map, the rule in focus and the opened rule or step are in the address, so Back returns to them.
import { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { OverflowMenu, WorkArea } from '@/components/ui/frame';
import { EditableName } from '@/components/ui/EditableName';
import { Btn } from '@/components/pipeline/ui';
import { Segments } from '@/components/test/Segments';
import { useAddress } from '@/lib/address';
import { cannotView, lineCount, productGroups, unseen, type Group, type Numbered as Box } from '@/lib/rule-lines';
import { TopicTestsLine } from './TopicTests';
import { AddRule, type AddStart } from './AddRule';
import { onAddress } from './find-box';
import { RuleList, RuleReads, type ReadsLinks } from './RuleList';
import type { Journey } from './TopicJourney';
import { listState } from '@/lib/rule-status';
import { api } from '@/lib/api';
import { moreHidden } from '@/lib/pick';
import { useTerms } from '@/lib/terms';
import { kindName } from '@/lib/kinds';
import { useDevMode } from '@/lib/devmode';
import { tableSentences } from '@/components/review/sentences';
import { Chip, type LinkItem } from '@/components/links/Links';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { StrategySteps } from './StrategySteps';
import { StagePanel, useStages } from './TopicStages';
import { LibrarySection, originListsLines, originOf } from './Library';
import { FormulaWords } from '@/components/rule/FormulaWords';
import { LookupTable } from '@/components/rule/LookupTable';
import { TableLine } from '@/components/rule/TableLine';
import { asLookup } from '@/lib/lookupFormula';

type Word = { id: string; name: string; note?: string; requested: boolean; href?: string; by: string[] };
type Out = { id: string; name: string; sub: string; item?: LinkItem; from: string[] };

const stateText = (d: any, now?: Journey['items']) => { const w = listState(d, now?.find(x => x.id === d.id)).words; return w[0].toLowerCase() + w.slice(1); };
const tests = (d: any) => d.tests?.total ? `tests ${d.tests.pass}/${d.tests.total}` : '';
const href = (pid: string, d: any) => d.kind === 'flow' ? `/p/${pid}/flows/${d.id}` : `/p/${pid}/rules/${d.id}`;

export function TopicMap({ projectId, topic, now, canWrite, canTest = canWrite, onSimulate }: { projectId: string; topic: any; /** what is approved and what callers get, per rule */ now?: Journey['items']; canWrite: boolean; /** may add and change cases, also while the product waits for approval */ canTest?: boolean; onSimulate: () => void }) {
  const { label } = useTerms(projectId);
  const state = (d: any) => stateText(d, now);
  // an archived decision does not run, so it is not on the map (Settings › Restore brings it back where it was)
  const ds: any[] = useMemo(() => (topic.decisions || []).filter((d: any) => String(d.status).toLowerCase() !== 'archived'), [topic.decisions]);
  const st = useStages(topic); const at = useAddress();
  // the rule or the step whose full view is open
  const show = at.get('show'); const openStage = topic.shape === 'steps' && st.stages.some(s => s.id === show) ? show : null; const open = show && !openStage ? show : null;
  const setOpen = (id: string | null) => at.set({ show: id }); const pickStage = (id: string) => at.set({ show: id });
  const onMap = at.get('map') === '1' && !at.get('find') && at.get('failing') !== '1'; const failing = at.get('failing') === '1';
  // Find answers while typing; the address follows a moment later, and Back or a link puts its words in the box
  const [find, setFind] = useState(() => at.get('find')); const q = useDeferredValue(find); const setAt = useRef(at.set); setAt.current = at.set;
  const kept = at.get('find'); const list = !onMap || !!find.trim();   // what is found is lines, so it is a list
  const written = useRef<string[]>([]);
  useEffect(() => { const a = onAddress(kept, written.current); written.current = a.written; if (a.show !== null) setFind(a.show); }, [kept]);
  useEffect(() => { const w = find.trim(); if (w === kept) return; const h = setTimeout(() => { written.current.push(w); setAt.current({ find: w }); }, 300); return () => clearTimeout(h); }, [find, kept]);
  const [adding, setAdding] = useState<AddStart | null>(null);
  // focus: a rule, a data item or an answer picked on the map; lines are drawn for it only
  const [focus, setFocus] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [allWords, setAllWords] = useState(false);

  // numbered boxes, grouped by question or by step
  const groups: Group[] = useMemo(() => productGroups(topic, ds), [topic, ds]);
  const boxes = groups.flatMap(g => g.boxes);
  const numOf = (id: string) => boxes.find(b => b.d.id === id)?.n;

  const { data: cases = [] } = useQuery({ queryKey: ['topic-tests', topic.id], queryFn: () => api.get<any[]>(`/platform/tests/target/topic/${topic.id}`) });
  const { data: links } = useQuery({ queryKey: ['topic-links', topic.id, ds.map(d => d.id).join()],
    queryFn: async () => { const m: Record<string, any> = {}; await Promise.all(ds.map(async d => { m[d.id] = await api.get<any>(`/platform/links/${d.kind === 'flow' ? 'flow' : 'rule'}/${d.id}`).catch(() => null); })); return m; } });

  const { words, outs, inner, made } = useMemo(() => {
    const w = new Map<string, Word>(); const o = new Map<string, Out>(); const inner: [string, string][] = [];
    const inTopic = new Set<string>(ds.map(d => d.id));
    const usedInside = new Set<string>();
    // a word another box here works out is a line between the boxes, not something coming in
    const made = new Map<string, string>();
    ds.forEach(d => [...(d.definition?.outputs || []).map((x: any) => x?.name), ...(d.type === 'FORMULA' ? (d.definition?.lines || []).map((x: any) => x?.name) : [])].filter(Boolean).forEach((n: string) => { if (!made.has(n)) made.set(n, d.id); }));
    for (const d of ds) {
      const l = links?.[d.id]; if (!l) continue;
      for (const u of l.uses) {
        const maker = u.kind === 'word' ? made.get(u.id) : undefined;
        if (maker && maker !== d.id) { if (!inner.some(([a, b]) => a === maker && b === d.id)) inner.push([maker, d.id]); usedInside.add(maker); }
        else if (u.kind === 'word' || u.kind === 'data') {
          const x = w.get(u.id) || { id: u.id, name: u.name, note: u.kind === 'data' ? 'data set' : undefined, requested: u.note === 'requested', href: u.href, by: [] as string[] };
          x.by.push(d.id); w.set(u.id, x);
        } else if (inTopic.has(u.id) && !inner.some(([a, b]) => a === u.id && b === d.id)) { inner.push([u.id, d.id]); usedInside.add(u.id); }
      }
      for (const u of l.usedBy) {
        if (inTopic.has(u.id)) { if (u.kind === 'decision' && !inner.some(([a, b]) => a === d.id && b === u.id)) { inner.push([d.id, u.id]); usedInside.add(d.id); } continue; }
        const x = o.get(u.id) || { id: u.id, name: u.name, sub: u.kind === 'api' ? `API${u.note ? ` · ${u.note}` : ''}` : 'used by flow', item: u, from: [] as string[] };
        x.from.push(d.id); o.set(u.id, x);
      }
    }
    // results: what the boxes nothing else in this topic uses hand back
    for (const d of ds) {
      if (usedInside.has(d.id)) continue;
      const names: string[] = d.kind === 'rule' ? (d.definition?.outputs || []).map((x: any) => x?.name).filter(Boolean) : (d.graph?.nodes || []).filter((x: any) => x.type === 'output').map((x: any) => x.data?.label).filter(Boolean);
      const lines: string[] = d.type === 'FORMULA' ? (d.definition?.lines || []).map((x: any) => x?.name).filter(Boolean).slice(-1) : [];
      const res = [...names, ...lines].map(x => label(x));
      const name = Array.from(new Set(res)).join(' · ');
      // two boxes handing back the same word show once, drawn from both
      const same = name && Array.from(o.values()).find(x => x.sub === 'result' && x.name === name);
      if (same) same.from.push(d.id); else if (res.length) o.set(`r:${d.id}`, { id: `r:${d.id}`, name, sub: 'result', from: [d.id] });
    }
    // what the product answers: its outcome, the code sent to other systems, the reasons, and every value its cases check
    const so = topic.settings?.outputs || {};
    const answer: Out[] = [
      { id: 'a:outcome', name: so.decision ? label(so.decision) : 'Outcome', sub: 'outcome', from: [] },
      ...(so.result ? [{ id: 'a:sent', name: label(so.result), sub: 'outcome sent as', from: [] }] : []),
      { id: 'a:reasons', name: so.reasons ? label(so.reasons) : 'Reasons', sub: 'reasons', from: [] },
      ...(so.reasonText ? [{ id: 'a:reasonText', name: label(so.reasonText), sub: 'reason text', from: [] }] : []),
    ];
    const taken = new Set(['outcome', 'decisionResult', 'reasons', 'reason', 'reasonText', ...Object.values(so).filter(Boolean).map(String)].map(x => x.toLowerCase()));
    const shown = new Set(Array.from(o.values()).flatMap(x => x.name.split(' · ').map(n => n.toLowerCase())));
    const checked = Array.from(new Set((cases as any[]).filter(c => !c._removed).flatMap(c => (c.expectations || []).map((e: any) => String(e?.path || '').replace(/^\$\.?/, ''))).filter(Boolean)));
    for (const p of checked) if (!taken.has(p.toLowerCase()) && !shown.has(label(p).toLowerCase())) answer.push({ id: `c:${p}`, name: label(p), sub: 'checked by cases', from: [] });
    return { words: Array.from(w.values()), outs: [...answer, ...Array.from(o.values())], inner, made };
  }, [ds, links, label, topic.settings, cases]);

  // what the focus touches: the rules it uses (up) and the rules that use it (down)
  const rel = useMemo(() => {
    const up = new Set<string>(), down = new Set<string>(), nodes = new Set<string>();
    const edges: [string, string][] = [];
    if (!focus) return null;
    const [k, id] = [focus.slice(0, 1), focus.slice(2)];
    if (k === 'b') {
      nodes.add(focus);
      inner.forEach(([f, t]) => { if (t === id) { up.add(f); edges.push([`b:${f}`, focus]); } if (f === id) { down.add(t); edges.push([focus, `b:${t}`]); } });
      words.forEach(w => { if (w.by.includes(id)) { nodes.add(`w:${w.id}`); edges.push([`w:${w.id}`, focus]); } });
      outs.forEach(o => { if (o.from.includes(id)) { nodes.add(`o:${o.id}`); edges.push([focus, `o:${o.id}`]); } });
    } else if (k === 'w') {
      nodes.add(focus);
      words.find(w => w.id === id)?.by.forEach(r => { down.add(r); edges.push([focus, `b:${r}`]); });
    } else if (k === 'o') {
      nodes.add(focus);
      const o = outs.find(x => x.id === id);
      // a named result comes from its boxes; the topic's outcome comes from the boxes nothing else here uses
      const ends = o?.from.length ? o.from : ds.map(d => d.id).filter(d => !inner.some(([f]) => f === d));
      const stack = [...ends]; ends.forEach(e => edges.push([`b:${e}`, focus]));
      while (stack.length) { const x = stack.pop()!; if (up.has(x)) continue; up.add(x); inner.forEach(([f, t]) => { if (t === x && !up.has(f)) stack.push(f); }); }
    }
    up.forEach(x => nodes.add(`b:${x}`)); down.forEach(x => nodes.add(`b:${x}`));
    return { up, down, nodes, edges };
  }, [focus, inner, words, outs, ds]);

  useEffect(() => {
    if (!focus) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setFocus(null); };
    document.addEventListener('keydown', key); return () => document.removeEventListener('keydown', key);
  }, [focus]);
  const pick = (k: string) => setFocus(f => f === k ? null : k);
  const jump = (id: string) => {
    const n = wrap.current?.querySelector(`[data-node="b:${CSS.escape(id)}"]`) as HTMLElement | null;
    n?.scrollIntoView({ behavior: 'smooth', block: 'center' }); (n?.querySelector('[data-pick]') as HTMLElement | null)?.focus({ preventScroll: true });
    setFlash(id); setTimeout(() => setFlash(x => x === id ? null : x), 1400);
  };

  // lines for the focus only, measured from the drawn boxes and kept inside the map
  const wrap = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<string[]>([]);
  const last = useRef('');
  useLayoutEffect(() => {
    const el = wrap.current; if (!el || open || openStage || list) return;
    const draw = () => {
      const out: string[] = [];
      // an answer can come from many rules: highlighting says it, lines would only cross the cards
      if (rel && focus?.startsWith('b:')) {
        const base = el.getBoundingClientRect(); const W = base.width;
        const at = (k: string) => { const n = el.querySelector(`[data-node="${CSS.escape(k)}"]`) as HTMLElement | null; if (!n) return null; const r = n.getBoundingClientRect(); return { l: r.left - base.left, r: r.right - base.left, y: r.top - base.top + Math.min(r.height / 2, 22) }; };
        rel.edges.forEach(([f, t]) => {
          const a = at(f), b = at(t); if (!a || !b) return;
          if (b.l >= a.r + 8) { const mx = (a.r + b.l) / 2; out.push(`M${a.r},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.l},${b.y}`); }
          else if (a.l >= b.r + 8) { const mx = (b.r + a.l) / 2; out.push(`M${a.l},${a.y} C${mx},${a.y} ${mx},${b.y} ${b.r},${b.y}`); }
          else { const x = Math.min(Math.max(a.r, b.r) + 12, W - 2); out.push(`M${a.r},${a.y} L${x},${a.y} L${x},${b.y} L${b.r},${b.y}`); }
        });
      }
      const sig = JSON.stringify(out); if (sig !== last.current) { last.current = sig; setPaths(out); }
    };
    draw(); const ro = new ResizeObserver(draw); ro.observe(el); return () => ro.disconnect();
  }, [rel, open, openStage, allWords, list]);

  // how a node reads when something is picked: picked = thick solid, uses/used = thick dashed, the rest faded
  const look = (k: string) => !rel ? '' : focus === k ? 'border-2 !border-[#0f62fe]' : rel.nodes.has(k) ? 'border-2 border-dashed !border-[#0f62fe]' : 'opacity-40';
  const role = (id: string) => !rel ? '' : focus === `b:${id}` ? 'selected' : rel.up.has(id) ? (focus?.startsWith('o:') ? 'gives this answer' : 'used by the selected rule') : rel.down.has(id) ? (focus?.startsWith('w:') ? 'reads this data' : 'uses the selected rule') : '';

  const sel = boxes.find(b => b.d.id === open);

  // products by question: the question says the kind
  const add = (stageId?: string, q?: string) => setAdding({ stageId, kind: q === 'amount' ? 'FORMULA' : q === 'choose' ? 'STRATEGY' : undefined });
  const adder = adding && <AddRule projectId={projectId} topic={topic} start={adding} onClose={() => setAdding(null)} />;
  const groupTitle = (g: Group, cls: string) => g.stageId ? <button type="button" className={`${cls} text-left hover:text-[#0f62fe] hover:underline`} onClick={() => pickStage(g.stageId!)}>{g.title}</button> : <div className={cls}>{g.title}</div>;

  if (sel || openStage) return (
    <div className="grid gap-6 lg:grid-cols-[280px_minmax(0,1fr)]">
      <nav aria-label="Rules" className="bg-white border border-[#e0e0e0] text-[14px] self-start">
        <button className="w-full text-left px-4 py-3 border-b border-[#e0e0e0] text-[#525252] hover:bg-[#f4f4f4]" onClick={() => setOpen(null)}>Data in{words.length ? ` (${words.length})` : ''}</button>
        {groups.map(g => (
          <div key={g.title} className="border-b border-[#e0e0e0]">
            {g.stageId ? <button className={`w-full text-left px-4 pt-3 pb-1 text-[12px] border-l-2 ${openStage === g.stageId ? 'border-[#0f62fe] text-[#161616]' : 'border-transparent text-[#6f6f6f] hover:text-[#0f62fe]'}`} onClick={() => pickStage(g.stageId!)}>{g.title}</button> : <div className="px-4 pt-3 pb-1 text-[12px] text-[#6f6f6f]">{g.title}</div>}
            {g.boxes.map(b => <button key={b.d.id} onClick={() => setOpen(b.d.id)} className={`w-full text-left px-4 py-2 border-l-2 ${b.d.id === open ? 'border-[#0f62fe] bg-[#edf5ff]' : 'border-transparent hover:bg-[#f4f4f4]'}`}>{b.n} · {b.d.name}</button>)}
            {!g.boxes.length && <div className="px-4 pb-2 text-[#6f6f6f]">Nothing yet</div>}
          </div>
        ))}
        <button className="w-full text-left px-4 py-3 text-[#525252] hover:bg-[#f4f4f4]" onClick={() => setOpen(null)}>Answer · {outs.length}</button>
      </nav>
      {sel ? <BoxPanel now={now} usedHere={inner.filter(([a]) => a === sel.d.id).map(([, b]) => ds.find(x => x.id === b)).filter(Boolean)} topicId={topic.id} canWriteBox={canWrite} canTest={canTest} projectId={projectId} box={sel} links={links?.[sel.d.id]} label={label} numOf={numOf} onPick={setOpen} onClose={() => setOpen(null)} onSimulate={onSimulate} ds={ds}
          stage={topic.shape === 'steps' ? { canWrite, stages: st.stages, place: st.place, takeOut: st.takeOut, open: pickStage } : undefined} />
        : <StagePanel projectId={projectId} topic={topic} stageId={openStage!} canWrite={canWrite} onPick={setOpen} onClose={() => setOpen(null)} onAdd={(type, stageId) => setAdding({ kind: type, stageId })} />}
      {adder}
    </div>
  );

  // what the rule in focus reads (data, or a value another rule here works out) and who reads it
  const inFocus = ds.find(d => d.id === at.get('rule')); const l = inFocus && links?.[inFocus.id];
  const reads: ReadsLinks = { loaded: !!l, reads: ((l?.uses || []) as LinkItem[]).map(u => {
      const maker = u.kind === 'word' ? made.get(u.id) : undefined; const from = maker && maker !== inFocus?.id ? ds.find(d => d.id === maker) : undefined;
      return { key: `${u.kind}${u.id}`, name: u.name, from, href: u.href, note: u.kind === 'word' ? (u.note === 'requested' ? 'asked from IT' : undefined) : u.kind === 'data' ? 'data set' : 'rule' }; }),
    readBy: !inFocus ? [] : [...inner.filter(([a]) => a === inFocus.id).map(([, b]) => ds.find(d => d.id === b)).filter(Boolean).map((d: any) => ({ key: d.id, name: d.name, note: 'rule in this product', href: href(projectId, d) })),
      ...((l?.usedBy || []) as LinkItem[]).filter(u => !ds.some(d => d.id === u.id)).map(u => ({ key: `${u.kind}${u.id}`, name: u.name, href: u.href, note: u.kind === 'api' ? `API${u.note ? ` · ${u.note}` : ''}` : u.kind === 'decision' ? 'rule' : 'flow' }))] };
  const reset = () => { setFind(''); at.set({ find: null, failing: null }); };
  const bar = (
    <div className="sticky top-[var(--head-h,0px)] z-10 h-12 bg-white border-b border-[#e0e0e0] flex items-center gap-2 pr-1" role="toolbar" aria-label="Rules">
      <input type="search" aria-label="Find a rule, field or number" placeholder="Find a rule, field or number" value={find} onChange={e => setFind(e.target.value)} className="flex-1 min-w-0 h-12 px-4 text-[14px] bg-white outline-none focus:outline focus:outline-2 focus:outline-[#0f62fe] focus:-outline-offset-2" />
      <button type="button" role="switch" aria-checked={failing} onClick={() => at.set({ failing: failing ? null : '1' })} className="h-10 px-2 shrink-0 flex items-center gap-2 text-[14px] whitespace-nowrap hover:bg-[#e8e8e8]">
        <span aria-hidden className={`w-8 h-4 rounded-full relative ${failing ? 'bg-[#0f62fe]' : 'bg-[#8d8d8d]'}`}><span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white ${failing ? 'left-[18px]' : 'left-0.5'}`} /></span>Failing only</button>
      <Segments label="Rules as" value={list ? 'list' : 'map'} options={[{ value: 'list', label: 'List' }, { value: 'map', label: 'Map' }]} onChange={v => { if (v === 'map') { setFind(''); at.set({ map: '1', find: null, failing: null }); } else at.set({ map: null }); }} />
      {canWrite && <Btn type="button" className="!pr-4 shrink-0 whitespace-nowrap" onClick={() => add()}>Add rule</Btn>}
    </div>);

  const map = (
    <div ref={wrap} className="relative mt-4 grid gap-x-10 gap-y-4 lg:grid-cols-[180px_minmax(0,1fr)_200px] overflow-hidden" onClick={e => { if (!(e.target as HTMLElement).closest('[data-node],button,a')) setFocus(null); }}>
      <svg className="absolute inset-0 w-full h-full pointer-events-none hidden lg:block" aria-hidden>
        {paths.map((p, i) => <path key={i} d={p} fill="none" stroke="#0f62fe" strokeWidth={1.5} />)}
      </svg>
      <section className="min-w-0">
        <h2 className="m-0 mb-2 text-[14px] font-semibold text-[#161616]">Data in{words.length ? <span className="ml-2 font-normal text-[#525252] tabular-nums">{words.length}</span> : null}</h2>
        {words.length > 0 && <button type="button" aria-expanded={allWords} className="h-8 mb-1 text-[14px] text-[#0f62fe] hover:underline" onClick={() => setAllWords(x => !x)}>{allWords ? 'Hide data' : 'Show all'}</button>}
        <div className="space-y-1">
          {allWords && words.map(w => (
            <div key={w.id} data-node={`w:${w.id}`} onClick={e => { if (!(e.target as HTMLElement).closest('a')) pick(`w:${w.id}`); }} onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) pick(`w:${w.id}`); }} tabIndex={0} aria-pressed={focus === `w:${w.id}`} aria-label={`Show rules that read ${w.name}`}
              className={`relative min-w-0 overflow-hidden break-words text-left text-[13px] cursor-pointer [&_button]:!whitespace-normal [&_button]:text-left bg-white px-2 py-1 border ${w.requested ? 'border-dashed border-[#8d8d8d]' : 'border-[#e0e0e0]'} ${look(`w:${w.id}`)}`}>
              <Chip item={{ kind: w.note === 'data set' ? 'data' : 'word', id: w.id, name: w.name, note: w.requested ? 'requested' : undefined, href: w.href }} />
              {(w.requested || w.note) && <div className="text-[12px] text-[#6f6f6f]">{w.requested ? 'asked from IT' : w.note}</div>}
            </div>
          ))}
          {links && !words.length && <div className="text-[14px] text-[#6f6f6f]">No data read yet</div>}
        </div>
      </section>
      <section className="relative min-w-0">
        <h2 className="m-0 mb-2 text-[14px] font-semibold text-[#161616]">Rules</h2>
        <div className="grid gap-3 [grid-template-columns:repeat(auto-fill,minmax(210px,1fr))]">
          {groups.map(g => (
            <div key={g.title} className="min-w-0">
              {groupTitle(g, 'block w-full truncate text-[13px] text-[#525252] mb-1')}
              <div className="space-y-1">
                {g.boxes.map(b => {
                  const n = lineCount(b.d); const uses = inner.filter(([, to]) => to === b.d.id).map(([f]) => ({ id: f, n: numOf(f) })).filter(u => u.n);
                  const meta = [originOf(b.d), n != null ? `${n.toLocaleString()} line${n === 1 ? '' : 's'}` : kindName(b.d.type), uses.length ? `uses ${uses.map(u => u.n).join(' and ')}` : '', tests(b.d), state(b.d)].filter(Boolean).join(' · ');
                  const bad = (b.d.tests?.fail || 0) > 0; const k = `b:${b.d.id}`; const on = focus === k; const r = role(b.d.id);
                  const rest = [tests(b.d), state(b.d)].filter(Boolean).join(' · ');
                  return (
                    <div key={b.d.id} data-node={k} onClick={e => { if (!(e.target as HTMLElement).closest('button,a')) pick(k); }} onDoubleClick={() => setOpen(b.d.id)}
                      title={meta} className={`relative w-full text-left bg-white border px-2 py-1.5 grid grid-cols-[22px_minmax(0,1fr)] cursor-pointer hover:border-[#0f62fe] border-[#8d8d8d] ${look(k)} ${flash === b.d.id ? 'outline outline-2 outline-offset-2 outline-[#0f62fe]' : ''}`}>
                      <span className="text-[13px] text-[#525252] tabular-nums">{b.n}</span>
                      <span className="min-w-0">
                        <button type="button" data-pick aria-pressed={on} onClick={() => pick(k)} className="block w-full text-left text-[14px] leading-5 text-[#161616] truncate focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0f62fe]">{b.d.name}{r && <span className="sr-only"> ({r})</span>}</button>
                        <span className={`block text-[12px] leading-4 line-clamp-2 ${bad ? 'text-[#da1e28]' : 'text-[#525252]'}`}>
                          {/* one plain status; the details (shared rule, lines, uses) are in the tooltip and the rule itself */}
                          {bad ? tests(b.d) : listState(b.d, now?.find(x => x.id === b.d.id)).words}
                        </span>
                        {on && <span className="mt-1 flex gap-4">{!unseen(b.d) && <Link href={href(projectId, b.d)} className="h-6 text-[13px] text-[#0f62fe] hover:underline">Open</Link>}<button type="button" onClick={() => setOpen(b.d.id)} className="h-6 text-[13px] text-[#0f62fe] hover:underline">Details</button></span>}
                      </span>
                    </div>
                  );
                })}
                {!g.boxes.length && <div className="text-[14px] text-[#6f6f6f]">Nothing yet</div>}
              </div>
            </div>
          ))}
        </div>
      </section>
      <section className="min-w-0">
        <h2 className="m-0 mb-2 text-[14px] font-semibold text-[#161616]">Answer</h2>
        <div className="space-y-1">
          {outs.map(o => (
            <div key={o.id} data-node={`o:${o.id}`} onClick={e => { if (!(e.target as HTMLElement).closest('a,button')) pick(`o:${o.id}`); }} onKeyDown={e => { if (e.key === 'Enter' && e.target === e.currentTarget) pick(`o:${o.id}`); }} tabIndex={0} aria-pressed={focus === `o:${o.id}`} aria-label={`Show rules that give ${o.name}`}
              className={`relative min-w-0 overflow-hidden break-words cursor-pointer [&_button]:!whitespace-normal [&_button]:text-left text-[13px] bg-white border border-[#e0e0e0] px-2 py-1 ${look(`o:${o.id}`)}`}>
              {o.item ? <Chip item={o.item} /> : <span className="text-[14px] text-[#161616]">{o.name}</span>}
              <div className="text-[12px] text-[#6f6f6f]">{o.sub}</div>
            </div>
          ))}
          {links && !outs.length && <div className="text-[14px] text-[#6f6f6f]">No answer yet</div>}
        </div>
      </section>
    </div>
  );
  // one frame for both, so the Find box keeps the focus when typing in it turns the map into the list
  return (<>
    <WorkArea width={320} asideTitle={list ? inFocus?.name : undefined} asideKey={list ? inFocus?.id : undefined} onClose={() => at.set({ rule: null })}
      aside={list && inFocus && <RuleReads key={inFocus.id} projectId={projectId} d={inFocus} links={reads} label={label} onShow={() => setOpen(inFocus.id)} />}>
      <div style={{ ['--bar-h' as any]: '48px' }}>{bar}
        {list ? <RuleList projectId={projectId} topic={topic} now={now} groups={groups} cases={cases as any[]} label={label} q={q} failing={failing} focus={inFocus?.id} canWrite={canWrite} st={st}
          onFocus={id => at.set({ rule: id })} onShow={setOpen} onAdd={add} onAll={reset} onFailingCases={() => at.set({ step: 'cases', failing: '1', find: null, rule: null, map: null })} /> : map}
      </div>
    </WorkArea>
    {adder}
  </>);
}

type StageOps = { canWrite: boolean; stages: { id: string; name: string; items: string[] }[]; place: (stageId: string, id: string) => void; takeOut: (id: string) => void; open: (id: string) => void };
function BoxPanel({ usedHere = [], topicId, projectId, box, links, label, numOf, onPick, onClose, onSimulate, ds, stage, canWriteBox, canTest, now }: { canTest?: boolean; now?: Journey['items']; topicId?: string; canWriteBox?: boolean; projectId: string; box: Box; links: any; label: (p: string) => string; numOf: (id: string) => number | undefined; onPick: (id: string) => void; onClose: () => void; onSimulate: () => void; ds: any[]; stage?: StageOps; usedHere?: any[] }) {
  const d = box.d; const [dev] = useDevMode(); const qc = useQueryClient(); const [allUses, setAllUses] = useState(false);
  const lines = d.type === 'DECISION_TABLE' ? tableSentences(d.definition, label) : [];
  const own = originListsLines(d, !!stage?.canWrite || !!canWriteBox);
  const ruleChip = (slug: string) => { const r = ds.find(x => x.kind === 'rule' && (x.slug === slug || x.id === slug)); return r ? { kind: r.question === 'amount' ? 'amount' : 'qualify', id: r.id, name: r.name, href: unseen(r) ? undefined : href(projectId, r) } as LinkItem : null; };
  const item = (it: LinkItem) => numOf(it.id) ? <button className="text-[#0f62fe] underline underline-offset-[3px]" onClick={() => onPick(it.id)}>{it.name}</button> : <Chip item={it} />;
  const H = ({ children }: { children: React.ReactNode }) => <h3 className="m-0 mb-2 text-[12px] font-semibold tracking-[.4px] text-[#525252]">{children}</h3>;
  const act = 'h-10 px-4 inline-flex items-center text-[14px] border border-[#8d8d8d] text-[#161616] hover:bg-[#e8e8e8] hover:no-underline';
  return (
    <section className="bg-white border border-[#e0e0e0] min-w-0">
      <div className="px-6 pt-5 pb-4 flex items-start gap-3 border-b border-[#e0e0e0]">
        <div className="flex-1 min-w-0">
          <div className="text-[13px] text-[#525252]">{box.n} · {box.group || kindName(d.type)}</div>
          <h2 className="m-0 text-[22px] leading-8 text-[#161616]">{d.kind === 'rule'
            ? <EditableName name={d.name} canEdit={!!canWriteBox && !unseen(d)} label="Rule name" className="text-[22px] leading-8" onSave={async n => { await api.put(`/rules/${d.id}`, { name: n }); qc.invalidateQueries({ queryKey: ['topic', topicId] }); }} />
            : d.name}</h2>
          <div className="text-[13px] text-[#525252] mt-1">{[kindName(d.type), originOf(d), stateText(d, now)].filter(Boolean).join(' · ')}</div>
        </div>
        <button type="button" onClick={onClose} className="h-8 px-2 flex items-center gap-1 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] whitespace-nowrap"><X aria-hidden className="h-4 w-4" />All rules</button>
      </div>
      <div className="grid gap-8 px-6 py-5 xl:grid-cols-[minmax(0,1fr)_280px]">
        <div className="min-w-0">
          <div className="flex items-baseline gap-4"><H>WHAT IT DOES</H><span className="flex-1" />{!unseen(d) && <Link href={href(projectId, d)} className="text-[13px]">Edit</Link>}</div>
          {unseen(d) ? <div className="text-[14px] text-[#525252]">{cannotView(d)}</div> : <>
          {d.libraryRef?.itemId || own ? null : d.type === 'DECISION_TABLE' && (<>
            <ol className="m-0 pl-0 list-none space-y-1.5 text-[15px] leading-[24px]">{lines.slice(0, 8).map((s, i) => <li key={i} className="flex gap-3"><span className="text-[#6f6f6f] tabular-nums w-6 shrink-0">{i + 1}</span><span>{s}</span></li>)}</ol>
            {lines.length > 8 && <Link href={href(projectId, d)} className="inline-block mt-2 text-[14px]">and {(lines.length - 8).toLocaleString()} more lines</Link>}
            {!lines.length && <div className="text-[14px] text-[#6f6f6f]">No lines yet</div>}
          </>)}
          {!d.libraryRef?.itemId && !own && d.type === 'FORMULA' && <div className="space-y-1 text-[15px] leading-[26px]">{(d.definition?.lines || []).map((l: any, i: number) => l.table ? <div key={i}><b className="font-semibold">{label(l.name)}</b><TableLine readOnly table={l.table} name={l.name} label={label} /></div> : !dev && asLookup(String(l.expr || '')) ? <div key={i}><b className="font-semibold">{label(l.name)}</b><LookupTable expr={String(l.expr)} label={label} result={l.name} /></div> : <div key={i}><b className="font-semibold">{label(l.name)}</b> =<FormulaWords className="block pl-4" expr={String(l.expr || '')} label={label} /></div>)}</div>}
          {d.kind === 'flow' && <StrategySteps graph={d.graph} label={label} ruleChip={ruleChip} />}
          {d.type !== 'DECISION_TABLE' && d.type !== 'FORMULA' && d.kind !== 'flow' && <div className="text-[14px] text-[#6f6f6f]">{kindName(d.type)}; open it to read</div>}
          <LibrarySection projectId={projectId} d={d} label={label} canWrite={!!stage?.canWrite || !!canWriteBox} /></>}
        </div>
        <aside className="space-y-5 text-[14px] xl:border-l xl:border-[#e0e0e0] xl:pl-6">
          <div><H>USES{links?.uses?.length ? ` · ${links.uses.length}` : ''}</H>{links?.uses?.length ? <ul className="m-0 p-0 list-none space-y-1.5">{(allUses ? links.uses : links.uses.slice(0, 6)).map((u: LinkItem) => <li key={u.kind + u.id}>{item(u)} {u.kind !== 'word' && <span className="text-[#6f6f6f]">{u.kind === 'data' ? 'data set' : 'rule'}</span>}</li>)}{links.uses.length > 6 && <li><button type="button" className="text-[13px] text-[#0f62fe] hover:underline" onClick={() => setAllUses(x => !x)}>{allUses ? 'Show fewer' : `Show all ${links.uses.length}`}</button></li>}</ul> : <div className="text-[#6f6f6f]">{unseen(d) ? 'You cannot view it' : 'Nothing'}</div>}</div>
          <div><H>USED BY</H>{(links?.usedBy?.length || usedHere.length || links?.usedByHidden) ? <ul className="m-0 p-0 list-none space-y-1.5">{usedHere.map((u: any) => <li key={u.id}><button className="text-[#0f62fe] underline underline-offset-[3px]" onClick={() => onPick(u.id)}>{u.name}</button> <span className="text-[#6f6f6f]">rule in this product</span></li>)}{(links?.usedBy || []).filter((u: LinkItem) => !usedHere.some((h: any) => h.id === u.id)).map((u: LinkItem) => <li key={u.kind + u.id}>{item(u)} <span className="text-[#6f6f6f]">{u.kind === 'api' ? `API${u.note ? ` · ${u.note}` : ''}` : u.kind === 'decision' ? 'rule in this product' : 'flow'}</span></li>)}{links?.usedByHidden > 0 && <li className="text-[#525252]">{moreHidden(links.usedByHidden, (links.usedBy || []).length + usedHere.length)}</li>}</ul> : <div className="text-[#6f6f6f]">{unseen(d) ? 'You cannot view it' : "Gives the product's result"}</div>}</div>
          <div><H>CHECKED BY</H>{links?.checks?.total ? <div className={links.checks.fail ? 'text-[#da1e28]' : 'text-[#198038]'}>{links.checks.total} case{links.checks.total === 1 ? '' : 's'} of its own · {links.checks.fail ? `${links.checks.fail} fail` : links.checks.pass === links.checks.total ? 'all pass' : `${links.checks.pass} pass`}</div> : !topicId ? <div className="text-[#6f6f6f]">No cases yet</div> : null}
            {topicId && d.kind === 'rule' && <div className="-ml-2 mt-1"><TopicTestsLine projectId={projectId} topicId={topicId} canWrite={!!canTest}
              focus={{ id: d.id, name: d.name, fields: [...(d.definition?.outputs || []), ...(d.definition?.lines || [])].map((o: any) => String(o?.name || '')).filter(Boolean) }} /></div>}</div>
        </aside>
      </div>
      <div className="px-6 py-4 border-t border-[#e0e0e0] flex flex-wrap gap-2">
        <button className="h-8 px-4 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9]" onClick={onSimulate}>Test</button>
        {!unseen(d) && <OverflowMenu items={[
          { label: 'Test cases', href: d.kind === 'flow' ? href(projectId, d) : `/p/${projectId}/rules/${d.id}/tests` },
          { label: 'History', href: `/p/${projectId}/rules/${d.id}/versions`, hidden: d.kind !== 'rule' },
          { label: d.kind === 'flow' ? 'Open as flow' : 'Open full editor', href: href(projectId, d) },
        ]} />}
        {stage && (() => { const cur = stage.stages.find(s => s.items.includes(d.id)); return (<>
          <span className="flex-1" />
          {cur && <button className={act} onClick={() => stage.open(cur.id)}>Step: {cur.name}</button>}
          {stage.canWrite && <span className="w-[240px]"><Dropdown value="" placeholder={cur ? 'Move to step' : 'Put in a step'} options={stage.stages.filter(s => s.id !== cur?.id).map(s => ({ value: s.id, label: s.name }))} onChange={v => v && stage.place(v, d.id)} /></span>}
          {stage.canWrite && cur && <button className={act} onClick={() => stage.takeOut(d.id)}>Take out of step</button>}
        </>); })()}
      </div>
    </section>
  );
}
