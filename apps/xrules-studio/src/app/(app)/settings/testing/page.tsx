'use client';
// Organization settings > Testing mode: self-approval in testing mode and Act as (switch user), not in production.
import { Suspense } from 'react';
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
  const save = useMutation({ mutationFn: ({ _k, ...b }: any) => api.put<any>('/tenant/testing', b), onSuccess: d => { qc.setQueryData(['tenant-testing'], d); qc.invalidateQueries({ queryKey: ['tenant'] }); } });
  return (
    <PageContent>
      <OrgTabs title={t?.name}>
        <Panel title="Testing mode">
          {data && !data.available && <Notice kind="info">Not available in production</Notice>}
          {save.isError && <div className="mb-3"><Notice kind="error">{(save.error as any)?.message || 'Not saved'}</Notice></div>}
          {data?.available && (
            <div className="space-y-3">
              {ROWS.map(r => (
                <label key={r.key} className="flex items-center gap-2 text-[14px]">
                  <input type="checkbox" checked={!!data[r.key]} disabled={save.isPending} onChange={e => save.mutate({ [r.key]: e.target.checked, _k: r.key })} />{r.label}
                  {save.isSuccess && (save.variables as any)?._k === r.key && <span className="text-[13px] text-[#198038]">Saved</span>}
                </label>
              ))}
            </div>
          )}
        </Panel>
      </OrgTabs>
    </PageContent>
  );
}
