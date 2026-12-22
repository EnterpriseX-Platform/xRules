'use client';
// The head of an organization settings page: its own name (the same words as its menu item), its tabs and its actions.
// The pages are listed once, in the menu on the left (Admin); there is no second menu here.
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, type ReactNode } from 'react';
import { FrameHead, type FrameHeadProps } from '@/components/ui/frame';
import { settingsPage } from '@/lib/settings-pages';

type Props = Omit<FrameHeadProps, 'title'> & { title?: string; children?: ReactNode; off?: boolean };

function Inner({ title: _org, children, ...head }: Omit<Props, 'off'>) {
  void _org;                                      // older callers pass the organization's name; the head is the page's name
  const page = settingsPage(usePathname() || '', useSearchParams()?.get('tab'));
  return <><FrameHead title={page.title} tabs={page.tabs} tab={page.tab} {...head} />{children}</>;
}

/** Wrap an organization settings page: <OrgTabs primary={…}>page</OrgTabs>. Takes every prop of FrameHead except the title.
 *  off = render the page alone (project-level use of a shared page). */
export function OrgTabs({ off, ...props }: Props) {
  if (off) return <>{props.children}</>;
  return <Suspense><Inner {...props} /></Suspense>;
}
