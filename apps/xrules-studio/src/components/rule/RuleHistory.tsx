'use client';
// The versions of a rule, and beside them what changed between two of them, in the words the editor uses.
// The two versions are in the address (?from=, ?to=), so a comparison can be sent to somebody.
import { Fragment, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, rulesApi } from '@/lib/api';
import { useTerms } from '@/lib/terms';
import { compareWith } from '@/lib/rule-page';
import { versionState } from '@/lib/rule-status';
import { changeOf, countWords, wordDiff, type Bit, type Row, type RowKind } from '@/components/review/changes';
import { Table, Td, fmtTime } from '@/components/pipeline/ui';
import { Select } from '@/components/ui/Select';
import { Status, WorkArea } from '@/components/ui/frame';

const fold = 'h-8 text-left text-[14px] text-[#0f62fe] hover:underline';

export function RuleHistory({ rule, projectId, live, from, to, onCompare }: { rule: any; projectId: string; /** the version callers get, where that is known */ live?: number | null; from?: number; to?: number; /** null closes the comparison */ onCompare: (x: { from: number; to: number } | null) => void }) {
  const { data: versions } = useQuery({ queryKey: ['rule-versions', rule.id], queryFn: () => rulesApi.versions(rule.id) });
  const [all, setAll] = useState(false);
  const vs = useMemo(() => ([...((versions as any[]) || [])]).sort((a, b) => b.version - a.version), [versions]);
  if (!versions) return <div className="h-40 bg-white" />;
  // the draft being edited is not a stored version yet, but it is what people compare most
  const draft = vs.some(v => v.version === rule.version) ? undefined : rule.version as number;
  // versions whose content is the same as an earlier one add nothing; they are folded into it
  const key = (v: any) => JSON.stringify(v.definition ?? null);
  const rows = vs.map((v, i) => ({ ...v, same: vs.slice(i + 1).find(o => v.definition !== undefined && key(o) === key(v))?.version }));
  const isPub = (v: any) => String(v.status).toLowerCase() === 'published';
  const st = String(rule.status).toLowerCase();
  const shown = all ? rows : rows.filter(r => !r.same || isPub(r)); const hidden = rows.length - shown.length;
  const nums = Array.from(new Set([rule.version as number, ...vs.map(v => Number(v.version))])).sort((a, b) => b - a);
  const open = (v: number) => { const w = compareWith(v, vs, st === 'published' ? undefined : rule.version); const other = w ?? nums.find(n => n !== v); if (other) onCompare({ from: other, to: v }); };
  const name = (v: number, on = nums.length > 1) => on ? <button type="button" aria-label={`Version ${v}: what changed`} className="text-[#0f62fe] hover:underline tabular-nums" onClick={() => open(v)}>v{v}</button> : <span className="tabular-nums">v{v}</span>;
  const comparing = !!from && !!to;
  return (
    <WorkArea width={400} asideTitle={comparing ? 'What changed' : undefined} asideKey={comparing ? `${from}-${to}` : undefined} onClose={() => onCompare(null)}
      aside={comparing && <Compare rule={rule} projectId={projectId} from={from!} to={to!} nums={nums} onCompare={onCompare} />}>
      <Table search={false} head={[{ label: 'Version', width: '96px' }, { label: 'State', width: '130px' }, 'Change', { label: 'When', width: '180px', right: true }]}>
        {draft !== undefined && <tr aria-current={to === draft ? 'true' : undefined}><Td>{name(draft)}</Td><Td><Status tone="draft">Draft</Status></Td><Td>Not approved yet</Td><Td className="text-right">{fmtTime(rule.updatedAt)}</Td></tr>}
        {shown.map((v: any) => <tr key={v.id} aria-current={to === v.version ? 'true' : undefined}>
          <Td>{name(v.version)}</Td>
          <Td>{(s => <Status tone={s.tone}>{s.words}</Status>)(versionState(v, live))}</Td>
          <Td className="!whitespace-normal py-2 break-words">{v.same ? `Same content as v${v.same}` : v.message && !/^Version \d+$/.test(v.message) ? v.message : isPub(v) ? `Approved${v.author?.name ? ` · ${v.author.name}` : ''}` : '—'}</Td>
          <Td className="text-right">{fmtTime(v.createdAt)}</Td></tr>)}
      </Table>
      {(hidden > 0 || all) && <button type="button" className={`${fold} mt-2`} onClick={() => setAll(!all)}>{all ? 'Hide versions with no change' : `Show ${hidden} version${hidden === 1 ? '' : 's'} with no change`}</button>}
    </WorkArea>
  );
}

const WORD: Record<RowKind, string> = { changed: 'Changed', new: 'New', removed: 'Removed', moved: 'Moved', same: 'Same' };
function Compare({ rule, projectId, from, to, nums, onCompare }: { rule: any; projectId: string; from: number; to: number; nums: number[]; onCompare: (x: { from: number; to: number }) => void }) {
  const { label } = useTerms(projectId); const [raw, setRaw] = useState(false);
  // the draft keeps changing while it is edited, so its last change is part of the question
  const { data, error } = useQuery({ queryKey: ['rule-compare', rule.id, from, to, rule.updatedAt], queryFn: () => api.get<any>(`/rules/${rule.id}/compare?a=${from}&b=${to}`), enabled: from !== to, retry: false });
  const rows = useMemo(() => (data?.a && data?.b ? changeOf(rule.type, side(data.a), side(data.b), label).rows : []), [data, rule.type, label]);
  const changed = rows.filter(r => r.kind !== 'same'); const paths: any[] = data?.diff?.definition || [];
  const pick = (id: string, title: string, value: number, set: (n: number) => void) => <div className="flex-1 min-w-0"><div className="text-[12px] text-[#525252] mb-1.5">{title}</div>
    <Select aria-label={`${title} version`} className="w-full" value={value} onChange={e => set(Number(e.target.value))}>{nums.map(n => <option key={`${id}${n}`} value={n}>v{n}</option>)}</Select></div>;
  return (
    <div className="space-y-4">
      <div className="flex gap-3">{pick('a', 'From', from, n => onCompare({ from: n, to }))}{pick('b', 'To', to, n => onCompare({ from, to: n }))}</div>
      {from === to ? <div className="text-[14px] text-[#525252]">Same version</div>
        : error ? <div className="text-[14px] text-[#da1e28]">{String((error as any).message)}</div>
        : data && <>
          <h3 className="m-0 text-[14px] font-semibold text-[#161616]">{countWords(changed) || 'No line differs'}</h3>
          {changed.length > 0 && <ul className="m-0 p-0 list-none">{changed.map(r => <Line key={r.key} r={r} from={from} to={to} />)}</ul>}
          {rows.length > changed.length && <div className="text-[13px] text-[#525252]">{(rows.length - changed.length).toLocaleString('en-US')} did not change</div>}
          <div>
            <button type="button" aria-expanded={raw} className={fold} onClick={() => setRaw(x => !x)}>{raw ? 'Hide' : 'Show'} the stored definitions</button>
            {raw && <div className="space-y-3 font-mono text-[12px]">
              {paths.length > 0 && <ul className="m-0 p-0 list-none space-y-1">{paths.map((d, i) => <li key={i} className={`break-all ${d.op === 'add' ? 'text-[#198038]' : d.op === 'remove' ? 'text-[#da1e28]' : 'text-[#684e00]'}`}>[{d.op}] {d.path}</li>)}</ul>}
              {([['a', from], ['b', to]] as const).map(([k, v]) => <div key={k}><div className="text-[#525252] mb-1.5 font-sans">v{v}</div><pre className="m-0 bg-[#f4f4f4] p-3 whitespace-pre-wrap break-all">{JSON.stringify(data[k]?.definition, null, 2)}</pre></div>)}
            </div>}
          </div>
        </>}
    </div>
  );
}
const side = (v: any) => ({ definition: v.definition, inputSchema: v.inputSchema, outputSchema: v.outputSchema });

/** The part of a line that differs is marked, the same way as in an approval; the rest is read as it was. */
const Bits = ({ bits, as: As }: { bits: Bit[]; as: 'del' | 'ins' }) => <>{bits.map((b, i) => b.diff
  ? <As key={i} className={As === 'del' ? 'bg-[#ffd7d9] text-[#750e13] line-through' : 'bg-[#a7f0ba] text-[#044317] underline underline-offset-2'}>{b.text}</As> : <Fragment key={i}>{b.text}</Fragment>)}</>;
export function Line({ r, from, to }: { r: Row; from: number; to: number }) {
  const at = [r.where, r.no ? `line ${r.no}` : r.oldNo ? `line ${r.oldNo}` : ''].filter(Boolean).join(', ');
  const text = `m-0 text-[13px] leading-5 break-words ${r.code ? 'font-mono whitespace-pre-wrap' : ''}`;
  const [old, now] = r.kind === 'changed' && r.before !== null && r.after !== null ? wordDiff(r.before, r.after) : [null, null];
  return (
    <li className="py-2 border-t border-[#e0e0e0]">
      <div className="text-[13px] font-semibold text-[#161616]">{WORD[r.kind]}{at && `: ${at}`}{r.kind === 'moved' && r.oldNo && r.oldNo !== r.no ? `, was line ${r.oldNo}` : ''}</div>
      {r.kind === 'moved' ? <p className={text}>{r.after}</p> : <dl className="m-0 mt-1 grid grid-cols-[40px_minmax(0,1fr)] gap-y-1">
        {r.before !== null && <><dt className="text-[13px] leading-5 text-[#525252]">v{from}</dt><dd className={`${text} ${r.kind === 'removed' ? 'text-[#a2191f]' : 'text-[#525252]'}`}>{old ? <Bits as="del" bits={old} /> : r.before}</dd></>}
        {r.after !== null && <><dt className="text-[13px] leading-5 text-[#525252]">v{to}</dt><dd className={`${text} text-[#161616]`}>{now ? <Bits as="ins" bits={now} /> : r.after}</dd></>}
      </dl>}
    </li>);
}
