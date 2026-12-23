// npx tsx --test src/lib/api-renew.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map<string, string>(); const g = globalThis as any;
g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
g.window = { location: { pathname: '/demo', search: '', href: '' }, localStorage: g.localStorage, dispatchEvent: () => true };
const calls: string[] = [];
g.fetch = async (url: string, init: any) => {
  const path = String(url).replace(/^https?:\/\/[^/]+/, ''); calls.push(path);
  const json = (status: number, body: any) => ({ ok: status < 400, status, json: async () => body });
  if (path.endsWith('/auth/refresh')) return json(200, { data: { access_token: 'fresh', refresh_token: 'r2' } });
  return init.headers.Authorization === 'Bearer fresh' ? json(200, { success: true, data: { path } }) : json(401, { success: false, error: { message: 'Invalid or expired token' } });
};
const old = () => { store.clear(); calls.length = 0; store.set('xrules_token', 'old'); store.set('xrules-auth', JSON.stringify({ state: { token: 'old', refreshToken: 'r1', user: { email: 'a@demo.example' } } })); };

test('a page opened with an old token renews it once, for the person too, and shows no error', async () => {
  const { api } = await import('./api'); old();
  const all = await Promise.all(['/tenant', '/auth/me', '/auth/sso/settings', '/auth/act-as/users'].map(p => api.get<any>(p)));
  assert.equal(all.length, 4); assert.equal(calls.filter(c => c.endsWith('/auth/refresh')).length, 1);
});
test('a refused sign-in is said as it is and renews nothing', async () => {
  const { api } = await import('./api');
  for (const p of ['/auth/login', '/auth/signup', '/auth/sso/exchange', '/auth/act-as', '/auth/act-as/return']) { old(); await assert.rejects(api.post(p, {}), /Invalid or expired/); assert.deepEqual(calls.filter(c => c.endsWith('/auth/refresh')), []); }
});
