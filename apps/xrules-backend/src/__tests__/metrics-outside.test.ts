// npx tsx --test src/__tests__/metrics-outside.test.ts
// The figures for monitoring are read inside the cluster; through the public address they do not exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import './fakes.js';
import { prisma } from '../config/database.js';
import routes from '../routes/index.js';

Object.defineProperty(prisma, '$queryRawUnsafe', { value: async () => [], configurable: true });

test('/metrics answers the monitoring in the cluster and nobody behind a proxy', async () => {
  const app = express(); app.use(routes); const web = http.createServer(app); await new Promise<void>(ok => web.listen(0, '127.0.0.1', ok));
  const ask = async (headers: Record<string, string> = {}, path = '/metrics') => { const r = await fetch(`http://127.0.0.1:${(web.address() as any).port}${path}`, { headers }); return { status: r.status, body: await r.text() }; };
  try {
    const inside = await ask(); assert.equal(inside.status, 200); assert.match(inside.body, /xrules_alerts_firing 0/);
    for (const h of [{ 'x-forwarded-for': '203.0.113.7' }, { 'x-forwarded-host': 'xrules.example' }] as Record<string, string>[]) for (const path of ['/metrics', '/METRICS', '/metrics/']) { const r = await ask(h, path); assert.equal(r.status, 404, path); assert.equal(r.body.includes('xrules_'), false); }
  } finally { web.closeAllConnections(); web.close(); }
});
