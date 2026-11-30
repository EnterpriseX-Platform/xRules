// The product's modules. One entry per module: the project menu section, the backend route prefixes it owns and
// the image/Jenkins COMPONENT it ships in. The menu, the backend module registry and the build docs read this list.
export type ModuleId = 'decisions' | 'data' | 'models' | 'testing' | 'integration' | 'release' | 'monitor';
export type Audience = 'business' | 'developer';

export interface ModuleItem { path: string; label: string; icon: string; audience?: Audience; perm?: 'integrate' | 'admin' }
export interface ModuleDef { id: ModuleId; label: string; audience: Audience; component: string; api: string[]; items: ModuleItem[] }

export const MODULES: ModuleDef[] = [
  { id: 'decisions', label: 'Products', audience: 'business', component: 'api', api: ['/platform/topics', '/rules', '/platform/library', '/platform/product-settings'], items: [
    { path: 'topics', label: 'Products', icon: 'FolderKanban' },
    { path: 'rules', label: 'Rules', icon: 'FileText', audience: 'developer' },
    { path: 'library', label: 'Shared rules', icon: 'Library' },
    { path: 'compare', label: 'Compare products', icon: 'GitCompare' },
    { path: 'product-settings', label: 'Settings', icon: 'Table2' },
  ] },
  { id: 'data', label: 'Data', audience: 'business', component: 'api', api: ['/platform/vocabulary', '/platform/value-sets', '/platform/reasons', '/platform/datasets'], items: [
    { path: 'vocabulary', label: 'Data', icon: 'BookA' },
    { path: 'vocabulary/values', label: 'Lists of values', icon: 'ListTree' },
    { path: 'vocabulary/reasons', label: 'Reasons', icon: 'ListChecks' },
    { path: 'data-sets', label: 'Data sets', icon: 'Layers', audience: 'developer' },
  ] },
  { id: 'models', label: 'Models', audience: 'developer', component: 'ml', api: ['/models', '/platform/ml'], items: [
    { path: 'models', label: 'Models', icon: 'Box' },
  ] },
  { id: 'testing', label: 'Cases', audience: 'business', component: 'api', api: ['/test-suites', '/platform/tests', '/platform/bulk', '/simulations'], items: [
    { path: 'why', label: 'Why this result', icon: 'Search' },
    { path: 'tests', label: 'Case sets', icon: 'FlaskConical' },
    { path: 'test-runs', label: 'Case runs', icon: 'ListChecks' },
    { path: 'bulk', label: 'Bulk runs', icon: 'Rows3', audience: 'developer' },
    { path: 'simulations', label: 'What if', icon: 'GitCompare' },
  ] },
  { id: 'integration', label: 'Integration', audience: 'developer', component: 'api', api: ['/platform/specs', '/flows', '/connections', '/platform/triggers', '/api'], items: [
    { path: 'apis', label: 'REST APIs', icon: 'Zap' },
    { path: 'flows?kind=DECISION', label: 'Decision flows', icon: 'Workflow' },
    { path: 'connections', label: 'Connections', icon: 'Database' },
    { path: 'triggers', label: 'Triggers', icon: 'Timer' },
  ] },
  { id: 'release', label: 'Approval', audience: 'business', component: 'api', api: ['/platform/reviews', '/releases', '/environments', '/platform/ops'], items: [
    { path: 'approvals', label: 'Approvals', icon: 'BadgeCheck' },
    { path: 'releases', label: 'Releases', icon: 'ScrollText' },
    { path: 'live-parameters', label: 'Live settings', icon: 'Gauge' },
    { path: 'bundles', label: 'Export / Import', icon: 'GitBranch', audience: 'developer' },
    { path: 'environments', label: 'Environments', icon: 'Network', audience: 'developer', perm: 'admin' },
    { path: 'audit-trail', label: 'Audit trail', icon: 'History' },
  ] },
  { id: 'monitor', label: 'Monitor', audience: 'business', component: 'api', api: ['/platform/monitor', '/platform/explore', '/executions'], items: [
    { path: 'monitor', label: 'Overview', icon: 'Gauge' },
    { path: 'monitor/traffic', label: 'API traffic', icon: 'Activity' },
    { path: 'monitor/explore', label: 'Explore', icon: 'Search' },
    { path: 'monitor/decisions', label: 'Decisions', icon: 'PieChart' },
    { path: 'monitor/data-health', label: 'Data health', icon: 'HeartPulse' },
    { path: 'monitor/alerts', label: 'Alerts', icon: 'Bell' },
    { path: 'executions', label: 'Executions', icon: 'History' },
  ] },
];

/** The business view's whole menu: five places, in the nine words (Product, Step, Rule, Data, Reason, Outcome, Setting, Case, Approval). */
export const BUSINESS_MENU: { path: string; label: string; icon: string; org?: boolean }[] = [
  { path: '/', label: 'Home', icon: 'LayoutDashboard', org: true },
  { path: 'topics', label: 'Products', icon: 'FolderKanban' },
  { path: 'vocabulary', label: 'Data', icon: 'BookA' },
  { path: 'approvals', label: 'Approvals', icon: 'BadgeCheck' },
  { path: 'monitor/decisions', label: 'How decisions are going', icon: 'PieChart' },
  { path: 'monitor/explore', label: 'Decision log', icon: 'Search' },
  { path: 'audit-trail', label: 'Audit trail', icon: 'History' },
];
