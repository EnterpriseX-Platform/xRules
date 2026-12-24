// npx tsx --test src/lib/project-switch.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAllProjects, pageBase, pathForProject } from './project-switch';

test('another project keeps the page', () => {
  assert.equal(pathForProject('/p/a/releases', 'b'), '/p/b/releases'); assert.equal(pathForProject('/p/a/monitor/alerts', 'b'), '/p/b/monitor/alerts');
  assert.equal(pathForProject('/p/a/vocabulary/reasons', 'b'), '/p/b/vocabulary/reasons'); assert.equal(pathForProject('/p/a/vocabulary/segments', 'b'), '/p/b/vocabulary/segments'); assert.equal(pathForProject('/p/a/access', 'b'), '/p/b/access');
});
test('an item of the old project opens the list it belongs to', () => {
  assert.equal(pathForProject('/p/a/rules/r1/tests', 'b'), '/p/b/rules'); assert.equal(pathForProject('/p/a/topics/t1', 'b'), '/p/b/topics');
  assert.equal(pathForProject('/p/a/executions/e1', 'b'), '/p/b/executions'); assert.equal(pathForProject('/p/a/dashboards/d1', 'b'), '/p/b/dashboards');
  assert.equal(pathForProject('/p/a', 'b'), '/p/b/topics');
});
test('all projects keeps the page where there is one for every project', () => {
  assert.equal(pathForProject('/p/a/monitor/decisions', null), '/monitor/decisions'); assert.equal(pathForProject('/p/a/approvals', null), '/approvals');
  assert.equal(pathForProject('/p/a/executions/e1', null), '/executions'); assert.equal(pathForProject('/p/a/releases', null), '/projects');
});
test('from a page of all projects to one project', () => {
  assert.equal(pathForProject('/monitor', 'b'), '/p/b/monitor'); assert.equal(pathForProject('/monitor/explore', 'b'), '/p/b/monitor/explore'); assert.equal(pathForProject('/test-results', 'b'), '/p/b/test-results');
  assert.equal(isAllProjects('/monitor/alerts'), true); assert.equal(isAllProjects('/p/a/monitor'), false); assert.equal(isAllProjects('/connections'), false);
  assert.deepEqual([pageBase('_all'), pageBase('a')], ['', '/p/a']);
});
