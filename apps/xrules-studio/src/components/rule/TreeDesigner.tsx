'use client';
// Decision tree as an outline: one row per question and per answer, indented under the question it follows from, with
// Yes or No before it. Pressing a row opens it for changes right there. The rows the open case goes through are marked.
//   { root } where a node is { type: 'if', conditions, orGroups, then, else } or an answer { type: 'then', outputs }
import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { Select } from '@/components/ui/Select';
import { toastRemoved } from '@/lib/listRemove';
import { useTerms } from '@/lib/terms';
import { useWorkedOut } from '@/lib/topicMakes';
import { AskIfUnknown } from '@/components/vocab/AskForData';
import { readPath } from './caseValues';
import { BOXED, EditText } from './EditText';
import { MenuButton } from './MenuButton';
import { isNumText, readValue, setAt, valueText, without } from './plainValue';
import { Locked, useReadOnly } from './ReadOnly';
import { answerNames, closedAtFirst, condValue, isQuestion, keyOf, needsNumber, newAnswer, newCond, newQuestion, nodeAt, nodeWords, pathOf, putNode, setNode, TREE_OPS, TREE_ROWS, treeRows, type Cond, type Path, type TreeNode } from './treeDef';
import { useOpenCase, useOpenRule } from './useOpenCase';
import { ValueCombo } from './ValueCombo';
import { ValuesFrom } from './ValuesFrom';

const link = 'h-8 px-2 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]';

export function TreeDesigner({ definition, inputSchema, outputSchema, onChange }: { definition: any; inputSchema?: any; outputSchema?: any; onChange: (next: any) => void }) {
  const readOnly = useReadOnly(); const { projectId, ruleId, topicId } = useOpenRule(); const { label, terms, term } = useTerms(projectId || undefined); const workedOut = useWorkedOut(topicId, ruleId);
  const [def, setDef] = useState<any>(() => ({ ...(definition || {}), root: definition?.root || newQuestion() })); const latest = useRef(def);
  const root: TreeNode = def.root;
  const put = (r: TreeNode) => { const d = { ...latest.current, root: r }; latest.current = d; setDef(d); onChange(d); };
  const [closed, setClosed] = useState<Set<string>>(() => closedAtFirst(definition?.root)); const [open, setOpen] = useState<string | null>(definition?.root ? null : '-');
  const rows = treeRows(root, closed); const all = useMemo(() => treeRows(root), [root]);
  const oc = useOpenCase(topicId, ruleId); const path = useMemo(() => (oc.open ? pathOf(root, p => readPath(oc.values, p)) : new Set<string>()), [root, oc.open, oc.values]);
  // the way the open case goes is never behind a closed question
  useEffect(() => { if (path.size) setClosed(c => (Array.from(path).some(k => c.has(k)) ? new Set(Array.from(c).filter(k => !path.has(k))) : c)); }, [oc.open?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (at: Path, node: TreeNode) => put(setNode(latest.current.root, at, node));
  // what is added is seen, also at a place that was closed
  const add = (at: Path, node: TreeNode) => { set(at, node); setClosed(c => { if (!c.has(keyOf(at))) return c; const n = new Set(c); n.delete(keyOf(at)); return n; }); setOpen(keyOf(at)); setTimeout(() => document.querySelector<HTMLElement>(`[data-node="${keyOf(at)}"] [data-editor] input`)?.focus(), 60); };
  const remove = (at: Path) => {
    const node = nodeAt(latest.current.root, at); if (!node) return; const under = treeRows(node).filter(r => r.node).length - 1; setOpen(null);
    (globalThis as any).__xrUndoShown = true; setTimeout(() => { (globalThis as any).__xrUndoShown = false; }, 50);
    put(setNode(latest.current.root, at, null));
    toastRemoved(isQuestion(node) ? `Removed a question${under ? ` and the ${under} row${under === 1 ? '' : 's'} under it` : ''}` : 'Removed an answer', async () => { const back = putNode(latest.current.root, at, node); if (!back) throw new Error('the question it was under is gone'); put(back); });
  };
  const fold = (key: string) => setClosed(c => { const n = new Set(c); if (n.has(key)) n.delete(key); else n.add(key); return n; });

  // every answer offers the same values: the output schema plus any name already used in the tree
  const names = Array.from(new Set([...Object.keys(outputSchema?.properties || {}), ...answerNames(root)]));
  const fields = useMemo(() => { const m = new Map<string, string>(); [...Object.keys(inputSchema?.properties || {}), ...terms.filter(t => !t.derived && !t.path.startsWith('@')).map(t => t.path)].forEach(p => { const l = label(p); if (!m.has(l)) m.set(l, p); }); return m; }, [inputSchema, terms, label]);
  const ask: Ask = readOnly ? () => null : (name, onDone) => <AskIfUnknown projectId={projectId} topicId={topicId} ruleId={ruleId} name={name} known={!!term(name) || name in (inputSchema?.properties || {}) || workedOut(name)} onDone={onDone} />;
  const questions = all.filter(r => isQuestion(r.node)).length, answers = all.filter(r => r.node && !isQuestion(r.node)).length, empty = all.filter(r => !r.node).length;
  const foldable = all.filter(r => r.depth > 0 && isQuestion(r.node)).map(r => r.key);
  return (
    <div>
      <div className="edit-bar">
        <span className="flex-1 min-w-0 truncate text-[14px] text-[#525252] tabular-nums">{questions} question{questions === 1 ? '' : 's'}, {answers} answer{answers === 1 ? '' : 's'}{empty ? `, ${empty} without an answer` : ''}</span>
        <ValuesFrom oc={oc} />
        {foldable.length > 0 && !(all.length > TREE_ROWS * 5 && closed.size) && <button type="button" className="h-10 px-3 shrink-0 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" onClick={() => setClosed(closed.size ? new Set() : new Set(foldable))}>{closed.size ? 'Open all' : 'Close all'}</button>}
      </div>
      <ul className="m-0 p-0 list-none rounded-lg bg-white border border-[#e0e0e0] text-[14px] text-[#161616]">
        {rows.map((r, i) => { const { node, key } = r; const q = isQuestion(node); const on = path.has(key); const branch = r.depth ? (r.path[r.depth - 1] === 'then' ? 'Yes' : 'No') : '';
          const words = nodeWords(node, label); const editing = open === key && !!node; const shut = closed.has(key);
          return (
            <li key={key} data-node={key} data-row={i + 1} aria-label={`${branch ? `${branch}: ` : ''}${words || 'no answer yet'}`} className={`border-b border-[#e0e0e0] last:border-b-0`}>
              <div className={`group flex items-start min-h-10 pr-1 ${editing ? 'bg-[#e0e0e0]' : on ? 'bg-[#edf5ff]' : 'hover:bg-[#e8e8e8]'}`} style={{ paddingLeft: 8 + r.depth * 24 }}>
                {q ? <button type="button" aria-expanded={!shut} aria-label={`${shut ? 'Open' : 'Close'} what is under ${words}`} className="h-10 w-6 shrink-0 flex items-center justify-center" onClick={() => fold(key)}>{shut ? <ChevronRight aria-hidden className="h-4 w-4" /> : <ChevronDown aria-hidden className="h-4 w-4" />}</button> : <span className="w-6 shrink-0" />}
                {branch && <span className="w-9 shrink-0 leading-10 font-semibold">{branch}</span>}
                {node ? <button type="button" aria-expanded={editing} className="flex-1 min-w-0 min-h-10 py-2 text-left leading-6 break-words" onClick={() => setOpen(editing ? null : key)}>{q ? `${words}?` : words}{on && <span className="sr-only">, on the path of the open case</span>}</button>
                  : <span className="flex-1 min-w-0 flex flex-wrap items-center gap-x-1 min-h-10"><span className="text-[#8e6a00] pr-2">No answer yet</span>{!readOnly && <><button type="button" className={link} onClick={() => add(r.path, newAnswer())}>Add answer</button><button type="button" className={link} onClick={() => add(r.path, newQuestion())}>Add question</button></>}</span>}
                {node && !readOnly && <MenuButton label={`Change ${q ? 'question' : 'answer'} ${words}`} className="h-10 w-10 shrink-0 flex items-center justify-center hover:bg-[#d1d1d1] opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 aria-expanded:opacity-100"
                  items={[{ label: 'Change', onClick: () => setOpen(key) }, { label: 'Ask another question first', onClick: () => add(r.path, { ...newQuestion(), then: node }) }, { label: q ? 'Remove question and what is under it' : 'Remove answer', onClick: () => remove(r.path), danger: true }]} />}
              </div>
              {editing && <Locked className="block border-t border-[#c6c6c6]"><div data-editor className="py-3 pr-3 space-y-2" style={{ paddingLeft: 32 + r.depth * 24 }}>
                {q ? <Question node={node!} label={label} fields={fields} ask={ask} onChange={n => set(r.path, n)} /> : <Answer node={node!} label={label} names={names} onChange={n => set(r.path, n)} />}
                <button type="button" className={`${link} -ml-2`} onClick={() => setOpen(null)}>Done</button></div></Locked>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Draws "Ask IT for this data" for a name that is no data yet; `onDone` gets the path to use in its place. */
type Ask = (name: string, onDone: (path: string) => void) => React.ReactNode;
function Question({ node, label, fields, ask, onChange }: { node: TreeNode; label: (p: string) => string; fields: Map<string, string>; ask: Ask; onChange: (n: TreeNode) => void }) {
  const groups = node.orGroups || [];
  const setGroup = (gi: number, cs: Cond[]) => onChange({ ...node, orGroups: groups.map((g, i) => (i === gi ? cs : g)) });
  return (
    <>
      <Conds conds={node.conditions || []} label={label} fields={fields} ask={ask} onChange={cs => onChange({ ...node, conditions: cs })} name="Condition" />
      {groups.map((g, gi) => <div key={gi} className="pl-3 border-l border-[#c6c6c6] space-y-2"><div className="flex items-center gap-2"><span className="font-semibold">or</span><button type="button" aria-label={`Remove "or" group ${gi + 1}`} className={link} onClick={() => onChange({ ...node, orGroups: without(groups, gi) })}>Remove group</button></div>
        <Conds conds={g} label={label} fields={fields} ask={ask} onChange={cs => setGroup(gi, cs)} name={`Group ${gi + 1}, condition`} /></div>)}
      <button type="button" data-edit className={`${link} -ml-2 mr-2`} onClick={() => onChange({ ...node, orGroups: [...groups, [newCond()]] })}>Add &quot;or&quot; group</button>
    </>
  );
}

function Conds({ conds, label, fields, ask, onChange, name }: { conds: Cond[]; label: (p: string) => string; fields: Map<string, string>; ask: Ask; onChange: (c: Cond[]) => void; name: string }) {
  return (
    <>
      {conds.map((c, i) => { const op = TREE_OPS.find(o => o.op === String(c.op || '=').toUpperCase()); const n = `${name} ${i + 1}`; const patch = (p: Partial<Cond>) => onChange(setAt(conds, i, p));
        const val = (k: 'value' | 'value2') => <span className="w-[120px]"><EditText className={BOXED} aria-label={`${n}, ${k === 'value' ? 'value' : 'to'}`} placeholder="value" value={c[k] === undefined || c[k] === null ? '' : String(c[k])} title={needsNumber(c.op) ? 'A number' : undefined} ok={needsNumber(c.op) ? isNumText : undefined} onDone={t => patch({ [k]: condValue(c.op, t) })} /></span>;
        return (
          <div key={i} className="flex flex-wrap items-center gap-1">{i > 0 && <span className="w-8 text-[#525252]">and</span>}
            <span className="w-[180px]"><ValueCombo block className={BOXED} value={c.field ? label(c.field) : ''} placeholder="Choose data" values={Array.from(fields.keys())} ariaLabel={`${n}, data`} onChange={v => patch({ field: fields.get(v) || v.trim() })} /></span>
            <span className="w-[200px]"><Select aria-label={`${n}, comparison`} className="h-8 w-full text-[14px]" value={op?.op ?? c.op} onChange={e => patch({ op: e.target.value })}>{!op && <option value={c.op}>{c.op}</option>}{TREE_OPS.map(o => <option key={o.op} value={o.op}>{o.label}</option>)}</Select></span>
            {(op?.args ?? 1) >= 1 && val('value')}{op?.args === 2 && <><span className="px-1 text-[#525252]">and</span>{val('value2')}</>}
            <button type="button" aria-label={`Remove ${n.toLowerCase()}`} title="Remove" className="h-8 w-8 text-[18px] leading-none text-[#525252] hover:bg-[#e8e8e8]" onClick={() => onChange(without(conds, i))}>×</button>
            {ask(String(c.field || ''), p => patch({ field: p }))}
          </div>); })}
      <button type="button" data-edit className={`${link} -ml-2`} onClick={() => onChange([...conds, newCond()])}>Add condition</button>
    </>
  );
}

function Answer({ node, label, names, onChange }: { node: TreeNode; label: (p: string) => string; names: string[]; onChange: (n: TreeNode) => void }) {
  const outputs = node.outputs || {}; const [fresh, setFresh] = useState<string[]>([]);
  const all = Array.from(new Set([...names, ...Object.keys(outputs), ...fresh]));
  // a value left empty is not set by this answer
  const set = (k: string, t: string) => { if (t.trim() === '') { const { [k]: v, ...rest } = outputs; void v; onChange({ ...node, outputs: rest }); } else onChange({ ...node, outputs: { ...outputs, [k]: readValue(t) } }); };
  return (
    <>
      {all.map(k => <label key={k} className="flex items-center gap-2"><span className="w-[180px] shrink-0 truncate" title={k}>{label(k)}</span><span className="text-[#525252]">=</span>
        <span className="flex-1 max-w-[320px]"><EditText className={BOXED} aria-label={label(k)} value={valueText(outputs[k])} placeholder="not set" onDone={t => set(k, t)} /></span></label>)}
      <EditText data-edit className={`${BOXED} !w-[180px]`} aria-label="Name of another value to set" placeholder="Add a value to set" value="" onDone={t => { const k = t.trim().replace(new RegExp('[^\\p{L}\\p{N}_]+', 'gu'), '_').replace(/^_+|_+$/g, ''); if (k) setFresh(f => [...f, k]); }} />
    </>
  );
}
