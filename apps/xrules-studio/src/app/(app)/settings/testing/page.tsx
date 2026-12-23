'use client';
// Organization settings > Testing mode: self-approval in testing mode and Act as (switch user), not in production.
import { Suspense, useState } from 'react';
import { SafetyConfirm, Switch } from '@/components/SafetyConfirm';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { Panel, Notice } from '@/components/pipeline/ui';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { api, tenantApi } from '@/lib/api';

export default function TestingPageWrapper() { return <Suspense><TestingPage /></Suspense>; }

const ROWS: { key: string; label: string }[] = [
  { key: 'testingMode', label: 'Admins may approve their own requests' },
  { key: 'allowActAs', label: 'Admins may act as another member' },
  { key: 'actAsApprovalsCount', label: 'Approvals made while acting as someone count as theirs' },
];

function TestingPage() {
  const qc = useQueryClient();
  const { data: t } = useQuery({ queryKey: ['tenant'], queryFn: tenantApi.current });
  const { data } = useQuery({ queryKey: ['tenant-testing'], queryFn: () => api.get<any>('/tenant/testing') });
  const [ask, setAsk] = useState<{ key: string; on: boolean } | null>(null);
  const save = useMutation({ mutationFn: ({ _k, ...b }: any) => api.put<any>('/tenant/testing', { ...b, confirm: true }), onSuccess: d => { setAsk(null); qc.setQueryData(['tenant-testing'], d); qc.invalidateQueries({ queryKey: ['tenant'] }); } });
  return (
    <PageContent>
      <OrgTabs title={t?.name}>
        <Panel title="Testing mode">
          {data && !data.available && <Notice kind="info">Not available in production</Notice>}
          {save.isError && <div className="mb-3"><Notice kind="error">{(save.error as any)?.message || 'Not saved'}</Notice></div>}
          {data?.available && (
            <div className="-my-2 divide-y divide-[#e0e0e0]">
              {ROWS.map(r => (
                <div key={r.key} className="flex items-center justify-between gap-4 py-3 text-[14px]">
                  <span>{r.label}{save.isSuccess && (save.variables as any)?._k === r.key && <span className="ml-2 text-[13px] text-[#198038]">Saved</span>}</span>
                  <Switch label={r.label} on={!!data[r.key]} disabled={save.isPending} onClick={() => setAsk({ key: r.key, on: !data[r.key] })} />
                </div>
              ))}
            </div>
          )}
        </Panel>
        {ask && <SafetyConfirm title={`${ask.on ? 'Turn on' : 'Turn off'}: ${ROWS.find(r => r.key === ask.key)?.label}`} what={ask.key === 'testingMode' && ask.on ? 'Admins will be able to approve their own requests in this tenant (never in production).' : 'This changes who may approve or act in this tenant.'}
          busy={save.isPending} error={save.error ? String((save.error as any).message) : null} onClose={() => setAsk(null)} onConfirm={() => save.mutate({ [ask.key]: ask.on, _k: ask.key })} />}
      </OrgTabs>
    </PageContent>
  );
}
