'use client';
import { PageContent, PageHeader } from '@/components/layout/AppShell';
import { CallsTable } from './CallsTable';

export default function ExecutionsPage() {
  return <PageContent><PageHeader title="All calls" /><CallsTable /></PageContent>;
}
