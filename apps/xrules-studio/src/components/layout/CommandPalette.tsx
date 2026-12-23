'use client';
import { useOneOpen } from '@/lib/one-open';
import { findOnPage, pressOnPage, nextFailing } from '@/components/ui/frame';
import { APPROVE, RUN, SUBMIT } from './press';
import { leave } from '@/lib/leave';
// ⌘K command palette: My work, actions on the open page, and search across products, rules, flows, data and pages.
// Opens via topbar search button or window event 'xrules:open-palette'.
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  Search, FileText, Workflow, FolderKanban, ArrowRight, X,
  Table, Network, BarChart3, Sigma, Code2, BookMarked, Bot, Brain,
  LayoutDashboard, FlaskConical, Sparkles, Database, GitBranch, ScrollText, ListChecks,
} from 'lucide-react';
import { useProject, useAuth } from '@/lib/store';
import { projectsApi, rulesApi, flowsApi } from '@/lib/api';
import { useApps, navOf } from '@/lib/apps';
import { usePerms, useCan } from '@/lib/perms';

type Item = {
  id: string;
  title: string;
  subtitle?: string;
  group: string;
  icon: any;
  href: string;
  run?: () => void;
};

const TYPE_ICON: Record<string, any> = {
  DECISION_TABLE: Table, DECISION_TREE: Network, SCORECARD: BarChart3,
  FORMULA: Sigma, SCRIPT: Code2, LOOKUP: BookMarked, AI_AGENT: Bot, MODEL_CALL: Brain,
};

export function CommandPalette() {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const projectId = useProject((s) => s.currentProjectId);
  // We no longer use [tenant] in URLs — workspace is implicit via auth.
  useAuth((s) => s.user);

  useOneOpen('search', open, () => setOpen(false));

  // ⌘K toggle + custom event
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        setOpen(v => !v);
      }
      if (e.key === 'Escape') setOpen(false);
    };
    const onOpen = () => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('xrules:open-palette', onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('xrules:open-palette', onOpen);
    };
  }, []);

  useEffect(() => {
    if (open) {
      window.dispatchEvent(new Event('xrules:close-assistant'));
      setTimeout(() => inputRef.current?.focus(), 0);
      setQuery(''); setActiveIdx(0);
    }
  }, [open]);

  const { data: projects = [] } = useQuery({
    queryKey: ['projects'],
    queryFn: projectsApi.list,
    enabled: open,
    staleTime: 30_000,
  });
  const { data: rules = [] } = useQuery({
    queryKey: ['rules-palette', projectId],
    queryFn: () => projectId ? rulesApi.list(projectId) : Promise.resolve([]),
    enabled: open && !!projectId,
    staleTime: 30_000,
  });
  const { data: flows = [] } = useQuery({
    queryKey: ['flows-palette', projectId],
    queryFn: () => projectId ? flowsApi.list(projectId) : Promise.resolve([]),
    enabled: open && !!projectId,
    staleTime: 30_000,
  });

  const { data: topics = [] } = useQuery({
    queryKey: ['topics', projectId],
    queryFn: () => projectId ? (import('@/lib/api').then(m => m.api.get<any[]>(`/platform/topics?project_id=${projectId}`))) : Promise.resolve([]),
    enabled: open && !!projectId,
    staleTime: 30_000,
  });
  const perms = usePerms(); const { apps } = useApps(); const can = useCan({ projectId: projectId || undefined });
  const actions: Item[] = [
    { id: 'act-work', title: 'My work', group: 'Actions', icon: ListChecks, href: '/my-work' },
    // act on the page that is open: the same buttons the page shows, found by their label
    { id: 'act-run', title: 'Run tests', group: 'Actions', icon: FlaskConical, href: '', run: () => pressOnPage(RUN) },
    // offered only while the page has the button
    ...(open && findOnPage(SUBMIT) ? [{ id: 'act-submit', title: 'Send for approval', group: 'Actions', icon: ScrollText, href: '', run: () => pressOnPage(SUBMIT) }] : []),
    ...(open && findOnPage(APPROVE, true) ? [{ id: 'act-approve', title: findOnPage(APPROVE, true)!.textContent!.trim(), group: 'Actions', icon: ScrollText, href: '', run: () => pressOnPage(APPROVE, true) }] : []),
    { id: 'act-fail', title: 'Next failing case', group: 'Actions', icon: ArrowRight, href: '', run: () => nextFailing() },
    { id: 'act-inbox', title: 'Next in inbox', group: 'Actions', icon: ScrollText, href: projectId ? `/p/${projectId}/approvals` : '/approvals' },
    ...(projectId && can('products') ? [{ id: 'act-topic', title: 'New product', group: 'Actions', icon: Sparkles, href: `/p/${projectId}/topics?new=1` }] : []),
  ];
  const topicItems: Item[] = (topics as any[]).map((t) => ({ id: `tp-${t.id}`, title: t.name, subtitle: t.goal || undefined, group: 'Products', icon: FolderKanban, href: `/p/${projectId}/topics/${t.id}` }));

  // every page of the person's apps, the same list and the same rights as the menus
  const sections: Item[] = [
    ...apps.flatMap(a => navOf(a, perms).filter(n => !n.project || projectId).map(n => ({ id: `sec-${a.id}-${n.path}`, title: n.label, subtitle: a.name, group: 'Go to', icon: ArrowRight, href: n.project ? `/p/${projectId}/${n.path}` : `/${n.path}` }))),
    { id: 'sec-apps', title: 'Apps', group: 'Go to', icon: LayoutDashboard, href: '/' },
    { id: 'sec-help', title: 'Help', group: 'Go to', icon: BookMarked, href: '/help' },
    { id: 'sec-projects', title: 'Projects', group: 'Go to', icon: FolderKanban, href: '/projects' },
  ];

  // more to find: APIs, data fields, approvals waiting and releases of this project (names, not slugs)
  const { data: specsP = [] } = useQuery({ queryKey: ['specs', projectId], queryFn: () => import('@/lib/api').then(m => m.api.get<any[]>(`/platform/specs?project_id=${projectId}`)), enabled: open && !!projectId, staleTime: 30_000 });
  const { data: vocabP = [] } = useQuery({ queryKey: ['vocab', projectId], queryFn: () => import('@/lib/api').then(m => m.api.get<any[]>(`/platform/vocabulary?project_id=${projectId}`)), enabled: open && !!projectId, staleTime: 30_000 });
  const { data: reviewsP = [] } = useQuery({ queryKey: ['reviews', projectId], queryFn: () => import('@/lib/api').then(m => m.api.get<any[]>(`/platform/reviews?project_id=${projectId}`)), enabled: open && !!projectId, staleTime: 30_000 });
  const { data: releasesP = [] } = useQuery({ queryKey: ['releases', projectId], queryFn: () => import('@/lib/api').then(m => m.api.get<any[]>(`/releases?project_id=${projectId}`)), enabled: open && !!projectId, staleTime: 30_000 });
  const moreItems: Item[] = [
    ...(specsP as any[]).map(x => ({ id: `api-${x.id}`, title: x.name, group: 'APIs', icon: ArrowRight, href: `/p/${projectId}/apis/${x.id}` })),
    ...(vocabP as any[]).slice(0, 500).map(x => ({ id: `w-${x.id}`, title: x.term, subtitle: 'Data field', group: 'Data', icon: Database, href: `/p/${projectId}/vocabulary` })),
    ...(reviewsP as any[]).filter(r => r.status === 'PENDING').map(r => ({ id: `rv-${r.id}`, title: r.title, subtitle: 'Waiting for approval', group: 'Approvals', icon: ScrollText, href: `/p/${projectId}/approvals?review=${r.id}` })),
    ...(releasesP as any[]).map(r => ({ id: `rl-${r.id}`, title: r.name, group: 'Releases', icon: GitBranch, href: `/p/${projectId}/releases?tab=history&changes=${r.id}` })),
  ];
  const projectItems: Item[] = (projects as any[]).map((p) => ({
    id: `prj-${p.id}`, title: p.name, group: 'Projects',
    icon: FolderKanban, href: `/p/${p.id}`,
  }));
  const ruleItems: Item[] = (rules as any[]).map((r) => ({
    id: `rul-${r.id}`, title: r.name, subtitle: r.type.toLowerCase().replace(/_/g, ' ').replace(/^./, (c: string) => c.toUpperCase()),
    group: 'Rules', icon: TYPE_ICON[String(r.type).toUpperCase()] || FileText,
    href: `/p/${projectId}/rules/${r.id}`,
  }));
  const flowItems: Item[] = (flows as any[]).map((f) => ({
    id: `flw-${f.id}`, title: f.name, group: 'Flows',
    icon: Workflow, href: `/p/${projectId}/flows/${f.id}`,
  }));

  // the same name twice in one group (a rule kept in two folders, a topic and its copy) is listed once
  const all = [...actions, ...topicItems, ...sections, ...projectItems, ...ruleItems, ...flowItems, ...moreItems].filter((it, i, xs) => xs.findIndex(o => o.group === it.group && o.title === it.title) === i);
  const q = query.trim().toLowerCase();
  const filtered = q
    ? all.filter(i => i.title.toLowerCase().includes(q) || (i.subtitle || '').toLowerCase().includes(q))
    : all;

  // Group for display
  const groups = new Map<string, Item[]>();
  for (const item of filtered) {
    const arr = groups.get(item.group) || [];
    arr.push(item);
    groups.set(item.group, arr);
  }

  function go(item: Item) {
    setOpen(false);
    if (item.run) { item.run(); return; }
    leave(() => router.push(item.href));
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }                         // marked as used: a dialog under the search stays open
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => Math.min(filtered.length - 1, i + 1)); }
    if (e.key === 'ArrowUp')   { e.preventDefault(); setActiveIdx(i => Math.max(0, i - 1)); }
    if (e.key === 'Enter') {
      e.preventDefault();
      const it = filtered[activeIdx];
      if (it) go(it);
    }
  }

  if (!open) return null;

  let runningIdx = -1;

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-[15vh] px-4">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setOpen(false)} />
      <div className="relative card w-full max-w-xl shadow-2xl flex flex-col overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
          <Search className="h-3.5 w-3.5 text-subtle flex-shrink-0" />
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActiveIdx(0); }}
            onKeyDown={onKeyDown}
            placeholder="Search products, rules, data and pages"
            className="bg-transparent border-0 outline-none flex-1 text-sm py-1"
          />
          <kbd className="font-mono text-[9px] text-subtle bg-surface border border-border rounded px-1.5 py-0.5">esc</kbd>
        </div>
        <div className="max-h-[420px] overflow-y-auto py-2">
          {filtered.length === 0 && (
            <div className="px-4 py-6 text-center text-xs text-subtle">No matches.</div>
          )}
          {Array.from(groups.entries()).map(([group, items]) => (
            <div key={group} className="mb-1">
              <div className="px-3 py-1 label-section text-[9px]">{group}</div>
              {items.map((item) => {
                runningIdx++;
                const Icon = item.icon;
                const active = runningIdx === activeIdx;
                return (
                  <button
                    key={item.id}
                    onClick={() => go(item)}
                    onMouseEnter={() => setActiveIdx(filtered.indexOf(item))}
                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs ${active ? 'bg-accent/10 text-text' : 'hover:bg-muted/40'}`}
                  >
                    <Icon className={`h-3.5 w-3.5 flex-shrink-0 ${active ? 'text-accent' : 'text-subtle'}`} />
                    <span className="font-medium truncate">{item.title}</span>
                    {item.subtitle && (
                      <span className="text-[10px] text-subtle font-mono truncate ml-auto">{item.subtitle}</span>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
        <div className="px-3 py-2 border-t border-border flex items-center justify-between text-[10px] font-mono text-subtle">
          <span>↑↓ navigate · enter select · esc close</span>
          <span>{filtered.length} results</span>
        </div>
      </div>
    </div>
  );
}
