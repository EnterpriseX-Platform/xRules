// npx tsx --test src/__tests__/program-version.test.ts
// Every decision says which program made it, and the evidence tells which programs decided in a period.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { db, reset } from './fakes.js';
import { prisma } from '../config/database.js';
import { keepRow, recordDecision } from '../platform/decision-record.js';
import { collect, toPdf, toXlsx } from '../platform/evidence.js';
import { PROGRAM_VERSION, versionOf } from '../utils/version.js';

for (const k of ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe']) Object.defineProperty(prisma, k, { value: async () => [], configurable: true });   // no database is reached
beforeEach(reset);

test('the version is one short word, and a program without a tag of a build says so', () => {
  assert.equal(versionOf(' v1.20261224.0900 '), 'v1.20261224.0900'); assert.equal(versionOf('a b'), 'a-b'); assert.equal(versionOf('x'.repeat(200))!.length, 64);
  for (const none of [undefined, null, '', '  ']) assert.equal(versionOf(none), null);
  assert.ok(PROGRAM_VERSION); if (!process.env.XRULES_VERSION) assert.match(PROGRAM_VERSION, /-dev$/);
});

test('a decision and a failed one keep the program that made them', async () => {
  await recordDecision({ topicId: 't1', projectId: 'p1', input: {}, ms: 3, output: { outcome: 'Approve' }, trace: [] });
  await recordDecision({ topicId: 't1', projectId: 'p1', input: {}, ms: 3, failed: Object.assign(new Error('no'), { trace: [] }) });
  await keepRow({ id: 'e3', projectId: 'p1', status: 'SUCCESS', input: {} });
  assert.deepEqual(db('execution').map(e => e.programVersion), [PROGRAM_VERSION, PROGRAM_VERSION, PROGRAM_VERSION]);
});

// a writer added later without it would leave rows that say "Not recorded"
test('every place that writes a record of a decision names the program', () => {
  const src = join(__dirname, '..'); const files: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { if (n === '__tests__') continue; const f = join(d, n); if (statSync(f).isDirectory()) walk(f); else if (f.endsWith('.ts')) files.push(f); } };
  walk(src); let writers = 0;
  for (const f of files) {
    const s = readFileSync(f, 'utf8'); const n = (s.match(/\bexecution\.create(Many)?\(/g) || []).length;
    writers += n; assert.ok((s.match(/programVersion: PROGRAM_VERSION/g) || []).length >= n, `${f} writes ${n} records`);
  }
  assert.ok(writers >= 6);
});

test('the evidence lists the programs that decided in the period, oldest first', async () => {
  const executions: any = (prisma as any).execution; const was = executions.groupBy; let where: any;
  const at = (d: string) => new Date(`${d}T00:00:00Z`);
  executions.groupBy = async (a: any) => { where = a.where; return [
    { programVersion: 'v1.2', _count: { _all: 5 }, _min: { createdAt: at('2026-12-10') }, _max: { createdAt: at('2026-12-12') } },
    { programVersion: null, _count: { _all: 2 }, _min: { createdAt: at('2026-12-01') }, _max: { createdAt: at('2026-12-02') } }]; };
  try {
    const pack = await collect('p1', { from: at('2026-12-01'), to: at('2026-12-20') });
    assert.deepEqual(pack.programs.map(p => [p.version, p.decisions, p.first?.slice(0, 10), p.last?.slice(0, 10)]), [['Not recorded', 2, '2026-12-01', '2026-12-02'], ['v1.2', 5, '2026-12-10', '2026-12-12']]);
    assert.ok(where.OR && where.AND && where.createdAt, 'only decisions of this project that callers got, in this period');
    assert.match(toPdf(pack).toString('latin1'), /Program version/); assert.ok((await toXlsx(pack)).length > 0);
  } finally { executions.groupBy = was; }
});

test('the images take the version of the build', () => {
  const root = join(__dirname, '../../../..');
  for (const f of ['deploy/uat/api.Dockerfile', 'deploy/uat/engine.Dockerfile', 'deploy/docker/backend.Dockerfile', 'deploy/docker/engine.Dockerfile']) assert.match(readFileSync(join(root, f), 'utf8'), /ARG XRULES_VERSION=\nENV XRULES_VERSION=\$XRULES_VERSION/, f);
  for (const f of ['deploy/uat/Jenkinsfile', 'deploy/qa/Jenkinsfile']) assert.match(readFileSync(join(root, f), 'utf8'), /--build-arg XRULES_VERSION=/, f);
});
