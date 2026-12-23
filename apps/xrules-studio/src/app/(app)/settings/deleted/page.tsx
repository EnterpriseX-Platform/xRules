'use client';
// Organization settings › Deleted items: every deleted project, product, rule, flow and API, with who and when; Restore brings it back.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { PageContent } from '@/components/layout/AppShell';
import { PageHead, Table, Td, Notice, fmtTime } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';
import { toastChanged } from '@/lib/listRemove';

const KIND: Record<string, string> = { project: 'Project', product: 'Product', topic: 'Product', rule: 'Rule', flow: 'Flow', api_spec: 'API' };

export default function DeletedItems() {
  const qc = useQueryClient();
  const { data: rows = [], isFetched, error } = useQuery({ queryKey: ['deleted-items'], queryFn: () => api.get<any[]>('/tenant/deleted'), retry: false });
  const restore = useMutation({ meta: { silent: true }, mutationFn: (r: any) => api.post('/tenant/deleted/restore', { ref: r.ref }),
    onSuccess: (_d, r: any) => { qc.invalidateQueries(); toastChanged(`Restored ${KIND[r.kind] || r.kind} ${r.name}`); } });
  return (
    <PageContent>
      <PageHead title="Deleted items" />
      {(error || restore.error) && <div className="mb-4"><Notice kind="error">{String(((error || restore.error) as any).message)}</Notice></div>}
      <Table head={['Item', 'Deleted by', 'Deleted', 'Kept until', '']} empty={isFetched && !error && !(rows as any[]).length ? <Empty>Nothing deleted</Empty> : null}>
        {(rows as any[]).map(r => (
          <tr key={r.ref}>
            <Td className="max-w-[320px]"><div className="whitespace-normal break-words">{r.name}</div><div className="truncate text-[12px] leading-4 text-[#6f6f6f]" title={r.project || undefined}>{KIND[r.kind] || r.kind}{r.project && r.kind !== 'project' ? ` in ${r.project}` : ''}</div></Td>
            <Td className="max-w-[240px]"><div className="truncate" title={r.deletedBy || undefined}>{r.deletedBy || '—'}</div></Td><Td>{fmtTime(r.deletedAt)}</Td><Td>{fmtTime(new Date(+new Date(r.deletedAt) + 90 * 864e5).toISOString())}</Td>
            <Td className="text-right"><button type="button" aria-label={`Restore ${r.name}`} className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8] disabled:opacity-40" disabled={restore.isPending} onClick={() => restore.mutate(r)}>Restore</button></Td>
          </tr>
        ))}
      </Table>
    </PageContent>
  );
}
