'use client';
// Admin > Safety: the three switches that change who may put something live. Approval is here; Testing mode and Break-glass
// are the other two tabs, at the addresses they always had.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { SafetyConfirm, Switch } from '@/components/SafetyConfirm';
import { Notice, Panel } from '@/components/pipeline/ui';
import { tenantApi } from '@/lib/api';

export default function SafetyPage() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const admin = !!t && (t.role === 'OWNER' || t.role === 'ADMIN');
  const on = t?.requireApproval !== false;
  const [ask, setAsk] = useState(false);
  const save = useMutation({ meta: { silent: true }, mutationFn: () => tenantApi.update({ requireApproval: !on, confirm: true }), onSuccess: () => { setAsk(false); qc.invalidateQueries({ queryKey: ['tenant'] }); } });
  return (
    <PageContent>
      <OrgTabs>
        {t && <Panel title="Going live" className="max-w-[720px]">
          <div className="flex items-center justify-between gap-4 text-[14px]">
            <span>Require approval from another person</span>
            <Switch label="Require approval from another person" on={on} disabled={!admin || save.isPending} onClick={() => { save.reset(); setAsk(true); }} />
          </div>
          {!admin && <div className="mt-4"><Notice>Only owners and admins can change this.</Notice></div>}
        </Panel>}
      </OrgTabs>
      {ask && <SafetyConfirm title={on ? 'Stop requiring approval?' : 'Require approval?'} what={on ? 'Changes will go live without a second person approving them.' : 'Every change will need another person to approve it before it goes live.'}
        busy={save.isPending} error={save.error ? String((save.error as any).message) : null} onClose={() => setAsk(false)} onConfirm={() => save.mutate()} />}
    </PageContent>
  );
}
