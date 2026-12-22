// NEXT_PUBLIC_BASE_PATH=/xrules npx tsx --test src/lib/tenant-path.test.ts
// The Studio under a sub-path: links are written without it, and one read back from the browser never gets it twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NEXT_PUBLIC_BASE_PATH = '/xrules';
const lib = () => import('./tenant-path');
const T = 'acme';

test('a path that already carries the sub-path loses it (Link and the router add it)', async () => {
  const { withTenant } = await lib();
  assert.equal(withTenant(`/xrules/${T}/settings/api-keys`, T), `/${T}/settings/api-keys`);
  assert.equal(withTenant(`/xrules/${T}/p/c1/data-sets?tab=x`, null), `/${T}/p/c1/data-sets?tab=x`);
  assert.equal(withTenant('/xrules/settings/api-keys', T), `/${T}/settings/api-keys`);
  assert.equal(withTenant('/xrules', T), `/${T}`);
});
test('in-app paths get the tenant once; outside paths are left alone', async () => {
  const { withTenant } = await lib();
  assert.equal(withTenant('/settings/api-keys', T), `/${T}/settings/api-keys`);
  assert.equal(withTenant(`/${T}/settings/api-keys`, T), `/${T}/settings/api-keys`);
  assert.equal(withTenant('/admin/tenants', T), '/admin/tenants');
  assert.equal(withTenant('/xrules-api/health', T), '/xrules-api/health');
  assert.equal(withTenant('https://example.test/xrules/x', T), 'https://example.test/xrules/x');
});
test('Help is a page of the Studio, not an organization called help', async () => {
  const { withTenant, RESERVED_TENANTS } = await lib();
  assert.equal(withTenant('/help', T), `/${T}/help`); assert.ok(RESERVED_TENANTS.includes('help'));
});
test('browserPath is the full address for window.location, with the sub-path once', async () => {
  const { browserPath } = await lib();
  assert.equal(browserPath('/', T), `/xrules/${T}`);
  assert.equal(browserPath(`/${T}/idp`, null), `/xrules/${T}/idp`);
  assert.equal(browserPath(`/xrules/${T}/idp`, null), `/xrules/${T}/idp`);
  assert.equal(browserPath('/admin/tenants', null), '/xrules/admin/tenants');
});
