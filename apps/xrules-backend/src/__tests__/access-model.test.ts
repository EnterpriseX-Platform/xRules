// npx tsx --test src/__tests__/access-model.test.ts
// The access model (custom areas / actions) must not change any can() answer for a tenant with no custom items.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AREAS, ACTIONS, defaultTeams, decide, customAreaFor, submitApproveOverlaps, usage, type Team, type AccessModel } from '../services/access.service.js';

const empty: AccessModel = { labels: {}, areas: [], actions: [], removed: [] };

// can() before the access model (copied from the previous release), without the database
function before(m: { role: string; canApprove?: boolean; canTune?: boolean }, teams: Team[], area: string, action: string, ctx: { product?: string | null } = {}) {
  const byRole = () => {
    const role = m.role;
    if (role === 'OWNER' || role === 'ADMIN') return true;
    if (action === 'view' || action === 'use') return true;
    if (action === 'approve' || action === 'validate') return !!m.canApprove;  // validate (sign-off) follows approve
    if (area === 'live_params') return action === 'propose' && !!m.canTune;
    if (area === 'release') return false;
    if (area === 'integration') return role === 'INTEGRATOR' && (action === 'edit' || action === 'submit');
    if (area === 'audit') return false;
    return (role === 'MEMBER' || role === 'EDITOR' || role === 'INTEGRATOR') && (action === 'edit' || action === 'submit');
  };
  if (!teams.length) return byRole();
  return teams.some(t => ((t.rights as any)[area] || []).includes(action) && (!(area === 'products' || area === 'live_params') || !ctx.product || !t.products.length || t.products.includes(ctx.product)));
}

// the QA tenant's teams (the seven default teams), one of them product-scoped as on QA, and combinations of them
const qa = defaultTeams();
qa[2] = { ...qa[2], products: ['Demo Card'] };
const memberships: Team[][] = [[], ...qa.map(t => [t]), [qa[0], qa[1]], [qa[2], qa[3]], [qa[4], qa[5], qa[6]]];
const roles = [{ role: 'OWNER' }, { role: 'ADMIN' }, { role: 'INTEGRATOR' }, { role: 'MEMBER' }, { role: 'MEMBER', canApprove: true, canTune: true }, { role: 'VIEWER' }, { role: 'EDITOR' }];
const ctxs = [{}, { product: 'Demo Card' }, { product: 'Personal Loan' }, { projectId: 'p1', resourceType: 'rule', resourceId: 'r1', topicId: 't1' }];

test('no custom items: can() answers are identical to before for every QA team, role, area, action', () => {
  let n = 0;
  for (const m of roles) for (const teams of memberships) for (const a of AREAS) for (const x of ACTIONS) for (const c of ctxs) {
    assert.equal(decide(m, teams, empty, a, x, c).allowed, before(m, teams, a, x, c), `${m.role} ${teams.map(t => t.name)} ${a}:${x} ${JSON.stringify(c)}`);
    n++;
  }
  assert.ok(n > 5000);
});

const model: AccessModel = { labels: {}, removed: [],
  areas: [{ key: 'card_products', label: 'Card products', base: 'products', members: { projects: [], products: ['Demo Card'], topics: [], rules: [], flows: [], tags: [] } }],
  actions: [{ key: 'export_pii', label: 'Export PII', capabilities: ['view_inputs'] }] };

test('a resource in a custom area is checked against that area; others keep their built-in area', () => {
  const cp = { ...qa[2], rights: { ...qa[2].rights, card_products: ['view', 'edit', 'export_pii'] } } as Team;
  assert.equal(customAreaFor(model, { product: 'Demo Card' })?.key, 'card_products');
  assert.equal(customAreaFor(model, { product: 'Personal Loan' }), undefined);
  assert.equal(decide({ role: 'MEMBER' }, [cp], model, 'products', 'export_pii' as any, { product: 'Demo Card' }).allowed, true);
  assert.equal(decide({ role: 'MEMBER' }, [qa[3]], model, 'products', 'export_pii' as any, { product: 'Demo Card' }).allowed, false);
  // Policy Approver approves products, but Demo Card now sits in Card products where it has no rights
  assert.equal(decide({ role: 'MEMBER' }, [qa[3]], model, 'products', 'approve', { product: 'Demo Card' }).allowed, false);
  assert.equal(decide({ role: 'MEMBER' }, [qa[3]], model, 'products', 'approve', { product: 'Personal Loan' }).allowed, true);
  // release / live parameters / audit never move into a custom area
  assert.equal(decide({ role: 'MEMBER' }, [qa[5]], model, 'release', 'release', { product: 'Demo Card' }).allowed, true);
  // without teams a custom area falls back to the role on its base area; custom actions are never granted by role
  assert.equal(decide({ role: 'MEMBER' }, [], model, 'products', 'edit', { product: 'Demo Card' }).allowed, true);
  assert.equal(decide({ role: 'MEMBER' }, [], model, 'products', 'export_pii' as any, { product: 'Demo Card' }).allowed, false);
});

test('usage lists teams and members; submit + approve on one area is reported', () => {
  const t = { ...qa[2], rights: { card_products: ['export_pii'], products: ['submit', 'approve'] } } as any;
  const cfg = { enabled: true, teams: [t], model };
  assert.deepEqual(usage(cfg, 'action', 'export_pii'), ['Credit Policy on card_products']);
  assert.ok(usage(cfg, 'area', 'card_products').some(x => x.includes('Demo Card')));
  assert.deepEqual(submitApproveOverlaps([t]), ['Credit Policy can submit and approve in products']);
  assert.deepEqual(submitApproveOverlaps(defaultTeams()), ['Architecture can submit and approve in integration']);
});
