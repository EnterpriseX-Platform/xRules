// npx tsx --test src/lib/audit-labels.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditLabel, hasAuditLabel } from './audit-labels';

test('actions the server puts together from two parts have their own words', () => {
  // `unit.${why}`, `experiment.request.${action}`, `experiment.${action}.approved`, `gate.${kind}`, `tenant.safety.${name}`, `${kind}.restore`
  const codes = [
    ...['activate', 'rollback', 'auto-rollback', 'canary-complete'].map(x => `unit.${x}`),
    ...['split', 'pause', 'promote', 'rollback'].flatMap(x => [`experiment.request.${x}`, `experiment.${x}.approved`]),
    ...['signoff', 'loadtest', 'drill', 'config'].map(x => `gate.${x}`),
    ...['requireApproval', 'testingMode', 'allowActAs', 'actAsApprovalsCount', 'useTeams'].map(x => `tenant.safety.${x}`),
    ...['project', 'topic', 'rule', 'flow', 'api_spec'].map(x => `${x}.restore`),
  ];
  codes.push('scorecard.create', 'scorecard.version', 'scorecard.approve', 'scorecard.reject', 'case.create', 'case.update', 'suite.create', 'suite.update', 'suite.remove', 'tenant.approval_days', 'tenant.decisions_keep', 'decisions.cleaned', 'decisions.delete', 'tenant.api_key_days', 'tenant.time_zone', 'api_key.create', 'api_key.update', 'api_key.rotate', 'webhook.test', 'webhook.resend', 'case.from_decisions', 'case.clean', 'dataset.from_decisions', 'dataset.clean');
  codes.push(...['webhook', 'dataset', 'project', 'project.member'].flatMap(k => [k === 'project.member' ? `${k}.add` : `${k}.create`, `${k}.update`, k === 'project.member' ? `${k}.remove` : `${k}.delete`]));
  codes.push(...['create', 'update', 'discard', 'remove', 'live', 'end'].map(x => `limit.${x}`));
  codes.push(...['create', 'update', 'delete'].map(x => `segment.${x}`), 'dataset.sample');
  assert.deepEqual(codes.filter(c => !hasAuditLabel(c)), []);
  assert.equal(auditLabel('unit.auto-rollback'), 'Unit rolled back by its checks');
});
test('an action without a label is read as words', () => {
  assert.equal(auditLabel('tenant.safety.newSwitch'), 'Tenant safety new switch'); assert.equal(auditLabel('unit.half-done'), 'Unit half done');
  assert.equal(auditLabel(''), '—'); assert.equal(auditLabel('constructor'), 'Constructor');
});
