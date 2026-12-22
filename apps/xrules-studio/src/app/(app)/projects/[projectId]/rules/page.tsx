'use client';
import { GroupedList, useListParams, distinctFrom } from '@/components/ui/GroupedList';
import { kindName } from '@/lib/kinds';

import Link from 'next/link';
import { useParams, useSearchParams, useRouter } from 'next/navigation';
import { usePathname } from 'next/navigation';
import { useState, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus, ChevronRight, FileText, Search, FolderTree, Folder, FolderPlus,
  Table, Network, BarChart3, Sigma, Code2, BookMarked, Bot, Brain, Sparkles,
} from 'lucide-react';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { StatusPill, Pill } from '@/components/ui/Pill';
import { rulesApi, api } from '@/lib/api';
import { NewRuleDialog } from '@/components/rule/NewRuleDialog';
import { useCan } from '@/lib/perms';
import { Select } from '@/components/ui/Select';
import { Dropdown } from '@/components/pipeline/Dropdown';
import { FolderPanel, flatten, subtreeIds, DRAG_TYPE } from '@/components/rule/FolderPanel';

const TYPE_TONE: Record<string, any> = {
  DECISION_TABLE: 'info',
  DECISION_TREE: 'mint',
  SCORECARD: 'mint',
  FORMULA: 'warn',
  SCRIPT: 'subtle',
  LOOKUP: 'subtle',
  MODEL_CALL: 'danger',
  AI_AGENT: 'info',
};

const TYPE_ICON: Record<string, any> = {
  DECISION_TABLE: Table,
  DECISION_TREE:  Network,
  SCORECARD:      BarChart3,
  FORMULA:        Sigma,
  SCRIPT:         Code2,
  LOOKUP:         BookMarked,
  AI_AGENT:       Bot,
  MODEL_CALL:     Brain,
};

// Static class map — Tailwind needs concrete classes for JIT.
const TYPE_ICON_CLS: Record<string, string> = {
  info:    'bg-info/10 border-info/30 text-info',
  mint:    'bg-mint/10 border-mint/30 text-mint',
  warn:    'bg-warn/10 border-warn/30 text-warn',
  danger:  'bg-danger/10 border-danger/30 text-danger',
  subtle:  'bg-muted border-border text-text',
};

export default function RulesPage() {
  const { projectId } = useParams<{ projectId: string }>();
  // a rule made here is in no product: a shared rule, or a scorecard (kept with the models)
  const can = useCan({ projectId }); const mayAdd = can('shared_rules') || can('models');
  const sp = useSearchParams();
  const router = useRouter();
  const typeFilter = sp.get('type') || '';
  const qc = useQueryClient();
  const [filter, setFilter] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [folderId, setFolderId] = useState<string | null>(null);
  const [foldersOpen, setFoldersOpen] = useState(false);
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

  const { data: rules = [] } = useQuery({
    queryKey: ['rules', projectId, filter],
    queryFn: () => rulesApi.list(projectId),
  });
  // the table asks the server for one page (search, filters and sort run there)
  const RULE_COLS = [{ header: 'Rule', serverKey: 'name' }, { header: 'Type', serverKey: 'type' }, { header: 'Tags', serverKey: 'tags' }, { header: 'Status', serverKey: 'status' }, { header: 'Version', serverKey: 'version', type: 'number' }];
  const listParams = useListParams('rules', RULE_COLS);
  const { data: rulePage, isLoading } = useQuery({ queryKey: ['rules-page', projectId, listParams, typeFilter], queryFn: () => api.get<any>(`/rules?project_id=${projectId}&${listParams}${typeFilter ? `&f.type=${typeFilter}` : ''}`), placeholderData: (p: any) => p });
  const { data: topicsL = [] } = useQuery({ queryKey: ['topics', projectId], queryFn: () => api.get<any[]>(`/platform/topics?project_id=${projectId}`) });
  const { data: projectsL = [] } = useQuery({ queryKey: ['projects'], queryFn: () => api.get<any[]>('/projects') });
  const topicName = (id?: string | null) => (topicsL as any[]).find(t => t.id === id)?.name || null;
  const projectName = (projectsL as any[]).find((p: any) => p.id === projectId)?.name || null;
  const { data: folders = [] } = useQuery({
    queryKey: ['folders', projectId],
    queryFn: () => api.get<any[]>(`/folders?project_id=${projectId}`),
  });

  const inFolder = folderId ? subtreeIds(folders, folderId) : new Set<string>();
  const folderList = flatten(folders);
  const moveTo = async (ruleId: string, to: string) => { await api.post('/folders/move-item', { kind: 'rule', itemId: ruleId, folderId: to || null }); qc.invalidateQueries({ queryKey: ['rules', projectId] }); qc.invalidateQueries({ queryKey: ['folders', projectId] }); };
  const filtered = rules.filter((r: any) =>
    (!search || r.name.toLowerCase().includes(search.toLowerCase()) || r.slug.includes(search.toLowerCase()))
    && (!typeFilter || String(r.type || '').toUpperCase() === typeFilter)
    && (folderId === null || (!!r.folderId && inFolder.has(r.folderId))),
  );

  const stats = {
    published: rules.filter((r: any) => r.status === 'published').length,
    draft:     rules.filter((r: any) => r.status === 'draft').length,
    total:     rules.length,
  };

  return (
    <PageContent>
      <div className="page-head flex items-center gap-3 min-w-0">
        <h1 className="text-[28px] leading-9 text-[#161616]">Rules</h1>
        <span className="text-[13px] text-[#525252] tabular-nums whitespace-nowrap">{stats.total} · {stats.published} published</span>
        <div className="ml-auto flex items-center gap-1 shrink-0">
          <Link href={`/p/${projectId}/templates`} className="h-9 px-3 text-[14px] text-[#161616] hover:bg-[#e8e8e8] flex items-center gap-1.5"><Sparkles className="h-4 w-4" />Templates</Link>
          <Link href={`/p/${projectId}/drd`} className="h-9 px-3 text-[14px] text-[#161616] hover:bg-[#e8e8e8] flex items-center gap-1.5"><Network className="h-4 w-4" />Graph</Link>
          {mayAdd && <button className="h-9 pl-3 pr-4 text-[14px] bg-[#0f62fe] text-white hover:bg-[#0353e9] flex items-center gap-1.5 whitespace-nowrap" onClick={() => setShowCreate(true)}><Plus className="h-4 w-4" />New rule</button>}
        </div>
      </div>

      <GroupedList listKey="rules" tagKind="rule" isLoading={isLoading} server={{ total: rulePage?.total ?? 0, distinct: distinctFrom(`/rules?project_id=${projectId}&${listParams}`) }}
        rows={((rulePage?.items || []) as any[]).map(r => ({ ...r, product: topicName(r.topicId), project: projectName, owner: r.createdBy?.email || r.createdBy?.name || null }))}
        emptyText="No rules"
        emptyCta={mayAdd ? <button className="h-9 pl-3 pr-4 text-[14px] bg-[#0f62fe] text-white inline-flex items-center gap-1.5" onClick={() => setShowCreate(true)}><Plus className="h-4 w-4" />New rule</button> : undefined}
        hrefFor={(r) => `/p/${projectId}/rules/${r.id}`}
        columns={[
          { header: 'Rule', serverKey: 'name', value: (r: any) => r.name, cell: (r: any) => <span className="text-[14px] text-[#161616]">{r.name}</span> },
          { header: 'Type', serverKey: 'type', value: (r: any) => String(r.type || '').toUpperCase(), cell: (r: any) => <span className="text-[14px] text-[#525252] whitespace-nowrap">{kindName(String(r.type || '').toUpperCase())}</span> },
          { header: 'Tags', serverKey: 'tags', value: (r: any) => r.tags, cell: (r: any) => <span className="text-[13px] text-[#525252]">{(r.tags || []).join(', ') || '—'}</span> },
          { header: 'Status', serverKey: 'status', value: (r: any) => r.status, cell: (r: any) => <StatusPill status={r.status} /> },
          { header: 'Version', serverKey: 'version', type: 'number', value: (r: any) => r.version, cell: (r: any) => <span className="font-mono text-xs text-subtle tabular-nums">v{r.version}</span>, align: 'right' },
        ]}
      />

      {showCreate && mayAdd && (
        <NewRuleDialog
          projectId={projectId}
          folderId={folderId}
          onClose={() => setShowCreate(false)}
          onCreated={() => qc.invalidateQueries({ queryKey: ['rules', projectId] })}
        />
      )}
    </PageContent>
  );
}

function TypeChip({ current, value, projectId, tone, children }: {
  current: string; value: string; projectId: string;
  tone?: 'info' | 'mint' | 'accent' | 'warn' | 'danger' | 'subtle';
  children: React.ReactNode;
}) {
  const active = current === value;
  const href = value
    ? `/p/${projectId}/rules?type=${value}`
    : `/p/${projectId}/rules`;
  const toneCls = active
    ? tone === 'info'   ? 'bg-info/15 text-info border-info/40'
    : tone === 'mint'   ? 'bg-mint/15 text-mint border-mint/40'
    : tone === 'accent' ? 'bg-accent/15 text-accent border-accent/40'
    : tone === 'warn'   ? 'bg-warn/15 text-warn border-warn/40'
    : tone === 'danger' ? 'bg-danger/15 text-danger border-danger/40'
    : 'bg-text/10 text-text border-border'
    : 'bg-transparent text-subtle border-border hover:border-text/40';
  return (
    <Link href={href} className={`pill border ${toneCls}`}>{children}</Link>
  );
}
