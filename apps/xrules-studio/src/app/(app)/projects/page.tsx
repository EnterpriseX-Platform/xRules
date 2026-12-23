'use client';
import { appLocale } from '@/lib/locale';
import { Modal } from '@/components/pipeline/ui';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { Plus, ChevronRight, FolderKanban } from 'lucide-react';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { projectsApi, api } from '@/lib/api';
import { usePerms } from '@/lib/perms';
import { projectHome } from '@/lib/page-view';

export default function ProjectsPage() {
  const perms = usePerms();
  // tenant prefix removed from URLs
  const qc = useQueryClient();
  const router = useRouter();
  const [showCreate, setShowCreate] = useState(false);

  const { data: projects = [], isLoading } = useQuery({
    queryKey: ['projects'],
    queryFn: projectsApi.list,
  });

  // admins: deleted projects are stamped, not gone; restore them here
  const { data: deleted = [] } = useQuery({ queryKey: ['projects-deleted'], queryFn: () => api.get<any[]>('/projects/_deleted').catch(() => []), retry: false });
  const restore = useMutation({ mutationFn: (id: string) => api.post(`/projects/${id}/restore`, {}), onSuccess: () => { qc.invalidateQueries({ queryKey: ['projects'] }); qc.invalidateQueries({ queryKey: ['projects-deleted'] }); } });

  return (
    <PageContent>
      <PageHeader
        title="Projects"
        stats={isLoading ? undefined : [
          { label: 'Total', value: projects.length },
        ]}
        actions={
          <div className="flex items-center gap-4">
            <Link href="/projects/templates" className="text-[14px] text-[#0f62fe] hover:underline">Start from a template</Link>
            <Link href="/projects/import" className="text-[14px] text-[#0f62fe] hover:underline">Import rules</Link>
            <button className="btn-primary" onClick={() => setShowCreate(true)}>
              <Plus className="h-3.5 w-3.5" />
              New project
            </button>
          </div>
        }
      />

      <div className="card overflow-hidden">
        <table className="w-full">
          <thead className="bg-muted/30 border-b border-border">
            <tr className="text-left">
              <th className="py-3 px-4 label-section">Project</th>
              <th className="py-3 px-4 label-section text-right">Rules</th>
              <th className="py-3 px-4 label-section">Access</th>
              <th className="py-3 px-4 label-section">Your role</th>
              <th className="py-3 px-4 label-section w-12"></th>
            </tr>
          </thead>
          <tbody>
            {!isLoading && projects.length === 0 && (
              <tr><td colSpan={5} className="text-center py-16">
                                <div className="text-sm text-subtle">No projects</div>
              </td></tr>
            )}
            {projects.map((p: any, i: number) => (
              <tr key={p.id} className="border-b border-border/50 hover:bg-muted/30 transition-colors">
                <td className="py-3 px-4">
                  <Link href={projectHome(p.id, perms)} className="flex items-center gap-3 group">
                    <div className="min-w-0">
                      <div className="text-[14px] text-[#0f62fe] group-hover:underline">{p.name}</div>
                      {p.description && <div className="text-xs text-subtle truncate">{p.description}</div>}
                    </div>
                  </Link>
                </td>
                <td className="py-3 px-4 text-right tabular-nums">
                  {p.ruleCount ?? '—'}
                </td>
                <td className="py-3 px-4 text-sm">{p.visibility === 'PRIVATE' ? 'Private' : 'Tenant'}</td>
                <td className="py-3 px-4 text-sm">{p.myRole ? p.myRole[0] + p.myRole.slice(1).toLowerCase() : '—'}</td>
                <td className="py-3 px-4 text-right">
                  <Link href={projectHome(p.id, perms)}>
                    <ChevronRight className="h-4 w-4 text-subtle inline" />
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {showCreate && <CreateProjectDialog onClose={() => setShowCreate(false)} onCreated={(p: any) => { qc.invalidateQueries({ queryKey: ['projects'] }); if (p?.id) router.push(`/p/${p.id}/topics`); }} />}
      {(deleted as any[]).length > 0 && (
        <section className="mt-8">
          <h2 className="text-[16px] text-[#161616] mb-2">Deleted projects</h2>
          <div className="bg-white border border-[#e0e0e0]">
            {(deleted as any[]).map((d: any) => (
              <div key={d.id} className="flex flex-wrap items-center gap-x-6 px-5 py-3 border-b border-[#e0e0e0] last:border-b-0">
                <span className="flex-1 text-[14px] text-[#525252]">{d.name}</span>
                <span className="text-[13px] text-[#525252]">Deleted {new Date(d.deletedAt).toLocaleString(appLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}{d.deletedBy ? ` by ${d.deletedBy}` : ''}</span>
                <button type="button" className="h-8 px-3 text-[14px] text-[#0f62fe] hover:bg-[#e8e8e8]" disabled={restore.isPending} onClick={() => restore.mutate(d.id)}>Restore</button>
              </div>))}
          </div>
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
    <Modal title="New project" onClose={onClose} onSubmit={() => mut.mutate()} submitLabel={mut.isPending ? 'Creating' : 'Create'} submitDisabled={!name.trim() || mut.isPending} error={error}>
      <div>
        <label htmlFor="np-name" className="label-section block mb-1.5">Name</label>
        <input id="np-name" required className="input w-full" value={name} onChange={(e) => setName(e.target.value)} autoFocus />
      </div>
      <div>
        <label htmlFor="np-desc" className="label-section block mb-1.5">Description</label>
        <textarea id="np-desc" className="input w-full h-20 py-2" value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>
    </Modal>
  );
}
