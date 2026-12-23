// Whose right View opens a page: the areas the API asks for what the page is about (services/view). The menus leave out a page
// nobody in the person's teams may view, and the page itself says so when it is opened by its address. A page that is not
// here is open to everyone in the project: data fields, test results, approvals, decision APIs, pages that add things up.
import { seesAny, type Area, type Perms } from './perms';

interface Page { areas: Area[]; what: string; /** the pages under it say it themselves: a run stays open to whoever started it */ listOnly?: boolean }
const RULES: Area[] = ['products', 'shared_rules', 'models'];   // scorecards are rules of the models
const PRODUCTS: Page = { areas: ['products'], what: 'products' };
const MODELS: Page = { areas: ['models'], what: 'models' };
const EVERY_RULE: Page = { areas: RULES, what: 'rules' };
const AUDIT: Page = { areas: ['audit'], what: 'the audit' };
const RELEASES: Page = { areas: ['release'], what: 'releases' };
const CONNECTIONS: Page = { areas: ['integration'], what: 'connections' };
const TRIGGERS: Page = { areas: ['integration', 'data'], what: 'triggers' };
const DATASETS: Page = { areas: ['data', 'models'], what: 'data sets' };
const SETTINGS: Page = { areas: ['products', 'live_params'], what: 'the settings of products' };
const PAGES: Record<string, Page> = {
  topics: PRODUCTS, compare: PRODUCTS, why: PRODUCTS, optimise: PRODUCTS, simulations: { ...PRODUCTS, what: 'simulations', listOnly: true },
  rules: EVERY_RULE, library: EVERY_RULE, drd: EVERY_RULE, tools: EVERY_RULE,
  'product-settings': SETTINGS, 'live-parameters': SETTINGS,
  models: MODELS, adaptive: MODELS, offers: { ...MODELS, what: 'offers' }, scorecards: { ...MODELS, what: 'scorecards' },
  'data-sets': DATASETS, datasets: DATASETS,
  flows: { areas: ['integration', 'products', 'data'], what: 'flows' }, 'data-flows': { areas: ['integration', 'data'], what: 'data flows' }, jobs: { areas: ['integration', 'data', 'products'], what: 'jobs' },
  connections: CONNECTIONS, 'integrations/connections': CONNECTIONS, triggers: TRIGGERS, 'event-triggers': TRIGGERS,
  releases: RELEASES, environments: RELEASES,
  'monitor/decisions': { areas: ['products'], what: 'the decisions of products' }, 'monitor/explore': { areas: ['products'], what: 'the decisions of products' },
  'monitor/traffic': { areas: ['integration', 'products', 'release'], what: 'the traffic' }, 'monitor/data-health': { areas: ['data', 'models', 'integration'], what: 'data sets and connections' },
  'audit-trail': AUDIT, 'evidence-pack': AUDIT,
};

function pageOf(path: string): Page | undefined {
  const [a, b, c] = path.split(/[?#]/)[0].replace(/^\/?p\/[^/]+(?=\/|$)/, '').split('/').filter(Boolean);
  const two = PAGES[`${a}/${b}`]; if (two) return two;
  const one = PAGES[a]; return one?.listOnly && (b || c) ? undefined : one;
}
/** The areas whose View opens the page at this address or menu path; undefined = open to everyone. */
export const pageAreas = (path: string): Area[] | undefined => pageOf(path)?.areas;
/** Where a project opens: its products, else the first page of it that the person's teams may view. The data fields are open to everyone. */
export const projectHome = (projectId: string, perms: Perms): string => `/p/${projectId}/${['topics', 'rules', 'scorecards', 'data-sets', 'flows', 'releases', 'live-parameters', 'audit-trail'].find(p => !closedPage(p, perms)) || 'vocabulary'}`;
/** What to say in place of the page when none of the person's teams may view it; null = show the page. */
export function closedPage(path: string, perms: Perms): string | null {
  const page = pageOf(path);
  return page && !seesAny(perms, page.areas) ? `Your team cannot view ${page.what}` : null;
}
