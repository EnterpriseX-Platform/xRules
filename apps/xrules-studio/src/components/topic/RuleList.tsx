'use client';
// A product's rules as one table, by step: what each gives, its size, its failing cases and its state. A name opens the
// editor; pressing elsewhere on the row shows what the rule reads. Find lists the lines that match under each rule.
import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { kindName } from '@/lib/kinds';
import { cannotView, findInRule, givesText, lineCount, marked, unseen, type Found, type Group } from '@/lib/rule-lines';
import { casesByRule, failingNowhere, fails, listState, stepOver, type RuleCases } from '@/lib/rule-status';
import { Btn, Input, Modal, TableBox } from '@/components/pipeline/ui';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { OverflowMenu, Status, type MenuItem } from '@/components/ui/frame';
import { AddStep, type useStages } from './TopicStages';
import type { Journey } from './TopicJourney';

export const ruleHrefOf = (projectId: string, d: any, line?: number) => d.kind === 'flow' ? `/p/${projectId}/flows/${d.id}` : `/p/${projectId}/rules/${d.id}${line ? `?line=${line}` : ''}`;
const lastKey = (topicId: string) => `xr-rule-opened:${topicId}`;
const A = 'text-[#0f62fe] hover:underline';
const FEW = 5;

export function RuleList({ projectId, topic, groups, cases, now, label, q, failing, focus, canWrite, st, onFocus, onShow, onAdd, onAll, onFailingCases }: {
  projectId: string; topic: any; groups: Group[]; cases: any[]; /** what is approved and what callers get, per rule */ now?: Journey['items']; label: (p: string) => string; /** what is typed in Find */ q: string; failing: boolean;
  focus?: string; canWrite: boolean; st: ReturnType<typeof useStages>; onFocus: (id: string) => void; /** opens the full view of a rule or a step */ onShow: (id: string) => void;
  onAdd: (stageId?: string, q?: string) => void; /** clears Find and Failing only */ onAll: () => void; onFailingCases: () => void;
}) {
  const steps = topic.shape === 'steps'; const ds = useMemo(() => groups.flatMap(g => g.boxes.map(b => b.d)), [groups]);
  const counts = useMemo(() => casesByRule(ds, cases), [ds, cases]);
  const found = useMemo(() => new Map<string, Found | null>(q.trim() ? ds.map((d): [string, Found | null] => [d.id, findInRule(d, q, label)]) : []), [ds, q, label]);
  const [more, setMore] = useState<Set<string>>(new Set()); useEffect(() => setMore(new Set()), [q]);
  const [ask, setAsk] = useState<{ what: 'rename' | 'put'; stageId: string } | { what: 'move'; id: string; name: string } | null>(null);
  const narrowed = !!q.trim() || failing;
  const shown = groups.map(g => ({ g, boxes: g.boxes.filter(b => (!q.trim() || found.get(b.d.id)) && (!failing || fails(counts.get(b.d.id)))) })).filter(x => !narrowed || x.boxes.length);
  const rules = shown.reduce((n, x) => n + x.boxes.length, 0); const lines = shown.reduce((n, x) => n + x.boxes.reduce((m, b) => m + (found.get(b.d.id)?.lines.length || 0), 0), 0);
  const nowhere = useMemo(() => (failing ? failingNowhere(ds, cases) : 0), [failing, ds, cases]);

  // back from an editor: the rule that was open is in view again, and the keyboard goes on from it
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let id: string | null = null; try { id = sessionStorage.getItem(lastKey(topic.id)); sessionStorage.removeItem(lastKey(topic.id)); } catch {}
    const el = id ? box.current?.querySelector<HTMLElement>(`[data-rule="${CSS.escape(id)}"] a`) : null; if (!el) return;
    el.scrollIntoView({ block: 'nearest' }); if (!document.activeElement || document.activeElement === document.body) el.focus({ preventScroll: true });
  }, [topic.id]);
  const opened = (id: string) => { try { sessionStorage.setItem(lastKey(topic.id), id); } catch {} };

  const visible = (id: string) => ds.some(d => d.id === id);
  const stepMenu = (g: Group): MenuItem[] => { const i = st.stages.findIndex(s => s.id === g.stageId); return [
    { label: 'Add a rule here', onClick: () => onAdd(g.stageId, g.q), hidden: !canWrite },
    ...(!g.stageId ? [] : [
      { label: 'Put an existing rule here', hidden: !canWrite || !(topic.decisions || []).some((d: any) => !st.stages[i]?.items.includes(d.id)), onClick: () => setAsk({ what: 'put', stageId: g.stageId! }) },
      { label: 'Open step', onClick: () => onShow(g.stageId!) },
      { label: 'Rename step', hidden: !canWrite, onClick: () => setAsk({ what: 'rename', stageId: g.stageId! }) },
      { label: 'Move step up', hidden: !canWrite, disabled: i <= 0 || st.save.isPending, onClick: () => st.move(i, -1) },
      { label: 'Move step down', hidden: !canWrite, disabled: i === st.stages.length - 1 || st.save.isPending, onClick: () => st.move(i, 1) },
      { label: 'Remove step', danger: true, hidden: !canWrite, disabled: st.save.isPending, onClick: () => { st.remove(g.stageId!).catch(() => {}); } }] as MenuItem[])]; };
  const ruleMenu = (d: any): MenuItem[] => { const cur = st.stages.find(s => s.items.includes(d.id)); const by = (x: -1 | 1) => (cur ? stepOver(cur.items, visible, d.id, x) : 0); return [
    { label: 'What it reads and who reads it', onClick: () => onFocus(d.id) },
    { label: 'What it does, sharing and settings', onClick: () => onShow(d.id) },
    { label: 'Test cases', href: d.kind === 'flow' ? ruleHrefOf(projectId, d) : `/p/${projectId}/rules/${d.id}/tests`, hidden: unseen(d) },
    { label: 'History', href: `/p/${projectId}/rules/${d.id}/versions`, hidden: d.kind === 'flow' || unseen(d) },
    ...(!steps || !canWrite ? [] : [
      { label: 'Move up in the step', hidden: !cur, disabled: !by(-1) || st.save.isPending, onClick: () => st.moveItem(cur!.id, d.id, by(-1)) },
      { label: 'Move down in the step', hidden: !cur, disabled: !by(1) || st.save.isPending, onClick: () => st.moveItem(cur!.id, d.id, by(1)) },
      { label: cur ? 'Move to another step' : 'Put in a step', hidden: !st.stages.some(s => s.id !== cur?.id), onClick: () => setAsk({ what: 'move', id: d.id, name: d.name }) },
      { label: 'Take out of the step', hidden: !cur, disabled: st.save.isPending, onClick: () => st.takeOut(d.id) }] as MenuItem[])]; };

  const cell = 'px-4 h-10 border-b border-[#e0e0e0] truncate'; const th = 'h-10 px-4 text-left font-semibold bg-[#e0e0e0] truncate';
  const casesText = (c?: RuleCases) => !c ? '' : c.broken !== undefined ? <span className="text-[#da1e28]">{c.broken ? `Error in line ${c.broken}` : 'Cannot run'}</span> : !c.total ? '—' : c.fail ? <span className="text-[#da1e28]">{c.fail} of {c.total} fail</span> : `${c.total} pass`;
  return (
    <div ref={box}>
      <div role="status" className="sr-only">{q.trim() ? `${lines} line${lines === 1 ? '' : 's'} in ${rules} rule${rules === 1 ? '' : 's'}` : failing ? `${rules} rule${rules === 1 ? '' : 's'} with failing cases` : ''}</div>
      <div className="bg-white"><TableBox label="Rules">
        <table className="w-full min-w-[640px] table-fixed text-[14px] tabular-nums">
          <thead><tr><th scope="col" className={th}>Name</th><th scope="col" className={`${th} w-[20%]`}>Gives</th><th scope="col" className={`${th} w-[72px] !text-right !pl-0`}>Lines</th><th scope="col" className={`${th} w-[108px]`}>Cases</th><th scope="col" className={`${th} w-[200px]`}>State</th><th scope="col" className="w-12 h-10 bg-[#e0e0e0]"><span className="sr-only">Actions</span></th></tr></thead>
          {shown.map(({ g, boxes }) => { const menu = stepMenu(g); return (
            <tbody key={g.stageId || g.title}>
              <tr className="bg-[#f4f4f4]">
                <th scope="rowgroup" colSpan={5} className="h-8 px-4 text-left text-[13px] font-semibold text-[#161616] border-b border-[#e0e0e0]"><span className="flex items-center gap-3 min-w-0">
                  <span className="truncate" title={g.title}>{g.title}</span>
                  {!g.boxes.length && (canWrite ? <button type="button" className={`${A} h-7 font-normal`} onClick={() => onAdd(g.stageId, g.q)}>Add a rule<span className="sr-only"> to {g.title}</span></button> : <span className="font-normal text-[#525252]">No rules yet</span>)}</span></th>
                <td className="h-8 px-2 border-b border-[#e0e0e0]">{(g.stageId || g.q) && <OverflowMenu small label={`Actions for ${g.title}`} items={menu} />}</td>
              </tr>
              {boxes.map(({ n, d }) => { const f = found.get(d.id); const s = listState(d, now?.find(x => x.id === d.id)); const size = lineCount(d); const all = more.has(d.id); const gives = givesText(d, label); const on = focus === d.id;
                return [
                  <tr key={d.id} data-rule={d.id} aria-current={on ? 'true' : undefined} onClick={e => { if (!(e.target as HTMLElement).closest('a,button,[role="menu"]')) onFocus(d.id); }} className={`cursor-pointer ${on ? 'bg-[#edf5ff]' : 'hover:bg-[#f4f4f4]'}`}>
                    <td className={cell} title={d.name}><span className="inline-block w-7 text-[13px] text-[#525252]">{n}</span>{unseen(d) ? <Marked text={d.name} q={q} /> : <Link className={A} href={ruleHrefOf(projectId, d)} onClick={() => opened(d.id)}><Marked text={d.name} q={q} /></Link>}</td>
                    <td className={`${cell} text-[#525252]`} title={gives || undefined}>{gives || (unseen(d) ? 'You cannot view it' : kindName(d.type))}</td>
                    <td className={`${cell} text-right !pl-0`}>{size === null ? '—' : size.toLocaleString('en-US')}</td>
                    <td className={cell}>{casesText(counts.get(d.id))}</td>
                    <td className={cell} title={s.words}><Status tone={s.tone}>{s.words}</Status></td>
                    <td className="px-2 h-10 border-b border-[#e0e0e0]"><OverflowMenu small label={`Actions for ${d.name}`} items={ruleMenu(d)} /></td>
                  </tr>,
                  ...(!f ? [] : [...(all ? f.lines : f.lines.slice(0, FEW)).map((l, i) => (
                    <tr key={`${d.id}:${i}`}><td colSpan={6} className="pl-[44px] pr-4 py-1.5 border-b border-[#e0e0e0] text-[13px] leading-5 break-words">
                      {l.n ? <Link className={`${A} mr-3`} href={ruleHrefOf(projectId, d, l.n)} onClick={() => opened(d.id)}>Line {l.n}<span className="sr-only"> of {d.name}</span></Link> : null}<Marked text={l.text} q={q} /></td></tr>)),
                    ...(f.lines.length > FEW && !all ? [<tr key={`${d.id}:more`}><td colSpan={6} className="pl-[44px] pr-4 h-8 border-b border-[#e0e0e0]"><button type="button" className={`${A} text-[13px]`} onClick={() => setMore(x => new Set(x).add(d.id))}>Show {(f.lines.length - FEW).toLocaleString('en-US')} more lines</button></td></tr>] : []),
                    ...(f.inside ? [<tr key={`${d.id}:in`}><td colSpan={6} className="pl-[44px] pr-4 h-8 border-b border-[#e0e0e0] text-[13px] text-[#525252]">Found inside this {kindName(d.type).toLowerCase()}</td></tr>] : [])]),
                ]; })}
            </tbody>); })}
        </table>
      </TableBox>
        {narrowed && !rules && <div className="px-4 py-6 flex flex-wrap items-center gap-x-4 gap-y-2 text-[14px] text-[#161616]"><span>{q.trim() ? `No ${failing ? 'failing ' : ''}rule or line has "${q.trim()}"` : 'No rule has a failing case'}</span><button type="button" className={A} onClick={onAll}>Show all rules</button></div>}
        {!narrowed && !groups.length && !canWrite && <div className="px-4 py-6 text-[14px] text-[#525252]">No steps yet</div>}
        {nowhere > 0 && <div className="px-4 py-3 text-[14px]"><button type="button" className={A} onClick={onFailingCases}>{nowhere} failing case{nowhere === 1 ? '' : 's'} where no rule applied</button></div>}
      </div>
      {steps && canWrite && !narrowed && <div className="mt-4 max-w-[420px]"><AddStep topic={topic} /></div>}
      {ask?.what === 'rename' && <RenameStep name={st.stages.find(s => s.id === ask.stageId)?.name || ''} onClose={() => setAsk(null)} onSave={v => { st.rename(ask.stageId, v); setAsk(null); }} />}
      {ask?.what === 'put' && <Choose title="Put an existing rule here" label="Rule" submit="Put here" onClose={() => setAsk(null)} onSave={v => { st.place(ask.stageId, v); setAsk(null); }}
        options={(topic.decisions || []).filter((d: any) => !st.stages.find(s => s.id === ask.stageId)?.items.includes(d.id)).map((d: any) => ({ value: d.id, label: d.name, hint: st.stages.find(s => s.items.includes(d.id))?.name || kindName(d.type) }))} />}
      {ask?.what === 'move' && <Choose title={`Move ${ask.name}`} label="Step" submit="Move" onClose={() => setAsk(null)} onSave={v => { st.place(v, ask.id); setAsk(null); }}
        options={st.stages.filter(s => !s.items.includes(ask.id)).map(s => ({ value: s.id, label: s.name }))} />}
    </div>
  );
}

function Marked({ text, q }: { text: string; q: string }) {
  return <>{marked(text, q).map((p, i) => p.hit ? <mark key={i} className="bg-[#fddc69] text-[#161616]">{p.t}</mark> : <span key={i}>{p.t}</span>)}</>;
}
function RenameStep({ name, onClose, onSave }: { name: string; onClose: () => void; onSave: (v: string) => void }) {
  const [v, setV] = useState(name);
  useEffect(() => { const h = setTimeout(() => document.getElementById('rl-step')?.focus(), 60); return () => clearTimeout(h); }, []);
  return <Modal title="Rename step" onClose={onClose} submitLabel="Rename" submitDisabled={!v.trim()} onSubmit={() => onSave(v.trim())}><Input id="rl-step" label="Name" value={v} onChange={setV} /></Modal>;
}
function Choose({ title, label, submit, options, onClose, onSave }: { title: string; label: string; submit: string; options: { value: string; label: string; hint?: string }[]; onClose: () => void; onSave: (v: string) => void }) {
  const [v, setV] = useState('');
  return <Modal title={title} onClose={onClose} submitLabel={submit} submitDisabled={!v} onSubmit={() => onSave(v)}><div><label htmlFor="rl-choose" className="block text-[12px] text-[#525252] mb-1.5">{label}</label><Dropdown id="rl-choose" value={v} placeholder="Choose" options={options} onChange={setV} /></div></Modal>;
}

/** What one rule reads and who reads it, beside the list. */
export type ReadsLinks = { reads: { key: string; name: string; from?: any; note?: string; href?: string }[]; readBy: { key: string; name: string; note: string; href?: string }[]; loaded: boolean };
export function RuleReads({ projectId, d, links, label, onShow }: { projectId: string; d: any; links: ReadsLinks; label: (p: string) => string; onShow: () => void }) {
  const gives = givesText(d, label); const [all, setAll] = useState(false); const reads = all ? links.reads : links.reads.slice(0, 12);
  const H = ({ children }: { children: React.ReactNode }) => <h3 className="m-0 mb-1 text-[13px] font-semibold text-[#525252]">{children}</h3>;
  const row = (key: string, href: string | undefined, name: string, note?: React.ReactNode) => <li key={key} className="py-1 break-words">{href ? <Link className={A} href={href}>{name}</Link> : name}{note && <span className="block text-[13px] text-[#525252]">{note}</span>}</li>;
  return (
    <div className="space-y-5 text-[14px] text-[#161616]">
      {unseen(d) ? <div>{cannotView(d)}</div> : <Link href={ruleHrefOf(projectId, d)} className={A}>Open {kindName(d.type).toLowerCase()}</Link>}
      {gives && <section><H>Gives</H><div className="break-words">{gives}</div></section>}
      <section><H>Reads{links.reads.length ? ` (${links.reads.length})` : ''}</H>
        {links.reads.length ? <ul className="m-0 p-0 list-none">{reads.map(r => row(r.key, r.from ? undefined : r.href, r.name, r.from ? <>from {unseen(r.from) ? r.from.name : <Link className={A} href={ruleHrefOf(projectId, r.from)}>{r.from.name}</Link>}</> : r.note))}</ul> : links.loaded && !unseen(d) && <div className="text-[#525252]">Nothing</div>}
        {links.reads.length > reads.length && <button type="button" className={`${A} h-8`} onClick={() => setAll(true)}>Show all {links.reads.length}</button>}</section>
      <section><H>Read by{links.readBy.length ? ` (${links.readBy.length})` : ''}</H>
        {links.readBy.length ? <ul className="m-0 p-0 list-none">{links.readBy.map(r => row(r.key, r.href, r.name, r.note))}</ul> : links.loaded && !unseen(d) && <div className="text-[#525252]">No other rule, it gives the product&apos;s result</div>}</section>
      <Btn kind="tertiary" type="button" onClick={onShow}>Sharing and settings</Btn>
    </div>
  );
}
