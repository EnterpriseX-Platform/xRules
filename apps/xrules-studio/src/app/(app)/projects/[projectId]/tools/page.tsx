'use client';
// Tools — maintenance utilities: duplicate-row detector + per-rule dependency inspector.
// Wraps backend /tools/duplicates/:id and /tools/dependencies/:id.
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { PageHead, SearchBox, Table, Td } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { rulesApi, api } from '@/lib/api';
import { kindName } from '@/lib/kinds';
import { Pill } from '@/components/ui/Pill';

export default function ToolsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [tab, setTab] = useState<'duplicates' | 'dependencies'>('duplicates');
  const [search, setSearch] = useState('');

  const { data: rules = [] } = useQuery({
    queryKey: ['rules', projectId],
    queryFn: () => rulesApi.list(projectId),
  });

  const filtered = rules.filter((r: any) =>
    !search || r.name.toLowerCase().includes(search.toLowerCase()) || r.slug.includes(search.toLowerCase()),
  );
  const tableRules = filtered.filter((r: any) => String(r.type || '').toUpperCase() === 'DECISION_TABLE');

  return (
    <div className="page-pad">
      <PageHead title="Tools" more={[{ label: 'Speed test', href: `/p/${projectId}/bench` }]}
        tabs={[{ key: 'duplicates', label: 'Duplicate rows', count: tableRules.length }, { key: 'dependencies', label: 'Dependencies', count: filtered.length }]} tab={tab} onTab={k => setTab(k as typeof tab)} />
      <SearchBox value={search} onChange={setSearch} label="Filter by name" className="mb-4" />
      {tab === 'duplicates' && (
        <Table search={false} head={[{ label: 'Rule', width: '60%' }, { label: 'Rows', right: true }, 'Duplicates']}
          empty={tableRules.length ? undefined : <Empty>{search ? 'No rules match the filter' : 'No decision tables in this project'}</Empty>}>
          {tableRules.map((r: any) => <DuplicatesRow key={r.id} rule={r} projectId={projectId} />)}
        </Table>
      )}
      {tab === 'dependencies' && (
        <Table search={false} head={[{ label: 'Rule', width: '50%' }, 'Type', 'Dependencies']}
          empty={filtered.length ? undefined : <Empty>{search ? 'No rules match the filter' : 'No rules yet'}</Empty>}>
          {filtered.map((r: any) => <DependenciesRow key={r.id} rule={r} projectId={projectId} />)}
        </Table>
      )}
    </div>
  );
}

/** The name opens the rule, for the keyboard; a press anywhere else in the row does the same. */
function RuleRow({ rule, projectId, children }: { rule: any; projectId: string; children: React.ReactNode }) {
  const router = useRouter(); const href = `/p/${projectId}/rules/${rule.id}`;
  return (
    <tr className="cursor-pointer hover:bg-[#e8e8e8]" onClick={e => { if (!(e.target as HTMLElement).closest('a')) router.push(href); }}>
      <Td className="max-w-0 truncate"><span title={`${rule.name} · ${rule.slug}`}><Link href={href} className="text-[#0f62fe] hover:underline">{rule.name}</Link> <span className="ml-1 text-[13px] text-[#525252]">{rule.slug}</span></span></Td>
      {children}
    </tr>
  );
}

function DuplicatesRow({ rule, projectId }: { rule: any; projectId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ['duplicates', rule.id],
    queryFn: () => api.get<any>(`/tools/duplicates/${rule.id}`),
  });

  const dupGroups = data?.duplicateGroups || [];
  const totalDups = dupGroups.reduce((s: number, g: any) => s + g.rowIndices.length, 0);

  return (
    <RuleRow rule={rule} projectId={projectId}>
      <Td className="text-right">{isLoading ? '' : data?.totalRows || 0}</Td>
      <Td>{isLoading ? <span className="text-[#525252]">Scanning…</span> : dupGroups.length > 0 ? <Pill tone="danger">{dupGroups.length} groups · {totalDups} dup</Pill> : <Pill tone="ok">Clean</Pill>}</Td>
    </RuleRow>
  );
}

function DependenciesRow({ rule, projectId }: { rule: any; projectId: string }) {
  const { data, isLoading } = useQuery({
    queryKey: ['deps', rule.id],
    queryFn: () => api.get<any>(`/tools/dependencies/${rule.id}`),
  });

  const upCount = data?.upstream?.length || 0;
  const downCount = data?.downstream?.length || 0;
  const flowCount = data?.flows?.length || 0;
  const isolated = !isLoading && upCount === 0 && downCount === 0 && flowCount === 0;

  return (
    <RuleRow rule={rule} projectId={projectId}>
      <Td>{kindName(rule.type)}</Td>
      <Td>{isLoading ? <span className="text-[#525252]">Scanning…</span> : (
        <span className="flex items-center gap-1.5">
          {upCount > 0 && <Pill tone="info">{upCount} ↑</Pill>}
          {downCount > 0 && <Pill tone="mint">{downCount} ↓</Pill>}
          {flowCount > 0 && <Pill tone="warn">{flowCount} flow</Pill>}
          {isolated && <Pill tone="subtle">Isolated</Pill>}
        </span>)}</Td>
    </RuleRow>
  );
}
