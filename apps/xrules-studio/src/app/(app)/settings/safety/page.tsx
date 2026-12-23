'use client';
// Admin > Safety: the three switches that change who may put something live, and how long decisions are kept. Approval is here;
// Testing mode and Break-glass are the other two tabs, at the addresses they always had.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { SafetyConfirm, Switch } from '@/components/SafetyConfirm';
import { Btn, Input, Notice, Panel, fmtTime } from '@/components/pipeline/ui';
import { api, tenantApi } from '@/lib/api';
import { appLocale } from '@/lib/locale';

export default function SafetyPage() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const admin = !!t && (t.role === 'OWNER' || t.role === 'ADMIN');
  const on = t?.requireApproval !== false;
  const [ask, setAsk] = useState(false);
  const save = useMutation({ meta: { silent: true }, mutationFn: () => tenantApi.update({ requireApproval: !on, confirm: true }), onSuccess: () => { setAsk(false); qc.invalidateQueries({ queryKey: ['tenant'] }); } });
  const [days, setDays] = useState<string | null>(null); const kept = String(t?.approvalDays ?? ''); const typed = (days ?? kept).trim();
  const saveDays = useMutation({ meta: { silent: true }, mutationFn: () => tenantApi.update({ approvalDays: typed === '' ? null : Number(typed) }), onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['tenant'] }); setDays(null); } });
  return (
    <PageContent>
      <OrgTabs>
        {t && <Panel title="Going live" className="max-w-[720px]">
          <div className="flex items-center justify-between gap-4 text-[14px]">
            <span>Require approval from another person</span>
            <Switch label="Require approval from another person" on={on} disabled={!admin || save.isPending} onClick={() => { save.reset(); setAsk(true); }} />
          </div>
          {on && <form className="mt-4 flex items-end gap-2" onSubmit={e => { e.preventDefault(); if (typed !== kept && !saveDays.isPending) saveDays.mutate(); }}>
            <div className="w-[280px]"><Input id="approval-days" label="Days to decide a request (empty: no due date)" value={days ?? kept} onChange={setDays} disabled={!admin} /></div>
            {admin && <Btn type="submit" kind="tertiary" disabled={typed === kept || saveDays.isPending}>{saveDays.isPending ? 'Saving' : 'Save'}</Btn>}
          </form>}
          {saveDays.error && <div role="alert" className="mt-2 text-[14px] text-[#da1e28]">{String((saveDays.error as any).message)}</div>}
          {!admin && <div className="mt-4"><Notice>Only owners and admins can change this.</Notice></div>}
        </Panel>}
        {t && <KeepDecisions t={t} admin={admin} />}
      </OrgTabs>
      {ask && <SafetyConfirm title={on ? 'Stop requiring approval?' : 'Require approval?'} what={on ? 'Changes will go live without a second person approving them.' : 'Every change will need another person to approve it before it goes live.'}
        busy={save.isPending} error={save.error ? String((save.error as any).message) : null} onClose={() => setAsk(false)} onConfirm={() => save.mutate()} />}
    </PageContent>
  );
}

const DAY = 86_400_000;
/** How many days decisions are kept. Turning it on or shortening it deletes records for good, so that is confirmed; the server asks for it too. */
function KeepDecisions({ t, admin }: { t: any; admin: boolean }) {
  const qc = useQueryClient();
  const [days, setDays] = useState<string | null>(null); const [ask, setAsk] = useState(false);
  const kept = String(t.keepDecisionsDays ?? ''); const typed = (days ?? kept).trim(); const n = Number(typed);
  const removesMore = Number.isInteger(n) && n >= 30 && n <= 3650 && (!kept || n < Number(kept));   // anything else goes to the server, which says what is wrong
  const save = useMutation({ meta: { silent: true }, mutationFn: () => tenantApi.update({ keepDecisionsDays: typed === '' ? null : n, ...(removesMore && { confirm: true }) }), onSuccess: async () => { setAsk(false); await qc.invalidateQueries({ queryKey: ['tenant'] }); setDays(null); } });
  // whole days, as the server removes them; without the scorecards and steps inside a decision, so there are more
  const before = new Date(Math.floor(Date.now() / DAY - n) * DAY).getTime();
  const { data: old } = useQuery({ meta: { silent: true }, queryKey: ['decisions-before', before], enabled: ask, retry: false, queryFn: () => api.get<{ count: number }>(`/bi/audit/v2/count?date_lte=${new Date(before - 1).toISOString()}`) });
  // a simulation that was forgotten in pause keeps its decisions for ever: say which one
  const { data: held = [] } = useQuery({ meta: { silent: true }, queryKey: ['tenant', 'decisions-held', t.slug], enabled: admin && !!kept, retry: false, queryFn: () => api.get<{ id: string; name: string; from: string | null; until: string | null }[]>('/tenant/decisions-held') });
  const waits = t.decisionsCleanFrom && Date.parse(t.decisionsCleanFrom) > Date.now();
  const error = save.error ? String((save.error as any).message) : null;
  return (
    <Panel title="Keeping decisions" className="max-w-[720px] mt-4">
      <form className="flex items-end gap-2" onSubmit={e => { e.preventDefault(); if (typed === kept || save.isPending) return; save.reset(); if (removesMore) setAsk(true); else save.mutate(); }}>
        <div className="w-[280px]"><Input id="keep-days" label="Days to keep decisions (empty: keep all)" value={days ?? kept} onChange={setDays} disabled={!admin} /></div>
        {admin && <Btn type="submit" kind="tertiary" disabled={typed === kept || save.isPending}>{save.isPending ? 'Saving' : 'Save'}</Btn>}
      </form>
      {waits && <div className="mt-4"><Notice kind="warning">Decisions older than {t.keepDecisionsDays} days are deleted from {fmtTime(t.decisionsCleanFrom)}.</Notice></div>}
      {!!kept && held.length > 0 && <div className="mt-4"><Notice kind="warning">Some older decisions are kept because a simulation still reads them. They are deleted after it ends or is cancelled.
        <ul className="list-disc pl-5 mt-2">{held.map(h => <li key={h.id}>{h.name}: {h.from && h.until ? `decisions from ${fmtTime(h.from)} to ${fmtTime(h.until)}` : 'all decisions'}</li>)}</ul></Notice></div>}
      {error && !ask && <div role="alert" className="mt-2 text-[14px] text-[#da1e28]">{error}</div>}
      {ask && <SafetyConfirm title={`Keep decisions for ${n} days?`} busy={save.isPending} error={error} onClose={() => setAsk(false)} onConfirm={() => save.mutate()}
        what={`${old?.count ? `At least ${old.count.toLocaleString(appLocale())} decisions` : 'Decisions'} older than ${n} days will be deleted for good, starting in 24 hours. Outcomes that come in later for a deleted decision are not stored, and replays, simulations on live traffic and validation reports see only the decisions that are left.`} />}
    </Panel>
  );
}
