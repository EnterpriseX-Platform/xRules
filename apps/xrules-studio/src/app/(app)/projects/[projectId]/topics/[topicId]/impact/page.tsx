'use client';
// "What if" is now Test > Compare: the whole product against its baseline. Old links and bookmarks open it there.
import { useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';

export default function ImpactPage() {
  const { projectId, topicId } = useParams<{ projectId: string; topicId: string }>(); const router = useRouter();
  useEffect(() => { router.replace(`/p/${projectId}/topics/${topicId}?step=cases&compare=baseline`); }, [projectId, topicId, router]);
  return null;
}
