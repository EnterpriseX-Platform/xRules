'use client';
import { GroupedList, useListParams, distinctFrom } from '@/components/ui/GroupedList';
import { kindName } from '@/lib/kinds';

import Link from 'next/link';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import { usePathname } from 'next/navigation';
import { useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Btn, PageHead } from '@/components/pipeline/ui';
import { ItemState } from '@/components/ui/Pill';
import { api } from '@/lib/api';
import { namesOf } from '@/lib/pick';
import { NewRuleDialog } from '@/components/rule/NewRuleDialog';
import { useCan } from '@/lib/perms';

const LINK = 'h-9 rounded px-3.5 inline-flex items-center text-[13px] whitespace-nowrap border border-[#c6c6c6] bg-white text-[#0f62fe] hover:bg-[#f4f4f4] hover:no-underline';
export default function RulesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  // a rule made here is in no product: a shared rule, or a scorecard (kept with the models)
  const can = useCan({ projectId }); const mayAdd = can('shared_rules') || can('models');
  const sp = useSearchParams();
  const router = useRouter();
  const typeFilter = sp.get('type') || '';
  const qc = useQueryClient();
  const [showCreate, setShowCreate] = useState(false);
  const pathname = usePathname();

  // Open NewRuleDialog when URL has ?new=1 (from Topbar +New Rule shortcut).
  useEffect(() => {
    if (sp.get('new') === '1') {
      setShowCreate(true);
      const q = new URLSearchParams(sp.toString());
      q.delete('new');
      router.replace(`${pathname}${q.size ? `?${q}` : ''}`);  // pathname excludes the basePath
    }
  }, [sp, router, pathname]);

  // the table asks the server for one page (search, filters and sort run there)
  const RULE_COLS = [{ header: 'Rule', serverKey: 'name' }, { header: 'Type', serverKey: 'type' }, { header: 'Tags', serverKey: 'tags' }, { header: 'Status', serverKey: 'status' }, { header: 'Version', serverKey: 'version', type: 'number' }];
  const listParams = useListParams('rules', RULE_COLS);
  const { data: rulePage, isLoading } = useQuery({ queryKey: ['rules-page', projectId, listParams, typeFilter], queryFn: () => api.get<any>(`/rules?project_id=${projectId}&${listParams}${typeFilter ? `&f.type=${typeFilter}` : ''}`), placeholderData: (p: any) => p });
  const { data: topicsL = [] } = useQuery(namesOf('topic', projectId));
  const { data: projectsL = [] } = useQuery({ queryKey: ['projects'], queryFn: () => api.get<any[]>('/projects') });
  const topicName = (id?: string | null) => topicsL.find(t => t.id === id)?.name || null;
  const projectName = (projectsL as any[]).find((p: any) => p.id === projectId)?.name || null;
  return (
    <div className="page-pad">
      <PageHead title="Rules" actions={<><Link className={LINK} href={`/p/${projectId}/templates`}>Start from a template</Link><Link className={LINK} href={`/p/${projectId}/drd`}>How rules depend on each other</Link></>}
        primary={mayAdd && <Btn onClick={() => setShowCreate(true)}>New rule</Btn>} />
      <GroupedList listKey="rules" tagKind="rule" isLoading={isLoading} server={{ total: rulePage?.total ?? 0, distinct: distinctFrom(`/rules?project_id=${projectId}&${listParams}`) }}
        rows={((rulePage?.items || []) as any[]).map(r => ({ ...r, product: topicName(r.topicId), project: projectName, owner: r.createdBy?.email || r.createdBy?.name || null }))}
        emptyText="No rules yet"
        hrefFor={(r) => `/p/${projectId}/rules/${r.id}`}
        columns={[
          { header: 'Rule', serverKey: 'name', value: (r: any) => r.name, cell: (r: any) => <span className="text-[14px] text-[#161616]">{r.name}</span> },
          { header: 'Type', serverKey: 'type', value: (r: any) => String(r.type || '').toUpperCase(), cell: (r: any) => <span className="text-[14px] text-[#525252] whitespace-nowrap">{kindName(String(r.type || '').toUpperCase())}</span> },
          { header: 'Tags', serverKey: 'tags', value: (r: any) => r.tags, cell: (r: any) => <span className="text-[13px] text-[#525252]">{(r.tags || []).join(', ') || '—'}</span> },
          { header: 'Status', serverKey: 'status', value: (r: any) => r.status, cell: (r: any) => <ItemState of={r} /> },
          { header: 'Version', serverKey: 'version', type: 'number', value: (r: any) => r.version, cell: (r: any) => <span className="text-[14px] text-[#525252] tabular-nums">v{r.version}</span>, align: 'right' },
        ]}
      />

      {showCreate && mayAdd && (
        <NewRuleDialog
          projectId={projectId}
          folderId={null}
          onClose={() => setShowCreate(false)}
          onCreated={() => qc.invalidateQueries({ queryKey: ['rules-page', projectId] })}
        />
      )}
    </div>
  );
}
