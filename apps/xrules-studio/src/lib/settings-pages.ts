// The name of an organization settings page, by its address: the same words as its menu item (lib/apps.ts, checked in apps.test.ts).
export interface SettingsPage { title: string; tabs?: { key: string; label: string; href: string }[]; tab?: string }
const SAFETY = [{ key: 'approval', label: 'Approval', href: '/settings/safety' }, { key: 'testing', label: 'Testing mode', href: '/settings/testing' }, { key: 'break-glass', label: 'Break-glass', href: '/settings/break-glass' }];
const TITLE: [RegExp, string][] = [
  [/^\/settings\/teams/, 'Teams'], [/^\/settings\/access-model/, 'Areas and actions'], [/^\/settings\/identity/, 'Sign-in'], [/^\/settings\/ai-models/, 'AI models'],
  [/^\/settings\/audit|\/audit$/, 'Executions across projects'],
];
export function settingsPage(path: string, tab?: string | null): SettingsPage {
  const safety = SAFETY.find(t => path.startsWith(t.href));
  if (safety) return { title: 'Safety', tabs: SAFETY, tab: safety.key };
  // ?tab= is the address these two had before they got their own
  if (path.startsWith('/settings/members') || tab === 'Members') return { title: 'People' };
  if (path.startsWith('/settings/roles') || tab === 'Roles') return { title: 'What each role may do' };
  return { title: TITLE.find(([re]) => re.test(path))?.[1] || 'Organization' };
}
