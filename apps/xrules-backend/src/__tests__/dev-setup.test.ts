// npx tsx --test src/__tests__/dev-setup.test.ts
// What a new developer runs works on one database: the one docker-compose.yml opens, with the tables of the backend.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '../../../..'); const read = (f: string) => readFileSync(join(root, f), 'utf8');
test('the address of the database is the port docker-compose opens', () => {
  const port = read('docker-compose.yml').match(/"(?:127\.0\.0\.1:)?(\d+):5432"/)![1];
  for (const f of ['apps/xrules-backend/src/config/env.ts', 'apps/xrules-backend/.env.example']) assert.equal(read(f).match(/@localhost:(\d+)\/xrulesdb/)![1], port, f);
});
test('the db scripts work where the schema is, and call scripts that exist', () => {
  const scripts: Record<string, string> = JSON.parse(read('package.json')).scripts; const db = Object.entries(scripts).filter(([k]) => k.startsWith('db:')); assert.ok(db.length >= 4);
  for (const [k, v] of db) { const dir = v.match(/^cd (\S+) &&/)![1]; assert.ok(existsSync(join(root, dir, 'prisma/schema.prisma')), k); }
  const run = [...read('scripts/setup.sh').matchAll(/^npm run (\S+)/gm)].map(m => m[1]); assert.deepEqual(run, ['db:setup', 'db:seed']); for (const r of run) assert.ok(scripts[r], r);
});
