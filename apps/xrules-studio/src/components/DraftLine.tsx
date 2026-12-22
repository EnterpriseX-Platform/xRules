'use client';
import { appLocale } from '@/lib/locale';
// The plain header line every editor shows: what you edit is a draft; what runs is the live version.
// Nothing reaches production until tests → approval → release → promote.
import { useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { useEnvironment } from '@/lib/perms';

/** For screens over many objects (a topic, the library, settings): the draft here and the release live in this environment. */
export function EnvLine({ projectId }: { projectId: string }) {
  const env = useEnvironment();
  const { data: envs = [] } = useQuery({ queryKey: ['environments', projectId], queryFn: () => api.get<any[]>(`/environments?project_id=${projectId}`), enabled: !!projectId, staleTime: 30_000 });
  const here = (envs as any[]).find(e => String(e.slug).toUpperCase() === env.name || (env.production && /^prod/i.test(e.slug)));
  const rel = here?.release;
  // automatic release names (T-<timestamp>) say nothing: name it by its date
  const live = rel ? String(rel.name).replace(/^T-(\d{12,13})\b/, (_: string, ms: string) => `release of ${new Date(Number(ms)).toLocaleDateString(appLocale(), { day: 'numeric', month: 'short', year: 'numeric' })}`) : null;
  if (env.production) return <span>Read-only in production{live ? ` · live is ${live}` : ''}</span>;
  return <span>Draft{live ? ` · live is ${live}` : ' · not released yet'}</span>;
}
