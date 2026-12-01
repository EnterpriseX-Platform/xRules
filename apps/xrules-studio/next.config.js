/** @type {import('next').NextConfig} */
const nextConfig = {
  // Root in dev; set NEXT_PUBLIC_BASE_PATH at build time to serve under a sub-path (UAT: /xrules).
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || undefined,
  output: 'standalone',
  // monorepo: trace dependencies from the repo root so hoisted node_modules land in the standalone bundle
  experimental: { outputFileTracingRoot: require('path').join(__dirname, '../../') },
  reactStrictMode: true,
  // Every Studio URL starts with the tenant (/{tenant}/p/...). Pages are written without it; these shims add it to
  // links and router calls and hide it from usePathname (src/lib/next-shims, src/lib/tenant-path.ts).
  webpack(config) {
    const path = require('path');
    // first in the list: webpack takes the first matching alias, and Next's own 'next' alias would win otherwise
    config.resolve.alias = {
      'next/link$': path.join(__dirname, 'src/lib/next-shims/link.tsx'),
      'next/navigation$': path.join(__dirname, 'src/lib/next-shims/navigation.ts'),
      ...config.resolve.alias };
    return config;
  },
  // Short URLs. Pages still live under app/(app)/projects/[projectId]; organization-level pages use the
  // internal project names _integration / _all. Old URLs redirect to the new ones.
  async rewrites() {
    const HUB = '/projects/_integration', ALL = '/projects/_all';
    return {
      beforeFiles: [
        { source: '/connections', destination: `${HUB}/integrations/connections` },
        { source: '/apis', destination: `${HUB}/apis` },
        { source: '/apis/:id', destination: `${HUB}/apis/:id` },
        { source: '/apis/:id/ops/:opId', destination: `${HUB}/apis/:id/ops/:opId` },
        { source: '/flows/:flowId', destination: `${HUB}/flows/:flowId` },
        { source: '/triggers', destination: `${HUB}/triggers` },
        { source: '/triggers/events/:id', destination: `${HUB}/event-triggers/:id` },
        { source: '/triggers/:id', destination: `${HUB}/flows/:id` },
        { source: '/data-sets/syncs/:id', destination: `${HUB}/data-flows/:id` },
        { source: '/data-sets', destination: `${HUB}/data-sets` },
        { source: '/data-sets/:id', destination: `${HUB}/data-sets/:id` },
        { source: '/test-results', destination: `${ALL}/test-results` },
        { source: '/approvals', destination: `${ALL}/approvals` },
        { source: '/monitor', destination: `${ALL}/monitor` },
        { source: '/monitor/:sub', destination: `${ALL}/monitor/:sub` },
        { source: '/executions', destination: `${ALL}/executions` },
        { source: '/executions/:id', destination: `${ALL}/executions/:id` },
        { source: '/settings', destination: '/settings/tenant' },
        { source: '/settings/members', destination: '/settings/tenant' },
        { source: '/settings/roles', destination: '/settings/tenant' },
        { source: '/settings/api-keys', destination: `${HUB}/integrations/api-keys` },
        { source: '/settings/webhooks', destination: `${HUB}/integrations/webhooks` },
        { source: '/settings/audit', destination: `${ALL}/audit` },
        { source: '/admin/:tab(orgs|users|settings|tenants|health|operators|audit)', destination: '/admin' },
        { source: '/admin/tenants/:code', destination: '/admin' },
        { source: '/admin/orgs/:orgId', destination: '/admin' },
        { source: '/p/:project/vocabulary/:tab(values|reasons|write|cowork)', destination: '/projects/:project/vocabulary' },
        { source: '/p/:project/topics/:topic/:tab(qualify|amount|choose|steps|tests|simulate|approval)', destination: '/projects/:project/topics/:topic' },
        { source: '/p/:project/rules/:rule/:tab(definition|schemas|tests|simulate|api|versions|settings)', destination: '/projects/:project/rules/:rule?tab=:tab' },
        { source: '/p/:project', destination: '/projects/:project' },
        { source: '/p/:project/:path*', destination: '/projects/:project/:path*' },
      ],
    };
  },
  async redirects() {
    const r = (source, destination) => ({ source, destination, permanent: false });
    return [
      // cases live in each rule's and product's Test tab; every run of them is on Test results
      r('/:p(tests|test-runs|test-suites|simulations)', '/test-results'),
      r('/p/:project/:p(tests|test-runs|test-suites|simulations)', '/p/:project/test-results'),
      r('/projects/:project((?!_)[^/]+)/:p(tests|test-runs|test-suites|simulations)', '/p/:project/test-results'),
      r('/p/:project/rules/:rule/simulate', '/p/:project/rules/:rule/tests'),
      r('/p/:id(_integration|_all)/:path*', '/projects/:id/:path*'),
      r('/projects/_integration/integrations/connections', '/connections'),
      r('/projects/_integration/integrations/api-keys', '/settings/api-keys'),
      r('/projects/_integration/integrations/webhooks', '/settings/webhooks'),
      r('/projects/_integration/:path*', '/:path*'),
      r('/projects/_all/audit', '/settings/audit'),
      r('/projects/_all/:path*', '/:path*'),
      r('/settings/tenant', '/settings'),
      r('/projects/:id((?!_)[^/]+)', '/p/:id'),
      r('/projects/:id((?!_)[^/]+)/:path*', '/p/:id/:path*'),
    ];
  },
  images: {
    remotePatterns: [{ protocol: 'https', hostname: '**' }],
  },
};

module.exports = nextConfig;
