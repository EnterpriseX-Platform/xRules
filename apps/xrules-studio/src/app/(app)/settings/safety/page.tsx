'use client';
// Admin > Safety: what stands between a change and live, and how long decisions are kept. Approval is here;
// Testing mode and Break-glass are the other two tabs, at the addresses they always had.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { SafetyConfirm } from '@/components/SafetyConfirm';
import { SettingRow } from '@/components/settings/SettingRow';
import { Btn, Input, Notice, Panel, fmtTime } from '@/components/pipeline/ui';
import { api, tenantApi } from '@/lib/api';
import { appLocale } from '@/lib/locale';
import { typedNumber } from '@/lib/typed-number';

const DAY = 86_400_000;
const daysOf = (n: string) => `${n} day${n === '1' ? '' : 's'}`;

export default function SafetyPage() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const admin = !!t && (t.role === 'OWNER' || t.role === 'ADMIN');
  const on = t?.requireApproval !== false;
  const [ask, setAsk] = useState<'approval' | 'keep' | null>(null);
  const flip = useMutation({ meta: { silent: true }, mutationFn: () => tenantApi.update({ requireApproval: !on, confirm: true }), onSuccess: () => { setAsk(null); qc.invalidateQueries({ queryKey: ['tenant'] }); } });

  const [due, setDue] = useState<string | null>(null); const [keep, setKeep] = useState<string | null>(null); const [key, setKey] = useState<string | null>(null);
  const dueWas = String(t?.approvalDays ?? ''), keepWas = String((t as any)?.keepDecisionsDays ?? ''), keyWas = String(t?.apiKeyMaxDays ?? '');
  const dueNow = (due ?? dueWas).trim(), keepNow = (keep ?? keepWas).trim(), keyNow = (key ?? keyWas).trim(); const n = Number(keepNow);
  const dueChanged = on && dueNow !== dueWas, keepChanged = keepNow !== keepWas, keyChanged = keyNow !== keyWas; const changed = dueChanged || keepChanged || keyChanged;
  // Turning it on or shortening it deletes records for good, so that is confirmed; the server asks for it too.
  // Anything outside 30 to 3650 goes to the server, which says what is wrong.
  const removesMore = keepChanged && Number.isInteger(n) && n >= 30 && n <= 3650 && (!keepWas || n < Number(keepWas));
  const save = useMutation({ meta: { silent: true },
    mutationFn: () => tenantApi.update({ ...(dueChanged && { approvalDays: dueNow === '' ? null : typedNumber(dueNow) }), ...(keepChanged && { keepDecisionsDays: keepNow === '' ? null : typedNumber(keepNow) }), ...(keyChanged && { apiKeyMaxDays: keyNow === '' ? null : typedNumber(keyNow) }), ...(removesMore && { confirm: true }) }),
    onSuccess: async () => { setAsk(null); await qc.invalidateQueries({ queryKey: ['tenant'] }); setDue(null); setKeep(null); setKey(null); } });
  const error = save.error ? String((save.error as any).message) : null;

  // whole days, as the server removes them; without the scorecards and steps inside a decision, so there are more
  const before = new Date(Math.floor(Date.now() / DAY - n) * DAY).getTime();
  const { data: old } = useQuery({ meta: { silent: true }, queryKey: ['decisions-before', before], enabled: ask === 'keep', retry: false, queryFn: () => api.get<{ count: number }>(`/bi/audit/v2/count?date_lte=${new Date(before - 1).toISOString()}`) });
  // a simulation that was forgotten in pause keeps its decisions for ever: say which one
  const { data: held = [] } = useQuery({ meta: { silent: true }, queryKey: ['tenant', 'decisions-held', t?.slug], enabled: admin && !!keepWas, retry: false, queryFn: () => api.get<{ id: string; name: string; from: string | null; until: string | null }[]>('/tenant/decisions-held') });
  const cleanFrom = (t as any)?.decisionsCleanFrom; const waits = cleanFrom && Date.parse(cleanFrom) > Date.now();

  return (
    <PageContent>
      <OrgTabs primary={admin && <Btn type="submit" form="safety-form" disabled={!changed || save.isPending}>{save.isPending ? 'Saving' : 'Save'}</Btn>}>
        {t && <form id="safety-form" className="max-w-[760px] space-y-4" onSubmit={e => { e.preventDefault(); if (!admin || !changed || save.isPending) return; save.reset(); if (removesMore) setAsk('keep'); else save.mutate(); }}>
          {!admin && <Notice>Only owners and admins can change this.</Notice>}
          {error && !ask && <div role="alert"><Notice kind="error">{error}</Notice></div>}
          <Panel title="Going live">
            <SettingRow label="Require approval from another person" on={on} disabled={!admin || flip.isPending} onClick={() => { flip.reset(); setAsk('approval'); }}
              now={on ? 'a change goes live only after another person approved it' : 'a change goes live without a second person approving it'} />
            {on && <div className="mt-4 border-t border-[#e0e0e0] pt-4">
              <Input id="approval-days" label="Days to decide a request (empty: no due date)" value={due ?? dueWas} onChange={setDue} disabled={!admin} className="max-w-[320px]" />
              <div className="mt-1.5 text-[13px] text-[#525252]">{dueWas ? `Now: a request is due ${daysOf(dueWas)} after it was sent.` : 'Now: requests have no due date.'}</div>
            </div>}
          </Panel>
          <Panel title="API keys">
            <Input id="key-days" label="Most days a key may last (empty: no limit)" value={key ?? keyWas} onChange={setKey} disabled={!admin} className="max-w-[320px]" />
          </Panel>
          <Panel title="Keeping decisions">
            <Input id="keep-days" label="Days to keep decisions (empty: keep all)" value={keep ?? keepWas} onChange={setKeep} disabled={!admin} className="max-w-[320px]" />
            <div className="mt-1.5 text-[13px] text-[#525252]">{keepWas ? `Now: a decision is kept for ${daysOf(keepWas)}, then deleted for good.` : 'Now: every decision is kept.'}</div>
            {waits && <div className="mt-4"><Notice kind="warning">Decisions older than {keepWas} days are deleted from {fmtTime(cleanFrom)}.</Notice></div>}
            {!!keepWas && held.length > 0 && <div className="mt-4"><Notice kind="warning">Some older decisions are kept because a simulation still reads them. They are deleted after it ends or is cancelled.
              <ul className="list-disc pl-5 mt-2">{held.map(h => <li key={h.id}>{h.name}: {h.from && h.until ? `decisions from ${fmtTime(h.from)} to ${fmtTime(h.until)}` : 'all decisions'}</li>)}</ul></Notice></div>}
          </Panel>
        </form>}
      </OrgTabs>
      {ask === 'approval' && <SafetyConfirm title={on ? 'Stop requiring approval?' : 'Require approval?'} what={on ? 'Changes will go live without a second person approving them.' : 'Every change will need another person to approve it before it goes live.'}
        busy={flip.isPending} error={flip.error ? String((flip.error as any).message) : null} onClose={() => setAsk(null)} onConfirm={() => flip.mutate()} />}
      {ask === 'keep' && <SafetyConfirm title={`Keep decisions for ${n} days?`} busy={save.isPending} error={error} onClose={() => setAsk(null)} onConfirm={() => save.mutate()}
        what={`${old?.count ? `At least ${old.count.toLocaleString(appLocale())} decisions` : 'Decisions'} older than ${n} days will be deleted for good, starting in 24 hours. Outcomes that come in later for a deleted decision are not stored, and replays, simulations on live traffic and validation reports see only the decisions that are left.`} />}
    </PageContent>
  );
}
