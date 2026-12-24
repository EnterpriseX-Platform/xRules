'use client';
// The dates of a decision: which data field a product reads its decision date from.
import { Dropdown } from '@/components/pipeline/Dropdown';
import type { Term } from '@/lib/terms';

const isDay = (t: Term) => !t.derived && !t.aggregate && !t.path.includes('[]') && ['date', 'text'].includes(String(t.type).toLowerCase());
/** The field of the request the decision date of a product is read from; none = the date of the product, else today. */
export function DecisionDateFrom({ terms, value, label, canWrite, onChange }: { terms: Term[]; value?: string | null; label: (path: string) => string; canWrite: boolean; onChange: (path: string) => void }) {
  const fields = terms.filter(isDay).map(t => ({ value: t.path, label: label(t.path) }));
  const options = [{ value: '', label: 'No field' }, ...fields, ...(value && !fields.some(f => f.value === value) ? [{ value, label: label(value) }] : [])];
  return (
    <div className="space-y-1"><label htmlFor="tp-day-field" className="block text-[12px] text-[#525252]">Decision date from</label>
      {canWrite ? <Dropdown id="tp-day-field" value={value || ''} options={options} onChange={v => { if (v !== (value || '')) onChange(v); }} /> : <div className="h-10 flex items-center text-[14px] text-[#161616]">{value ? label(value) : 'No field'}</div>}
    </div>
  );
}
