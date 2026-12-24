// npx tsx --test src/__tests__/ready-outside.test.ts
// /ready is open to anybody: it says yes or no, never what the database said.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import './fakes.js';
import { prisma } from '../config/database.js';
import routes from '../routes/index.js';

let away = false;
Object.defineProperty(prisma, '$queryRawUnsafe', { value: async () => { if (away) throw new Error("Can't reach database server at `db.internal`:`5432`"); return []; }, configurable: true });

test('/ready says yes or no and nothing of the database', async () => {
  const app = express(); app.use(routes); const web = http.createServer(app); await new Promise<void>(ok => web.listen(0, '127.0.0.1', ok));
  const ask = async () => { const r = await fetch(`http://127.0.0.1:${(web.address() as any).port}/ready`); return { status: r.status, body: await r.json() }; };
  try {
    assert.deepEqual(await ask(), { status: 200, body: { ready: true } });
    away = true; assert.deepEqual(await ask(), { status: 503, body: { ready: false } });
  } finally { web.closeAllConnections(); web.close(); }
});
