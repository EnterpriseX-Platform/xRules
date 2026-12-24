// npx tsx --test src/__tests__/secrets.test.ts
// Secrets that stand in this repository are looked for in production: told to an installation that runs, refused only where asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkSecrets, isOpen, isPublished, reportSecrets, secretText } from '../config/secrets.js';

const OWN = 'f3b1c0d29a8e47f6b5d4c3b2a1908f7e6d5c4b3a29180f7e'; const OTHER = '0a9b8c7d6e5f40312233445566778899aabbccddeeff0011';
const good = { NODE_ENV: 'production', JWT_SECRET: OWN, CONNECTION_ENC_KEY: OTHER, DATABASE_URL: 'postgresql://xrules:9f8e7d6c5b4a@postgres:5432/xrulesdb' };
const found = (more: Record<string, string | undefined>) => checkSecrets({ ...good, ...more }).map(f => `${f.name}: ${f.problem}`);

test('good secrets, and any secrets outside production, are not mentioned', () => {
  assert.deepEqual(found({}), []); assert.deepEqual(found({ NODE_ENV: 'development', JWT_SECRET: undefined }), []); assert.deepEqual(found({ NODE_ENV: undefined, JWT_SECRET: 'changeme' }), []);
  assert.deepEqual(found({ JWT_REFRESH_SECRET: OTHER, ADMIN_PASSWORD: 'one of my own' }), []);
});
test('missing, published and short ones are found', () => {
  assert.deepEqual(found({ JWT_SECRET: '' }), ['JWT_SECRET: missing']); assert.deepEqual(found({ CONNECTION_ENC_KEY: undefined }), ['CONNECTION_ENC_KEY: missing']);
  assert.deepEqual(found({ JWT_SECRET: 'too short' }), ['JWT_SECRET: short']); assert.deepEqual(found({ JWT_REFRESH_SECRET: 'xrules-refresh-secret-key-change-in-production' }), ['JWT_REFRESH_SECRET: published']);
  assert.deepEqual(found({ JWT_REFRESH_SECRET: undefined }), []);                             // made from JWT_SECRET
  assert.deepEqual(found({ ADMIN_PASSWORD: 'admin123' }), ['ADMIN_PASSWORD: published']);
  assert.deepEqual(found({ DATABASE_URL: 'postgresql://xrules:xrules_secret@db:5432/x' }), ['the password in DATABASE_URL: published']);
  for (const url of ['postgresql://db:5432/x', 'not an address', undefined]) assert.deepEqual(found({ DATABASE_URL: url }), []);
  assert.ok(isPublished('CHANGE_ME_IN_SECRET_MANAGER') && isPublished('please-change-this-now')); assert.ok(!isPublished(OWN));
});
test('the defaults of the code and of the example files are among the published ones', () => {
  const root = join(__dirname, '../../../..'); const read = (f: string) => readFileSync(join(root, f), 'utf8');
  const texts = [...read('apps/xrules-backend/src/config/env.ts').matchAll(/'(xrules-[a-z]+-secret-key[^']*)'/g), ...read('apps/xrules-backend/src/services/connections.service.ts').matchAll(/CONNECTION_ENC_KEY \|\| '([^']+)'/g),
    ...read('apps/xrules-engine/src/auth/middleware.rs').matchAll(/"(xrules-[a-z]+-secret[^"]*)"/g), ...read('docker-compose.yml').matchAll(/POSTGRES_PASSWORD: (\S+)/g)].map(m => m[1]);
  assert.ok(texts.length >= 6, String(texts.length)); for (const t of texts) assert.ok(isPublished(t), t);
});
test('an installation that runs is told and starts; only XRULES_STRICT_SECRETS stops it, and not for a short one', () => {
  const run = (more: Record<string, string>) => { const lines: string[] = []; return { stop: reportSecrets({ ...good, ...more }, l => lines.push(l)), lines }; };
  const weak = run({ JWT_SECRET: 'your-super-secret-jwt-key-change-in-production' }); assert.equal(weak.stop, false); assert.equal(weak.lines.length, 1);
  assert.match(weak.lines[0], /JWT_SECRET is a value published/); assert.doesNotMatch(weak.lines.join(), /your-super-secret/);
  assert.equal(run({ JWT_SECRET: 'your-super-secret-jwt-key-change-in-production', XRULES_STRICT_SECRETS: 'true' }).stop, true);
  assert.equal(run({ JWT_SECRET: 'short-but-mine', XRULES_STRICT_SECRETS: 'true' }).stop, false); assert.equal(run({ XRULES_STRICT_SECRETS: 'true' }).stop, false);
  assert.deepEqual(run({}).lines, []);
});
test('what is told names the setting and not the value', () => {
  for (const f of checkSecrets({ ...good, JWT_SECRET: 'abc', CONNECTION_ENC_KEY: 'changeme', DATABASE_URL: 'postgresql://x:postgres@h/d' })) { const s = secretText(f); assert.ok(s.startsWith(f.name)); assert.doesNotMatch(s, /abc|changeme|:postgres@/); }
  assert.ok(isOpen({ name: 'x', problem: 'missing' }) && isOpen({ name: 'x', problem: 'published' }) && !isOpen({ name: 'x', problem: 'short' }));
});
test('refresh tokens have a secret of their own also where none is set', async () => {
  process.env.JWT_SECRET = OWN; delete process.env.JWT_REFRESH_SECRET;
  const { env } = await import('../config/env.js');
  assert.equal(env.jwtRefreshSecret, createHmac('sha256', OWN).update('xrules-refresh-token').digest('hex')); assert.notEqual(env.jwtRefreshSecret, env.jwtSecret);
});
