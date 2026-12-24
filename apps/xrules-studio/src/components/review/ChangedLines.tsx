'use client';
// What a request changes: one table, Line | Live now | After approval, the old and the new line in the same row with the words
// that differ marked. Lines that did not change are folded into one row with their count. Used by an approval and by the
// product's Approval step, so the writer sees what the approver will see. The pairing itself is in changes.ts.
import { Fragment, useMemo, useState } from 'react';
import Link from 'next/link';
import { countWords, wordDiff, type Bit, type Change, type Row } from './changes';

export interface ChangedPart {
  key: string; change: Change;
  /** the rule or flow these lines are of; leave out when the page itself is about one thing */ title?: string; href?: string;
  /** where a line number leads */ lineHref?: (no: string) => string;
}
const MANY = 200, STEP = 1000;
const cell = 'px-3 py-2 align-top border-b border-[#e0e0e0] leading-5 break-words';
const link = 'text-[#0f62fe] hover:underline';

const Bits = ({ bits, as: As }: { bits: Bit[]; as: 'del' | 'ins' }) => <>{bits.map((b, i) => b.diff
  ? <As key={i} className={As === 'del' ? 'bg-[#ffd7d9] text-[#750e13] line-through' : 'bg-[#a7f0ba] text-[#044317] underline underline-offset-2'}>{b.text}</As> : <Fragment key={i}>{b.text}</Fragment>)}</>;

function Lines({ row: r, blank, href }: { row: Row; blank: string; href?: string }) {
  const [a, b] = useMemo(() => (r.kind === 'changed' && r.before !== null && r.after !== null && r.before !== '—' ? wordDiff(r.before, r.after) : [null, null]), [r]);
  const look = `${cell} ${r.code ? 'font-mono text-[13px] whitespace-pre-wrap' : ''}`; const inset = r.depth ? { paddingLeft: 12 + Math.min(r.depth, 6) * 16 } : undefined;
  const no = r.moved && r.oldNo !== r.no ? <><span className="sr-only">Moved from line </span>{r.oldNo} <span aria-hidden>→</span><span className="sr-only"> to line </span> </> : null;
  return (
    <tr className="align-top">
      <td className={`${cell} text-[#525252] tabular-nums`} title={r.oldNo && r.oldNo !== r.no ? `Line ${r.oldNo} before` : undefined}>
        {r.where && <span className="text-[#161616]">{r.where} </span>}{no}{r.no && (href && r.kind !== 'removed' ? <Link href={href} className={link} aria-label={`Line ${r.no}, open`}>{r.no}</Link> : r.no)}</td>
      <td className={r.before === null ? `${cell} text-[#525252] bg-[#f4f4f4]` : look} style={r.before === null ? undefined : inset}>
        {r.before === null ? blank : r.kind === 'removed' ? <del className="bg-[#fff1f1] no-underline">{r.before}</del> : a ? <Bits as="del" bits={a} /> : r.before}</td>
      <td className={r.after === null ? `${cell} text-[#525252] bg-[#f4f4f4]` : look} style={r.after === null ? undefined : inset}>
        {r.after === null ? 'Removed' : r.kind === 'new' && blank ? <ins className="bg-[#defbe6] no-underline">{r.after}</ins> : b ? <Bits as="ins" bits={b} /> : r.after}
        {r.kind === 'moved' && <span className="text-[#525252]"> · same line, moved</span>}</td>
    </tr>
  );
}

const n = (k: number, one: string) => `${k.toLocaleString('en-US')} ${one}${k === 1 ? '' : 's'}`;
function Part({ part: p, one }: { part: ChangedPart; one: boolean }) {
  const [same, setSame] = useState(false); const [upTo, setUpTo] = useState(MANY);
  const { rows, state } = p.change; const compared = state === 'compared';
  // nothing to compare with: the lines are the content, their settings and fields are folded
  const quiet = (r: Row) => (compared ? r.kind === 'same' : !!r.minor);
  const loud = rows.filter(r => !quiet(r)); const folded = rows.filter(quiet); const lines = folded.filter(r => !r.minor).length; const rest = folded.length - lines;
  const shown = same ? rows : loud; const cut = shown.slice(0, upTo); const left = shown.length - cut.length;
  const words = compared ? countWords(rows) || 'No line differs' : [state === 'first' ? 'Not live yet' : 'What is live now is not known, so nothing is compared', n(loud.length, 'line')].join(' · ');
  const foldWords = compared ? [lines && n(lines, 'unchanged line'), rest && (lines ? n(rest, 'setting') : n(rest, 'unchanged setting'))].filter(Boolean).join(' and ') : n(rest, 'setting') + ' and fields';
  const row = (kids: React.ReactNode) => <tr><td colSpan={3} className="h-10 px-3 border-b border-[#e0e0e0] text-[#525252]">{kids}</td></tr>;
  return (
    <tbody>
      {!one && <tr><th scope="rowgroup" colSpan={3} className="h-8 px-3 text-left font-normal bg-[#f4f4f4] border-b border-[#e0e0e0]">
        <h3 className="m-0 inline text-[14px] font-semibold text-[#161616]">{p.href ? <Link href={p.href} className={link}>{p.title}</Link> : p.title}</h3> <span className="text-[#525252]">· {words}</span></th></tr>}
      {one && !compared && row(words)}
      {compared && !loud.length && row('No line differs')}
      {cut.map(r => <Lines key={r.key} row={r} blank={state === 'compared' ? 'New' : ''} href={r.no && p.lineHref ? p.lineHref(r.no.split('.')[0]) : undefined} />)}
      {left > 0 && row(<button type="button" className={`h-10 ${link}`} onClick={() => setUpTo(k => k + STEP)}>{left > STEP ? `Show ${STEP.toLocaleString('en-US')} more of ${shown.length.toLocaleString('en-US')}` : `Show all ${shown.length.toLocaleString('en-US')}`}</button>)}
      {folded.length > 0 && row(<button type="button" aria-expanded={same} className={`h-10 ${link}`} onClick={() => setSame(s => !s)}>{same ? 'Hide' : 'Show'} {foldWords}</button>)}
    </tbody>
  );
}

/** Column names stay under the page head, in a dialog at its top; do not put this in another box with its own scroll. */
export function ChangedLines({ parts, sides = ['Live now', 'After approval'] }: { parts: ChangedPart[]; sides?: [string, string] }) {
  // room for a name (a step, a setting) only when a row that shows has one
  const rows = parts.flatMap(p => p.change.rows.filter(r => r.where).map(r => (p.change.state === 'compared' ? r.kind !== 'same' : !r.minor))); const width = rows.some(Boolean) ? 160 : rows.length ? 80 : 56;
  const th = 'h-10 px-3 text-left font-semibold';
  return (
    <table className="w-full table-fixed bg-white text-[14px] text-[#161616]" data-testid="changed-lines">
      <thead><tr className=""><th className={th} style={{ width }}>Line</th><th className={th}>{sides[0]}</th><th className={th}>{sides[1]}</th></tr></thead>
      {parts.map(p => <Part key={p.key} part={p} one={parts.length === 1 && !p.title} />)}
    </table>
  );
}
/** All parts together: "4 changed · 1 new". */
export const changesInAll = (parts: ChangedPart[]) => countWords(parts.filter(p => p.change.state === 'compared').flatMap(p => p.change.rows));
