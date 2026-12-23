'use client';
// Organization settings > Testing mode: self-approval in testing mode and Act as (switch user), not in production.
import { Suspense, useState } from 'react';
import { SafetyConfirm } from '@/components/SafetyConfirm';
import { SettingRow } from '@/components/settings/SettingRow';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Notice } from '@/components/pipeline/ui';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { api, tenantApi } from '@/lib/api';

export default function TestingPageWrapper() { return <Suspense><TestingPage /></Suspense>; }

const ROWS: { key: string; label: string; on: string; off: string }[] = [
  { key: 'testingMode', label: 'Admins may approve their own requests', on: 'an admin can ask for a change and approve it alone', off: 'somebody else has to approve' },
  { key: 'allowActAs', label: 'Admins may act as another member', on: 'an admin can use the Studio as that person', off: 'everybody works as themselves' },
  { key: 'actAsApprovalsCount', label: 'Approvals made while acting as someone count as theirs', on: 'they count for the person the admin acts as', off: 'an approval made while acting as somebody is refused' },
];

function TestingPage() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const { data, error } = useQuery({ queryKey: ['tenant-testing'], queryFn: () => api.get<any>('/tenant/testing') });
  const [ask, setAsk] = useState<{ key: string; on: boolean } | null>(null);
  const save = useMutation({ mutationFn: ({ _k, ...b }: any) => api.put<any>('/tenant/testing', { ...b, confirm: true }), onSuccess: d => { setAsk(null); qc.setQueryData(['tenant-testing'], d); qc.invalidateQueries({ queryKey: ['tenant'] }); } });
  return (
    <PageContent>
      <OrgTabs title={t?.name}>
        <div className="max-w-[760px] space-y-4">
          {error && <Notice kind="error">{(error as any).message}</Notice>}
          {data && !data.available && <Notice kind="info">Not available in production</Notice>}
          {save.isError && !ask && <Notice kind="error">{(save.error as any)?.message || 'Not saved'}</Notice>}
          {data?.available && (
            <Panel><div className="divide-y divide-[#e0e0e0]">
              {ROWS.map(r => <SettingRow key={r.key} label={r.label} now={data[r.key] ? r.on : r.off} on={!!data[r.key]} disabled={save.isPending} saved={save.isSuccess && (save.variables as any)?._k === r.key}
                onClick={() => { save.reset(); setAsk({ key: r.key, on: !data[r.key] }); }} />)}
            </div></Panel>
          )}
        </div>
        {ask && <SafetyConfirm title={`${ask.on ? 'Turn on' : 'Turn off'}: ${ROWS.find(r => r.key === ask.key)?.label}`} what={ask.key === 'testingMode' && ask.on ? 'Admins will be able to approve their own requests in this organization (never in production).' : 'This changes who may approve or act in this organization.'}
          busy={save.isPending} error={save.error ? String((save.error as any).message) : null} onClose={() => setAsk(null)} onConfirm={() => save.mutate({ [ask.key]: ask.on, _k: ask.key })} />}
      </OrgTabs>
    </PageContent>
  );
}
