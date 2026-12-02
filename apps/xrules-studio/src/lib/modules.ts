// The product's modules. One entry per module: the project menu section, the backend route prefixes it owns and
// the image/Jenkins COMPONENT it ships in. The menu, the backend module registry and the build docs read this list.
export type ModuleId = 'decisions' | 'data' | 'models' | 'testing' | 'approvals' | 'integration' | 'release' | 'monitor';
export type Audience = 'business' | 'developer';

export interface ModuleItem { path: string; label: string; icon: string; audience?: Audience; perm?: 'integrate' | 'admin' }
export interface ModuleDef { id: ModuleId; label: string; audience: Audience; component: string; api: string[]; items: ModuleItem[] }

export const MODULES: ModuleDef[] = [
  { id: 'decisions', label: 'Products', audience: 'business', component: 'api', api: ['/platform/topics', '/rules', '/platform/library', '/platform/product-settings'], items: [
    { path: 'topics', label: 'Products', icon: 'FolderKanban' },
    { path: 'rules', label: 'Rules', icon: 'FileText', audience: 'developer' },
    { path: 'library', label: 'Shared rules', icon: 'Library' },
    { path: 'scorecards', label: 'Scorecards', icon: 'Layers' },
    { path: 'compare', label: 'Compare products', icon: 'GitCompare' },
    { path: 'product-settings', label: 'Settings', icon: 'Table2' },
  ] },
  { id: 'data', label: 'Data', audience: 'business', component: 'api', api: ['/platform/vocabulary', '/platform/value-sets', '/platform/reasons', '/platform/datasets'], items: [
    { path: 'vocabulary', label: 'Data', icon: 'BookA' },
    { path: 'vocabulary/values', label: 'Lists of values', icon: 'ListTree' },
    { path: 'vocabulary/reasons', label: 'Reasons', icon: 'ListChecks' },
    { path: 'data-sets', label: 'Data sets', icon: 'Layers', audience: 'developer' },
    { path: 'datasets', label: 'Datasets', icon: 'Database', audience: 'developer' },
  ] },
  { id: 'models', label: 'Models', audience: 'developer', component: 'ml', api: ['/models', '/platform/ml', '/adaptive'], items: [
    { path: 'models', label: 'Models', icon: 'Box' },
    { path: 'adaptive', label: 'Adaptive models', icon: 'Activity' },
    { path: 'offers', label: 'Next best offer', icon: 'Rows3' },
  ] },
  // cases live in each rule's and product's Test tab; this is every run of them and each team's go-live status
  { id: 'testing', label: 'Testing', audience: 'business', component: 'api', api: ['/test-suites', '/platform/tests', '/platform/bulk', '/simulations', '/platform/sim-runs'], items: [
    { path: 'test-results', label: 'Test results', icon: 'ListChecks' },
    { path: 'simulations', label: 'Simulations', icon: 'Rows3' },
  ] },
  { id: 'approvals', label: '', audience: 'business', component: 'api', api: [], items: [
    { path: 'approvals', label: 'Approvals', icon: 'BadgeCheck' },
  ] },
  { id: 'integration', label: 'Integration', audience: 'developer', component: 'api', api: ['/platform/specs', '/flows', '/connections', '/platform/triggers', '/api'], items: [
    { path: 'apis', label: 'REST APIs', icon: 'Zap' },
    { path: 'flows?kind=DECISION', label: 'Decision flows', icon: 'Workflow' },
    { path: 'connections', label: 'Connections', icon: 'Database' },
    { path: 'triggers', label: 'Triggers', icon: 'Timer' },
  ] },
  { id: 'release', label: 'Approval', audience: 'business', component: 'api', api: ['/platform/reviews', '/releases', '/environments', '/platform/ops', '/platform/units'], items: [
    { path: 'go-live', label: 'Ready to go live?', icon: 'ListChecks' },
    { path: 'releases', label: 'Releases', icon: 'ScrollText' },
    { path: 'units', label: 'Release units', icon: 'GitBranch', perm: 'admin' },
    { path: 'live-parameters', label: 'Live settings', icon: 'Gauge' },
    { path: 'optimise', label: 'Strategy optimiser', icon: 'Gauge' },
    { path: 'bundles', label: 'Export / Import', icon: 'GitBranch', audience: 'developer' },
    { path: 'environments', label: 'Environments', icon: 'Network', audience: 'developer', perm: 'admin' },
    { path: 'audit-trail', label: 'Audit trail', icon: 'History' },
    { path: 'evidence-pack', label: 'Evidence pack', icon: 'FileText' },
  ] },
  { id: 'monitor', label: 'Monitor', audience: 'business', component: 'api', api: ['/platform/monitor', '/platform/explore', '/executions'], items: [
    { path: 'monitor', label: 'Overview', icon: 'Gauge' },
    { path: 'monitor/traffic', label: 'API traffic', icon: 'Activity' },
    { path: 'monitor/explore', label: 'Explore', icon: 'Search' },
    { path: 'monitor/decisions', label: 'Decisions', icon: 'PieChart' },
    { path: 'monitor/data-health', label: 'Data health', icon: 'HeartPulse' },
    { path: 'monitor/alerts', label: 'Alerts', icon: 'Bell' },
    { path: 'executions', label: 'Executions', icon: 'History' },
    { path: 'why', label: 'Why this result', icon: 'Search' },
    { path: 'bulk', label: 'Bulk runs', icon: 'Rows3', audience: 'developer' },
    { path: 'bench', label: 'Bench', icon: 'Gauge', audience: 'developer' },
  ] },
];

/** Menu for users in a team: each item shows when the team has one of the listed rights in that area ('*' = in any area, 'cap' = a system capability). */
export const TEAM_MENU: { path: string; label: string; icon: string; org?: boolean; need?: [string, string[]][] }[] = [
  { path: '/', label: 'Home', icon: 'LayoutDashboard', org: true },
  { path: 'topics', label: 'Products', icon: 'FolderKanban', need: [['products', ['edit', 'approve']], ['shared_rules', ['edit', 'approve']]] },
  { path: 'vocabulary', label: 'Data', icon: 'BookA', need: [['products', ['edit', 'approve']]] },
  { path: 'models', label: 'Models & scorecards', icon: 'Box', need: [['models', ['edit', 'approve', 'validate']]] },
  { path: 'adaptive', label: 'Adaptive models', icon: 'Activity', need: [['models', ['edit', 'approve']]] },
  { path: 'offers', label: 'Next best offer', icon: 'Rows3', need: [['models', ['edit', 'approve']], ['products', ['edit', 'approve']]] },
  { path: 'test-results', label: 'Test results', icon: 'ListChecks', need: [['models', ['edit', 'approve', 'validate']], ['products', ['edit', 'approve']], ['integration', ['edit']]] },
  { path: 'simulations', label: 'Simulations', icon: 'Rows3', need: [['products', ['edit', 'approve']], ['models', ['edit', 'approve']]] },
  { path: 'apis', label: 'REST APIs', icon: 'Zap', need: [['integration', ['edit', 'approve']]] },
  { path: 'flows?kind=DECISION', label: 'Decision flows', icon: 'Workflow', need: [['integration', ['edit', 'approve']]] },
  { path: 'connections', label: 'Connections', icon: 'Database', need: [['integration', ['edit']]] },
  { path: 'approvals', label: 'Approvals', icon: 'BadgeCheck', need: [['models', ['submit', 'approve', 'validate']], ['products', ['submit', 'approve', 'validate']], ['shared_rules', ['submit', 'approve']], ['integration', ['submit', 'approve']], ['live_params', ['propose', 'approve']], ['audit', ['view']]] },
  { path: 'releases', label: 'Releases', icon: 'ScrollText', need: [['release', ['release']], ['audit', ['view']]] },
  { path: 'environments', label: 'Environments', icon: 'Network', need: [['release', ['release']]] },
  { path: 'live-parameters', label: 'Live settings', icon: 'Gauge', need: [['live_params', ['propose', 'approve']], ['release', ['release']]] },
  { path: 'monitor', label: 'Monitor', icon: 'Gauge', need: [['cap', ['view_monitoring']], ['models', ['edit', 'approve']], ['release', ['release']], ['integration', ['edit']]] },
  { path: 'monitor/decisions', label: 'How decisions are going', icon: 'PieChart', need: [['cap', ['view_monitoring']], ['products', ['edit', 'approve']], ['audit', ['view']]] },
  { path: 'monitor/alerts', label: 'Alerts', icon: 'Bell', need: [['cap', ['view_monitoring']], ['release', ['release']], ['integration', ['edit']]] },
  { path: 'audit-trail', label: 'Audit trail', icon: 'History', need: [['audit', ['view']], ['release', ['release']]] },
  { path: 'evidence-pack', label: 'Evidence pack', icon: 'FileText', need: [['audit', ['view']]] },
];

/** The business view's whole menu: five places, in the nine words (Product, Step, Rule, Data, Reason, Outcome, Setting, Case, Approval). */
export const BUSINESS_MENU: { path: string; label: string; icon: string; org?: boolean }[] = [
  { path: '/', label: 'Home', icon: 'LayoutDashboard', org: true },
  { path: 'topics', label: 'Products', icon: 'FolderKanban' },
  { path: 'vocabulary', label: 'Data', icon: 'BookA' },
  { path: 'approvals', label: 'Approvals', icon: 'BadgeCheck' },
  { path: 'test-results', label: 'Test results', icon: 'ListChecks' },
  { path: 'monitor/decisions', label: 'How decisions are going', icon: 'PieChart' },
  { path: 'monitor/explore', label: 'Decision log', icon: 'Search' },
  { path: 'audit-trail', label: 'Audit trail', icon: 'History' },
];
