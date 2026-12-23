'use client';
// Tools: what can be cleaned up in a project, the rules to look at first. Decision tables with rows that repeat the same
// conditions (GET /tools/duplicates/:id, one per table), and rules nothing uses (GET /tools/drd/:projectId).
import { useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useQueries, useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { PageHead, SearchBox, Table, Td } from '@/components/pipeline/ui';
import { Empty, Status } from '@/components/ui/frame';
import { rulesApi, api } from '@/lib/api';
import { kindName } from '@/lib/kinds';

type Duplicates = { totalRows: number; duplicateGroups: { rowIndices: number[] }[] };
type Drd = { nodes: { id: string; name: string; isFlow?: boolean }[]; edges: { fromId: string; toId: string }[] };
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

export default function ToolsPage() {
  const { projectId } = useParams<{ projectId: string }>();
  const [tab, setTab] = useState<'duplicates' | 'dependencies'>('duplicates');
  const [search, setSearch] = useState('');
  const { data: rules = [], isSuccess } = useQuery({ queryKey: ['rules', projectId], queryFn: () => rulesApi.list(projectId) });

  const byName = [...(rules as any[])].sort((a, b) => String(a.name).localeCompare(String(b.name)));
  const hit = (r: any) => !search || `${r.name} ${r.slug}`.toLowerCase().includes(search.toLowerCase());
  const tables = byName.filter(r => String(r.type || '').toUpperCase() === 'DECISION_TABLE');
  const scans = useQueries({ queries: tables.map(r => ({ queryKey: ['duplicates', r.id], queryFn: () => api.get<Duplicates>(`/tools/duplicates/${r.id}`), enabled: tab === 'duplicates', retry: false })) });
  const { data: map, isError: noMap } = useQuery({ queryKey: ['drd', projectId], queryFn: () => api.get<Drd>(`/tools/drd/${projectId}`), enabled: tab === 'dependencies' });

  // the order changes once, when every table is read, not at each answer
  const read = scans.every(q => !q.isLoading);
  const scanned = tables.map((rule, i) => { const groups = scans[i]?.data?.duplicateGroups || []; return { rule, scan: scans[i], groups, extra: groups.reduce((n, g) => n + g.rowIndices.length - 1, 0) }; });
  const dupRows = (read ? [...scanned].sort((a, b) => b.extra - a.extra) : scanned).filter(x => hit(x.rule));

  const names = new Map((map?.nodes || []).map(n => [n.id, n.name]));
  const linked = byName.map(rule => {
    const by = Array.from(new Set((map?.edges || []).filter(e => e.toId === rule.id).map(e => e.fromId))); const flows = by.filter(id => id.startsWith('flow:'));
    const reads = Array.from(new Set((map?.edges || []).filter(e => e.fromId === rule.id).map(e => e.toId)));
    return { rule, flows, by: by.filter(id => !id.startsWith('flow:')), reads, unused: !by.length && !rule.topicId && !rule.library };
  });
  const depRows = (map ? [...linked].sort((a, b) => Number(b.unused) - Number(a.unused)) : linked).filter(x => hit(x.rule));
  const say = (ids: string[]) => ids.map(id => names.get(id)).filter(Boolean).join(', ') || undefined;
  const none = (text: string) => (!isSuccess ? null : <Empty>{search ? 'No rules match the filter' : text}</Empty>);

  return (
    <div className="page-pad">
      <PageHead title="Tools" more={[{ label: 'Speed test', href: `/p/${projectId}/bench` }]}
        tabs={[{ key: 'duplicates', label: 'Duplicate rows' }, { key: 'dependencies', label: 'Where rules are used' }]} tab={tab} onTab={k => setTab(k as typeof tab)} />
      <SearchBox value={search} onChange={setSearch} label="Filter by name" className="mb-4" />
      {tab === 'duplicates' && (
        <Table search={false} head={['Rule', { label: 'Duplicates', width: '40%' }, { label: 'Rows', right: true, width: '90px' }, { label: '', width: '120px' }]}
          empty={dupRows.length ? undefined : none('No decision tables in this project')}>
          {dupRows.map(({ rule, scan, groups, extra }) => (
            <RuleRow key={rule.id} rule={rule} projectId={projectId} act={extra > 0}>
              <Td className="!whitespace-normal py-2">{!scan || scan.isLoading ? <span className="text-[#525252]">Reading</span> : !scan.data ? 'Could not be read' : !extra ? <span className="text-[#525252]">None</span>
                : <><Status tone="attn">{many(extra, 'row repeats', 'rows repeat')} the conditions of another</Status>
                  <span className="block text-[13px] text-[#525252]">{groups.slice(0, 3).map(g => `Rows ${g.rowIndices.map(i => i + 1).join(', ')}`).join(' · ')}{groups.length > 3 ? ` and ${groups.length - 3} more` : ''}</span></>}</Td>
              <Td className="text-right">{scan?.data ? scan.data.totalRows : '—'}</Td>
            </RuleRow>))}
        </Table>
      )}
      {tab === 'dependencies' && (
        <Table search={false} head={['Rule', { label: 'Type', width: '160px' }, { label: 'Used by', width: '34%' }, { label: '', width: '120px' }]}
          empty={depRows.length ? undefined : none('No rules yet')}>
          {depRows.map(({ rule, by, flows, reads, unused }) => (
            <RuleRow key={rule.id} rule={rule} projectId={projectId} act={!!map && unused}>
              <Td>{kindName(rule.type)}</Td>
              <Td className="!whitespace-normal py-2">{!map ? <span className="text-[#525252]">{noMap ? 'Could not be read' : 'Reading'}</span> : <>
                {unused ? <Status tone="attn">No rule or strategy uses it</Status>
                  : <span title={say([...by, ...flows])}>{[by.length > 0 && many(by.length, 'rule'), flows.length > 0 && many(flows.length, 'strategy', 'strategies')].filter(Boolean).join(', ') || (rule.topicId ? 'Its product' : 'Shared rule')}</span>}
                {reads.length > 0 && <span title={say(reads)} className="block text-[13px] text-[#525252]">Uses {many(reads.length, 'rule')}</span>}</>}</Td>
            </RuleRow>))}
        </Table>
      )}
    </div>
  );
}

/** The name opens the rule, for the keyboard; a press anywhere else in the row does the same. A rule to clean has the button too. */
function RuleRow({ rule, projectId, act, children }: { rule: any; projectId: string; act: boolean; children: React.ReactNode }) {
  const router = useRouter(); const href = `/p/${projectId}/rules/${rule.id}`;
  return (
    <tr className="cursor-pointer hover:bg-[#e8e8e8]" onClick={e => { if (!(e.target as HTMLElement).closest('a')) router.push(href); }}>
      <Td className="!whitespace-normal py-2 break-words"><Link href={href} title={rule.slug} className="text-[#0f62fe] hover:underline">{rule.name}</Link></Td>
      {children}
      <Td className="text-right">{act && <Link href={href} aria-label={`Open ${rule.name}`} className="text-[13px] text-[#0f62fe] hover:underline">Open rule</Link>}</Td>
    </tr>
  );
}
