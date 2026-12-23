'use client';
import { appLocale } from '@/lib/locale';
import { Btn, Modal, Notice, PageHead, Table, Td } from '@/components/pipeline/ui';
import { Empty } from '@/components/ui/frame';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { PageContent } from '@/components/layout/AppShell';
import { projectsApi, api } from '@/lib/api';
import { usePerms } from '@/lib/perms';
import { projectHome } from '@/lib/page-view';

export default function ProjectsPage() {
  const perms = usePerms();
  // tenant prefix removed from URLs
  const qc = useQueryClient();
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);

  const { data: projects = [], isLoading, error } = useQuery({
    queryKey: ['projects'],
    queryFn: projectsApi.list,
  });

  // admins: deleted projects are stamped, not gone; restore them here
  const { data: deleted = [] } = useQuery({ queryKey: ['projects-deleted'], queryFn: () => api.get<any[]>('/projects/_deleted').catch(() => []), retry: false });
  const restore = useMutation({ mutationFn: (id: string) => api.post(`/projects/${id}/restore`, {}), onSuccess: () => { qc.invalidateQueries({ queryKey: ['projects'] }); qc.invalidateQueries({ queryKey: ['projects-deleted'] }); } });

  return (
    <PageContent>
      <PageHead title="Projects" primary={<Btn onClick={() => setShowCreate(true)}>New project</Btn>}
        actions={[['/projects/templates', 'Start from a template'], ['/projects/import', 'Import rules']].map(([href, label]) => <Link key={href} href={href} className="h-9 px-3.5 rounded inline-flex items-center text-[13px] text-[#0f62fe] hover:bg-[#e8e8e8] hover:no-underline">{label}</Link>)} />
      {(error || restore.error) && <div className="mb-4"><Notice kind="error">{String(((error || restore.error) as any).message)}</Notice></div>}

      <Table head={['Project', { label: 'Rules', right: true }, 'Access', 'Your role']} empty={isLoading || error || projects.length ? null : <Empty>No projects yet</Empty>}>
        {projects.map((p: any) => (
          <tr key={p.id}>
            <Td className="max-w-[480px]"><Link href={projectHome(p.id, perms)} className="block whitespace-normal break-words text-[#0f62fe] hover:underline">{p.name}</Link>
              {p.description && <div className="text-[12px] text-[#525252] truncate" title={p.description}>{p.description}</div>}</Td>
            <Td className="text-right">{p.ruleCount ?? '—'}</Td>
            <Td>{p.visibility === 'PRIVATE' ? 'Only its members' : 'Whole organization'}</Td>
            <Td>{p.myRole ? p.myRole[0] + p.myRole.slice(1).toLowerCase() : '—'}</Td>
          </tr>
        ))}
      </Table>

      {showCreate && <CreateProjectDialog onClose={() => setShowCreate(false)} onCreated={(p: any) => { qc.invalidateQueries({ queryKey: ['projects'] }); if (p?.id) router.push(`/p/${p.id}/topics`); }} />}
      {(deleted as any[]).length > 0 && (
        <section className="mt-8">
          <h2 className="text-[16px] text-[#161616] mb-2">Deleted projects</h2>
          <Table head={['Project', 'Deleted', '']}>
            {(deleted as any[]).map((d: any) => (
              <tr key={d.id}><Td className="max-w-[480px]"><div className="whitespace-normal break-words">{d.name}</div></Td>
                <Td>{new Date(d.deletedAt).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{d.deletedBy ? ` by ${d.deletedBy}` : ''}</Td>
                <Td className="text-right"><button type="button" aria-label={`Restore ${d.name}`} className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" disabled={restore.isPending} onClick={() => restore.mutate(d.id)}>Restore</button></Td></tr>))}
          </Table>
        </section>
      )}
    </PageContent>
  );
}

function CreateProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (p: any) => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const mut = useMutation({
    mutationFn: () => projectsApi.create({ name, description }),
    onSuccess: (p: any) => { onClose(); onCreated(p); },
    onError: (e: any) => setError(e.message),
  });

  return (
    <Modal title="New project" onClose={onClose} onSubmit={() => mut.mutate()} submitLabel={mut.isPending ? 'Creating' : 'Create project'} submitDisabled={!name.trim() || mut.isPending} error={error}>
      <div>
        <label htmlFor="np-name" className="label-section block mb-1.5">Name</label>
        <input id="np-name" required className="input w-full" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      <div>
        <label htmlFor="np-desc" className="label-section block mb-1.5">What it is for</label>
        <textarea id="np-desc" className="input w-full h-20 py-2" value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
    </Modal>
  );
}
