'use client';
// Scorecard: one table of attributes and their bands, with the thresholds and the score of the open case beside it.
//   { attributes: [{ name, bands: [{ match: { eq|lt|lte|gt|gte|btw|in }, points }] }], thresholds: [{ score, decision }] }
// Every edit changes one place of the definition it was given and hands all of it back; bands nobody touched are saved
// as they were read. A band is typed as text: "under" is "< 25", a range "25 to 40", several values "A, B".
import { useMemo, useRef, useState } from 'react';
import { TableBox } from '@/components/pipeline/ui';
import { toastRemoved } from '@/lib/listRemove';
import { useTerms } from '@/lib/terms';
import { useWorkedOut } from '@/lib/topicMakes';
import { AskIfUnknown } from '@/components/vocab/AskForData';
import { BOXED, EditText, FIELD } from './EditText';
import { MenuButton } from './MenuButton';
import { isNumText, putBack, readValue, setAt, threeDigits, valueText, without } from './plainValue';
import { Locked, useReadOnly } from './ReadOnly';
import { bandCodes, byScore, matchText, mostPoints, readMatch, scoreOf } from './scorecardDef';
import { useOpenCase, useOpenRule } from './useOpenCase';
import { ValueCombo } from './ValueCombo';
import { ValuesFrom } from './ValuesFrom';

const td = 'h-9 p-0 border-b border-[#e0e0e0]'; const th = '!px-2 text-left bg-[#e0e0e0] whitespace-nowrap';
const hover = 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100 aria-expanded:opacity-100';
const toNumber = (t: string) => Number(t.replace(/,/g, ''));

export function ScorecardDesigner({ definition, onChange }: { definition: any; onChange: (next: any) => void }) {
  const readOnly = useReadOnly(); const { projectId, ruleId, topicId, inputSchema } = useOpenRule(); const { label, terms, term } = useTerms(projectId || undefined); const workedOut = useWorkedOut(topicId, ruleId);
  const [def, setDef] = useState<any>(definition || {}); const latest = useRef(def);
  const change = (d: any) => { latest.current = d; setDef(d); onChange(d); };
  const attrs: any[] = def.attributes || [], thresholds: any[] = def.thresholds || [];
  // each works on the definition as it is when it runs, so Undo keeps what was edited since
  const onAttrs = (f: (xs: any[]) => any[]) => change({ ...latest.current, attributes: f(latest.current.attributes || []) });
  const onBands = (ai: number, f: (xs: any[]) => any[]) => onAttrs(xs => xs.map((a, i) => (i === ai ? { ...a, bands: f(a.bands || []) } : a)));
  const onThresholds = (f: (xs: any[]) => any[]) => change({ ...latest.current, thresholds: f(latest.current.thresholds || []) });
  const gone = (message: string, act: () => void, undo: () => void) => { (globalThis as any).__xrUndoShown = true; setTimeout(() => { (globalThis as any).__xrUndoShown = false; }, 50); act(); toastRemoved(message, async () => undo()); };
  const focusOn = (sel: string) => setTimeout(() => document.querySelector<HTMLElement>(sel)?.focus(), 60);

  const addAttribute = () => { const at = attrs.length; let k = at + 1; while (attrs.some(a => a.name === `attr${k}`)) k++; onAttrs(xs => [...xs, { name: `attr${k}`, bands: [{ match: { eq: '' }, points: 0 }] }]); focusOn(`[data-attr="${at}"] input`); };
  const addBand = (ai: number, at: number) => { onBands(ai, xs => putBack(xs, at, { match: { eq: '' }, points: 0 })); focusOn(`[data-band="${ai}.${at}"] input`); };
  const addThreshold = () => { const at = thresholds.length; onThresholds(xs => [...xs, { score: 0, decision: '' }]); focusOn(`[data-threshold="${at}"] input`); };
  const removeAttr = (ai: number) => gone(`Removed attribute ${label(attrs[ai].name)}`, () => onAttrs(xs => without(xs, ai)), () => onAttrs(xs => putBack(xs, ai, attrs[ai])));
  // Undo finds the attribute by its name: others may have been added or removed since
  const removeBand = (ai: number, bi: number) => { const name = attrs[ai].name; gone(`Removed a band of ${label(name)}`, () => onBands(ai, xs => without(xs, bi)), () => { const at = (latest.current.attributes || []).findIndex((a: any) => a.name === name); if (at >= 0) onBands(at, xs => putBack(xs, bi, attrs[ai].bands[bi])); }); };
  const removeThreshold = (i: number) => gone('Removed a threshold', () => onThresholds(xs => without(xs, i)), () => onThresholds(xs => putBack(xs, i, thresholds[i])));

  // the open case's values, or own ones typed over them
  const oc = useOpenCase(topicId, ruleId); const [typed, setTyped] = useState<Record<string, any>>({}); const own = Object.keys(typed).length > 0;
  const get = (name: string) => (name in typed ? typed[name] : oc.values[name]);   // by its own name only, as the server reads it
  const names: string[] = Array.from(new Set(attrs.map(a => String(a.name || '')).filter(Boolean)));
  const known = names.some(n => { const v = get(n); return v !== undefined && v !== ''; });
  const s = scoreOf(def, get);
  const words = useMemo(() => { const m = new Map<string, string>(); terms.filter(t => !t.derived && !t.path.startsWith('@')).forEach(t => { if (!m.has(t.term)) m.set(t.term, t.path); }); return m; }, [terms]);

  const nameCell = (a: any, ai: number, span: number) => (
    <td rowSpan={span} data-attr={ai} className={`${td} align-top border-r`} title={a.name}>
      <div className="group/a relative"><ValueCombo block className={`${FIELD} !h-9 pr-9`} value={a.name ? label(a.name) : ''} placeholder="Choose data" values={Array.from(words.keys())} ariaLabel={`Attribute ${ai + 1}`}
        onChange={v => { const t = v.trim(); if (t && t !== label(a.name)) onAttrs(xs => setAt(xs, ai, { name: words.get(t) || t })); }} />
        {!readOnly && <MenuButton label={`Change attribute ${label(a.name)}`} className="absolute right-0.5 top-0.5 h-8 w-8 flex items-center justify-center bg-white hover:bg-[#e8e8e8] opacity-0 group-hover/a:opacity-100 group-focus-within/a:opacity-100 focus:opacity-100 aria-expanded:opacity-100"
          items={[{ label: 'Add band', onClick: () => addBand(ai, (a.bands || []).length) }, { label: 'Remove attribute', onClick: () => removeAttr(ai), danger: true }]} />}</div>
      {/* a new attribute has a stand-in name until one is chosen: nothing to ask for */}
      {!readOnly && !/^attr\d+$/.test(a.name || '') && <AskIfUnknown projectId={projectId} topicId={topicId} ruleId={ruleId} name={a.name} known={!!term(a.name || '') || a.name in (inputSchema?.properties || {}) || workedOut(a.name || '')} onDone={p => onAttrs(xs => setAt(xs, ai, { name: p }))} />}</td>
  );
  return (
    <div>
      <div className="sticky top-[var(--head-h,0px)] z-10 h-12 flex items-center gap-2 pl-4 pr-1 bg-white border border-[#e0e0e0]">
        <span className="flex-1 min-w-0 truncate text-[14px] text-[#525252] tabular-nums">{attrs.length} attribute{attrs.length === 1 ? '' : 's'}, at most {mostPoints(def).toLocaleString()} points</span>
        <ValuesFrom oc={oc} own={own} onCase={() => setTyped({})} onOwn={oc.cases.length ? () => setTyped(Object.fromEntries(names.map(n => [n, get(n)]))) : undefined} />
        {!readOnly && <MenuButton label="Add" text="Add" keepFocus items={[{ label: 'Attribute', onClick: addAttribute }, { label: 'Threshold', onClick: addThreshold }]} />}
      </div>
      <div className="mt-4 flex flex-wrap items-start gap-4" style={{ '--bar-h': '48px' } as React.CSSProperties}>
        <Locked className="flex-1 basis-[400px]">
          <TableBox label="Attributes and bands" className="bg-white border border-[#e0e0e0]">
            <table className="w-full text-[14px] tabular-nums" style={{ tableLayout: 'fixed' }}>
              <thead><tr className="bg-[#e0e0e0]"><th scope="col" className={th} style={{ width: '42%' }}>Attribute</th><th scope="col" className={th}>Band</th><th scope="col" className={`${th} !text-right`} style={{ width: 80 }}>Points</th>{!readOnly && <th className="!px-0" style={{ width: 40 }}><span className="sr-only">Actions</span></th>}</tr></thead>
              {attrs.map((a, ai) => { const bands: any[] = a.bands || []; return (
                <tbody key={ai}>
                  {!bands.length && <tr>{nameCell(a, ai, 1)}<td colSpan={readOnly ? 2 : 3} className={`${td} !px-2`}>{readOnly ? 'No bands' : <button type="button" className="h-8 text-[#0f62fe] hover:underline" onClick={() => addBand(ai, 0)}>Add band</button>}</td></tr>}
                  {bands.map((b, bi) => { const hit = known && s.bands[ai] === bi; const at = `${label(a.name)}, band ${bi + 1}`; return (
                    <tr key={bi} data-band={`${ai}.${bi}`} className="group hover:!bg-transparent">
                      {bi === 0 && nameCell(a, ai, bands.length)}
                      <td className={`${td} ${hit ? 'bg-[#edf5ff] shadow-[inset_3px_0_0_#0f62fe]' : ''}`}><BandBox match={b.match} name={at} codes={bandCodes(bands, bi)} onDone={match => onBands(ai, xs => setAt(xs, bi, { match }))} />{hit && <span className="sr-only">Used by these values</span>}</td>
                      <td className={`${td} ${hit ? 'bg-[#edf5ff] font-semibold' : ''}`}><EditText value={String(b.points ?? 0)} aria-label={`Points, ${at}`} inputMode="decimal" className={`${FIELD} !h-9 text-right`} ok={isNumText} onDone={t => onBands(ai, xs => setAt(xs, bi, { points: toNumber(t) }))} /></td>
                      {!readOnly && <td className={td}><MenuButton label={`Change ${at}`} className={`h-9 w-10 flex items-center justify-center hover:bg-[#e0e0e0] ${hover}`} items={[{ label: 'Add band below', onClick: () => addBand(ai, bi + 1) }, { label: 'Remove band', onClick: () => removeBand(ai, bi), danger: true }]} /></td>}
                    </tr>); })}
                </tbody>); })}
            </table>
          </TableBox>
          {!attrs.length && <div className="px-4 py-6 bg-white border border-t-0 border-[#e0e0e0] text-[14px]"><p className="m-0 mb-3">No attributes yet</p>{!readOnly && <button type="button" className="h-8 px-4 border border-[#0f62fe] text-[#0f62fe] hover:bg-[#0f62fe] hover:text-white" onClick={addAttribute}>Add attribute</button>}</div>}
        </Locked>
        <div className="w-[264px] grow-0 space-y-4 text-[14px]">
          <Locked><table className="w-full bg-white border border-[#e0e0e0] tabular-nums" style={{ tableLayout: 'fixed' }}>
            <thead><tr className="bg-[#e0e0e0]"><th scope="col" className={`${th} !text-right`} style={{ width: 96 }}>Score from</th><th scope="col" className={th}>Outcome</th>{!readOnly && <th className="!px-0" style={{ width: 40 }}><span className="sr-only">Actions</span></th>}</tr></thead>
            <tbody>{byScore(thresholds).map(({ t, i }) => { const hit = known && s.threshold === i; const bg = hit ? 'bg-[#edf5ff]' : ''; return (
              <tr key={i} data-threshold={i} className="group hover:!bg-transparent">
                <td className={`${td} ${bg} ${hit ? 'shadow-[inset_3px_0_0_#0f62fe]' : ''}`}><EditText value={String(t.score ?? 0)} aria-label={`Score from, ${valueText(t.decision) || 'new threshold'}`} inputMode="decimal" className={`${FIELD} !h-9 text-right`} ok={isNumText} onDone={x => onThresholds(xs => setAt(xs, i, { score: toNumber(x) }))} /></td>
                <td className={`${td} ${bg}`}><EditText value={valueText(t.decision)} aria-label={`Outcome from score ${t.score}`} placeholder="Outcome" title={valueText(t.decision) || undefined} className={`${FIELD} !h-9 ${hit ? 'font-semibold' : ''}`} onDone={x => onThresholds(xs => setAt(xs, i, { decision: readValue(x) }))} />{hit && <span className="sr-only">Given for these values</span>}</td>
                {!readOnly && <td className={td}><MenuButton label={`Change threshold ${t.score}`} className={`h-9 w-10 flex items-center justify-center hover:bg-[#e0e0e0] ${hover}`} items={[{ label: 'Remove threshold', onClick: () => removeThreshold(i), danger: true }]} /></td>}
              </tr>); })}
              {!thresholds.length && <tr><td colSpan={3} className={`${td} !px-3`}>No thresholds yet{!readOnly && <button type="button" className="ml-3 h-8 text-[#0f62fe] hover:underline" onClick={addThreshold}>Add threshold</button>}</td></tr>}
            </tbody></table></Locked>
          {names.length > 0 && <section aria-label="Score" className="bg-white border border-[#e0e0e0] p-3">
            <div role="status" className="pb-2 border-b border-[#e0e0e0] tabular-nums">{known ? <><div>Score <b className="font-semibold">{s.score.toLocaleString()}</b> of {mostPoints(def).toLocaleString()}</div><div className="break-words">Outcome <b className="font-semibold">{s.decision === null || s.decision === '' ? 'none' : valueText(s.decision)}</b></div></> : <span className="text-[#525252]">Type values to see the score</span>}</div>
            {names.map(n => <label key={n} className="flex items-center gap-2 mt-2"><span className="flex-1 min-w-0 truncate text-[#525252]" title={n}>{label(n)}</span>
              <span className="w-[104px] shrink-0"><EditText value={valueText(get(n))} aria-label={`Value of ${label(n)}`} className={`${BOXED} text-right`} onDone={t => setTyped(v => ({ ...Object.fromEntries(names.map(x => [x, get(x)]).filter(x => x[1] !== undefined)), ...v, [n]: t.trim() === '' ? undefined : readValue(t) }))} /></span></label>)}
          </section>}
        </div>
      </div>
    </div>
  );
}

/** One band. "100,200" can be one number or two codes: it is read as the number, and the line under it offers the other. */
function BandBox({ match, name, codes, onDone }: { match: any; name: string; codes: boolean; onDone: (match: any) => void }) {
  const [asked, setAsked] = useState<{ was: any; list: any } | null>(null); const both = asked && match?.eq === asked.was ? asked : null;
  return <><EditText value={matchText(match)} aria-label={name} placeholder="value" className={`${FIELD} !h-9`} ok={t => readMatch(t, codes) !== null}
    onDone={t => { const m = readMatch(t, codes); setAsked(!codes && threeDigits(t) ? { was: m.eq, list: readMatch(t, true) } : null); onDone(m); }} />
    {both && <div role="status" className="px-2 pb-1 text-[13px] text-[#525252]">Read as {Number(both.was).toLocaleString('en-US')} <button type="button" className="h-6 px-1 text-[#0f62fe] hover:underline" onClick={() => { setAsked(null); onDone(both.list); }}>Use as a list</button></div>}</>;
}
