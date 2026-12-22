// Sign in with a username or an e-mail and a password, in one step.
process.env.DATABASE_URL ||= 'postgresql://none:none@localhost:1/none';
process.env.JWT_SECRET ||= 'test-secret-test-secret-test-secret';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';

const users = [
  { id: 'u1', email: 'Rin@one.example', disabled: false, password: bcrypt.hashSync('right-password', 4) },
  { id: 'u2', email: 'sam@one.example', disabled: false, password: bcrypt.hashSync('right-password', 4) },
  { id: 'u3', email: 'sam@two.example', disabled: false, password: bcrypt.hashSync('right-password', 4) },
  { id: 'u4', email: 'a_b@one.example', disabled: false, password: null },
  { id: 'u5', email: 'axb@one.example', disabled: false, password: null },
];
async function svc() {
  const { prisma } = await import('../config/database.js');
  Object.defineProperty(prisma, 'user', { configurable: true, value: {
    findFirst: async ({ where }: any) => users.find(u => u.email.toLowerCase() === where.email.equals) || null,
    // like the database: "_" in the typed text stands for any letter
    findMany: async ({ where }: any) => users.filter(u => new RegExp(`^${where.email.startsWith.replace(/_/g, '.')}`, 'i').test(u.email)),
  } });
  return import('../services/auth.service.js');
}
test('a username or an e-mail names one account, in any letter case', async () => {
  const { accountOf } = await svc();
  assert.equal((await accountOf(' RIN@one.example '))?.id, 'u1');
  assert.equal((await accountOf('rin'))?.id, 'u1');
  assert.equal(await accountOf('sam'), null);
  assert.equal((await accountOf('a_b'))?.id, 'u4');
  assert.equal(await accountOf(''), null);
});
test('every refusal says the same', async () => {
  const { login } = await svc();
  for (const [who, pw] of [['rin', 'wrong'], ['nobody', 'x'], ['sam', 'right-password'], ['a_b', 'x']]) await assert.rejects(login(who, pw), { message: 'Username or password is incorrect' });
});
