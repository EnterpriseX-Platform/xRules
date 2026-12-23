'use client';
// Executions across projects: the list of calls of every project the person may see, under the organization's own head.
import { useParams } from 'next/navigation';
import { OrgTabs } from '@/components/layout/OrgTabs';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { CallsTable } from '../executions/CallsTable';

export default function AuditPage() {
  const { projectId } = useParams<{ projectId: string }>(); const orgLevel = projectId.startsWith('_');
  return (
    <PageContent>
      <OrgTabs off={!orgLevel}>
        {!orgLevel && <PageHeader title="Executions across projects" more={[{ label: 'Tools', href: `/p/${projectId}/tools` }]} />}
        <CallsTable />
      </OrgTabs>
    </PageContent>
  );
}
