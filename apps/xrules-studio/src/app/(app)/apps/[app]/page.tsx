'use client';
// App entry (/{tenant}/studio, /models, /integration, /release, /audit, /admin): opens the app's first page,
// in the project last used. No right to the app → the launcher says so.
import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { useApps, navOf, rememberApp } from '@/lib/apps';
import { usePerms } from '@/lib/perms';
import { useProject } from '@/lib/store';

export default function AppEntry() {
  const { app } = useParams<{ app: string }>();
  const router = useRouter();
  const perms = usePerms();
  const { apps, loading } = useApps();
  const project = useProject(s => s.currentProjectId);
  useEffect(() => {
    if (loading) return;
    const a = apps.find(x => x.id === app);
    if (!a) { router.replace(`/?noaccess=${app}`); return; }
    rememberApp(a.id);
    const first = navOf(a, perms)[0];
    if (!first) { router.replace('/'); return; }
    if (first.project && !project) { router.replace('/projects'); return; }
    router.replace(first.project ? `/p/${project}/${first.path}` : `/${first.path}`);
  }, [loading, apps, app, project]);
  return <div className="page-pad"><div className="h-9 w-64 bg-[#e0e0e0]" /></div>;
}
