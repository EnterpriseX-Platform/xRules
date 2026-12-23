'use client';
// /projects/{id} (breadcrumb target) opens the project's products, or the first page of it the person's teams may view.
import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { usePerms } from '@/lib/perms';
import { projectHome } from '@/lib/page-view';

export default function ProjectHome() {
  const { projectId } = useParams<{ projectId: string }>(); const router = useRouter(); const perms = usePerms();
  // the role comes with the rights: before that nobody knows what the person may view
  useEffect(() => { if (perms.role) router.replace(projectHome(projectId, perms)); }, [projectId, perms, router]);
  return null;
}
