// After an approval, a release or a promotion: every screen that shows what is live, or what comes next, reads it again.
import type { QueryClient } from '@tanstack/react-query';

/** The first part of each query key that shows what is live, what waits, or the next step. */
const SHOWS_LIVE = new Set([
  'home', 'journey', 'reviews', 'review-gate', 'gate',                                      // what waits, what is next (reviews: the counts too)
  'releases', 'releases-page', 'release-moves', 'environments', 'units', 'unit-releases', 'unit-report',     // releases and where they run
  'topic', 'topics', 'products-page', 'topic-ready', 'live-params', 'limits',                         // products
  'rule', 'rules', 'rules-page', 'rule-versions', 'flow', 'flows', 'flows-all', 'live-version', 'library', 'library-ripple',
  'spec', 'specs', 'apis-page', 'scorecard', 'scorecards', 'models', 'model', 'model-versions', 'experiment', 'experiments',
]);
export const showsLive = (key: readonly unknown[]): boolean => SHOWS_LIVE.has(String(key[0]));

/**
 * Call it when the change is done. Only what is on screen is read at once, the rest when it is opened. `projectId` says
 * where the change was made; it does not narrow the list, because a key may hold the project's short name instead of its id,
 * and the queries of all projects together show the change as well.
 */
export function afterGoLive(qc: QueryClient, projectId?: string): void {
  void projectId; void qc.invalidateQueries({ predicate: q => showsLive(q.queryKey) });
}
