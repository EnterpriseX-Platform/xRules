// npx tsx --test src/__tests__/connector.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import jwt from 'jsonwebtoken';
import { verify, rolesOf, mapRole, normalize, rolesFromUrl } from '../services/connector.service.js';

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const c = normalize({ issuer: 'https://portal.example/realms/r', jwksUrl: 'https://portal.example/certs', allowedClients: 'gateway', trustGateway: true });
const sign = (p: any, k = privateKey) => jwt.sign({ iss: c.issuer, ...p }, k, { algorithm: 'RS256', expiresIn: '5m', keyid: 'k1' });
const keys = async () => publicKey;

test('token from an allowed client verifies', async () => {
  const cl = await verify(c, sign({ azp: 'gateway', email: 'a@x.org' }), keys);
  assert.equal(cl.email, 'a@x.org');
});
test('refused: other client, other issuer, other key, expired', async () => {
  await assert.rejects(verify(c, sign({ azp: 'someone-else' }), keys));
  await assert.rejects(verify(c, sign({ azp: 'gateway', iss: 'https://evil' }), keys));
  await assert.rejects(verify(c, sign({ azp: 'gateway' }, other.privateKey), keys));
  await assert.rejects(verify(c, jwt.sign({ iss: c.issuer, azp: 'gateway', exp: Math.floor(Date.now() / 1000) - 60 }, privateKey, { algorithm: 'RS256' }), keys));
  await assert.rejects(verify(c, jwt.sign({ iss: c.issuer, azp: 'gateway' }, 'shared', { algorithm: 'HS256' }), keys));
});
test('roles from nested claims, JSON text and objects', () => {
  const claims = { realm_access: { roles: ['offline_access', 'RULE_ADMIN'] }, USERROLE: '[{"roleId":0,"roleName":"DEPT-UNIT"}]', groups: ['/team-a'] };
  assert.deepEqual(rolesOf(claims, ['realm_access.roles', 'USERROLE', 'groups']), ['offline_access', 'RULE_ADMIN', 'DEPT-UNIT', 'team-a']);
});
test('role mapping: first match wins, wildcard, default, refuse', () => {
  const m = normalize({ roleMap: [{ match: 'rule_admin', role: 'admin' }, { match: 'dept-*', role: 'viewer' }] });
  assert.equal(mapRole(m, ['DEPT-UNIT', 'RULE_ADMIN']), 'ADMIN');
  assert.equal(mapRole(m, ['DEPT-UNIT']), 'VIEWER');
  assert.equal(mapRole(m, ['other']), null);
  assert.equal(mapRole({ ...m, defaultRole: 'MEMBER' }, ['other']), 'MEMBER');
  assert.throws(() => normalize({ roleMap: [{ match: 'x', role: 'OWNER' }] }));
  assert.throws(() => normalize({ enabled: true, issuer: 'https://i' }));
});
test('roles from the portal roles address, sent the token', async () => {
  let seen: any;
  const r = await rolesFromUrl({ rolesUrl: 'https://portal.example/me', rolesUrlPaths: ['roles'] }, 'tok', async (_u, h) => { seen = h; return { roles: [{ roleName: 'RULE_ADMIN' }, { roleName: 'X' }] }; });
  assert.deepEqual(r, ['RULE_ADMIN', 'X']);
  assert.equal(seen.Authorization, 'Bearer tok');
  assert.deepEqual(await rolesFromUrl({ rolesUrl: '', rolesUrlPaths: [] }, 'tok'), []);
  assert.throws(() => normalize({ rolesUrl: 'ftp://x' }));
});
