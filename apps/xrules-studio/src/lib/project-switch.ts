// The project menu in the top bar: the same page for another project, or for all of them.
/** Pages that also exist for every project together (next.config.js rewrites them to the _all project). */
const ALL = ['test-results', 'approvals', 'monitor', 'executions'];
/** Second address parts that name a page or a tab; any other second part is one item of the project left behind. */
const PAGES: Record<string, RegExp> = {
  monitor: /^(explore|alerts|decisions|data-health|traffic)$/, vocabulary: /^(values|reasons|segments|write|cowork)$/,
  integrations: /^(api-keys|webhooks|connections|endpoints|api-docs)$/, simulations: /^compare$/,
};
const partsOf = (path: string) => path.split(/[?#]/)[0].split('/').filter(Boolean);

/** Shows every project's rows: /monitor/alerts, /approvals… */
export const isAllProjects = (path: string) => ALL.includes(partsOf(path)[0] || '');

/** Where choosing a project leads (null = all projects). An item of the old project opens the list it belongs to. */
export function pathForProject(path: string, projectId: string | null): string {
  const p = partsOf(path); const rest = p[0] === 'p' ? p.slice(2) : isAllProjects(path) ? p : [];
  const page = [rest[0], ...(rest[1] && PAGES[rest[0]]?.test(rest[1]) ? [rest[1]] : [])].filter(Boolean).join('/');
  if (projectId) return `/p/${projectId}/${page || 'topics'}`;
  return ALL.includes(rest[0]) ? `/${page}` : '/projects';
}
/** Start of a page's address: one project, or all of them (_all has no /p/ address of its own). */
export const pageBase = (projectId: string) => (projectId.startsWith('_') ? '' : `/p/${projectId}`);
