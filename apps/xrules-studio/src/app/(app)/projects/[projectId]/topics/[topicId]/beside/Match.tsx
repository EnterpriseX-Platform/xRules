'use client';
// How often both systems agree, by result and by rule; the steps behind one answer; and the baseline the old system is held against.
import Link from 'next/link';
import { useMutation } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { Btn, Modal, Notice, Table, Td } from '@/components/pipeline/ui';
import { TraceView } from '@/components/pipeline/TraceView';
import { share, show } from '@/lib/beside';

export type Rates = { byField?: { field: string; total: number; same: number }[]; byRule?: { ruleId: string | null; name: string; kind: 'rule' | 'flow' | null; total: number; same: number }[]; counted?: number; moved?: number };
const link = 'text-[#0f62fe] hover:underline';
const HEAD = [{ label: 'Compared', right: true }, { label: 'Same', right: true }, { label: 'Different', right: true }];
const Numbers = ({ total, same }: { total: number; same: number }) => <><Td className="text-right">{total.toLocaleString()}</Td><Td className="text-right">{share(same, total)}</Td><Td className="text-right">{(total - same).toLocaleString()}</Td></>;

/** all: the requests with an answer. Those from before the results were kept one by one are not in these tables. */
export function MatchTables({ rates, all, projectId, onField }: { rates: Rates; all: number; projectId: string; onField: (field: string) => void }) {
  const { byField = [], byRule = [], counted = 0 } = rates; if (!byField.length) return null;
  const title = (t: string) => <h2 className="m-0 mb-2 text-[16px] text-[#161616]">{t}{counted < all && <span className="ml-2 text-[13px] font-normal text-[#525252]">{`${counted.toLocaleString()} of ${all.toLocaleString()} requests`}</span>}</h2>;
  return <>
    <section aria-label="By result">{title('By result')}
      <Table search={false} head={['Result', ...HEAD]}>{byField.map(f => <tr key={f.field}><Td>{f.same < f.total ? <button type="button" className={link} onClick={() => onField(f.field)}>{f.field}</button> : f.field}</Td><Numbers {...f} /></tr>)}</Table>
    </section>
    <section aria-label="By rule">{title('By rule')}
      <Table search={false} head={['Rule', ...HEAD]}>{byRule.map(r => <tr key={r.ruleId || r.name}><Td>{r.kind === 'rule' ? <Link href={`/p/${projectId}/rules/${r.ruleId}`} className={link}>{r.name}</Link> : r.name}</Td><Numbers total={r.total} same={r.same} /></tr>)}</Table>
    </section>
  </>;
}

/** The steps of one request, run again when somebody asks for them. */
export function Steps({ at, id }: { at: string; id: string }) {
  const run = useMutation({ mutationFn: () => api.post<{ error: string | null; steps: any[]; sameAsKept: boolean }>(`${at}/rows/${id}/trace`, {}) }); const t = run.data;
  if (!t) return <div>{run.error && <div className="mb-2" role="alert"><Notice kind="error">{String((run.error as any).message || run.error)}</Notice></div>}<Btn kind="ghost" disabled={run.isPending} onClick={() => run.mutate()}>Show steps</Btn></div>;
  return (
    <div><div className="mb-1 font-semibold">Steps</div>
      {!t.sameAsKept && <div className="mb-2"><Notice kind="warning">{t.error ? `XRules gives no decision now: ${t.error}` : 'XRules gives another answer now than the one compared.'}</Notice></div>}
      <TraceView steps={t.steps} />
    </div>
  );
}

/** "limit: 5 → 6": what the old system answered at the baseline, and answers now. */
export const sayMoved = (xs: { field: string; was: any; now: any }[] = []): string => xs.slice(0, 3).map(c => `${c.field}: ${show(c.was)} → ${show(c.now)}`).join(' · ') + (xs.length > 3 ? ` · ${xs.length - 3} more` : '');

export function BaselineDialog({ at, onClose, onDone }: { at: string; onClose: () => void; onDone: () => void }) {
  const set = useMutation({ mutationFn: () => api.post(`${at}/baseline`, {}), onSuccess: onDone });
  return <Modal title="Set baseline" onClose={onClose} onSubmit={() => set.mutate()} submitLabel="Set baseline" submitDisabled={set.isPending} error={set.error ? String((set.error as any).message || set.error) : null}>
    <p className="m-0 text-[14px]">What the old system has answered by now is what its later answers to the same requests are compared with. An earlier baseline is replaced.</p>
  </Modal>;
}
