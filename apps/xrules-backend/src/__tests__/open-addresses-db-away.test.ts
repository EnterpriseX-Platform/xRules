// npx tsx --test src/__tests__/open-addresses-db-away.test.ts
// The database does not answer: an open address says so with a 500, and the server goes on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import './fakes.js';
import { prisma } from '../config/database.js';
import { errorHandler } from '../middleware/errorHandler.js';
import routes from '../routes/index.js';

const away = async () => { throw new Error("Can't reach database server at `db.internal`:`5432`"); };
(prisma as any).flow.findMany = away; (prisma as any).queueJob.groupBy = away;

test('a trigger and the monitoring answer 500 without the text of the database, and the server still answers', async () => {
  const app = express(); app.use(express.json()); app.use(routes); app.use(errorHandler);
  const web = http.createServer(app); await new Promise<void>(ok => web.listen(0, '127.0.0.1', ok));
  const ask = async (method: string, path: string) => { const r = await fetch(`http://127.0.0.1:${(web.address() as any).port}${path}`, { method, signal: AbortSignal.timeout(5000) }); return { status: r.status, body: await r.text() }; };
  try {
    for (const [method, path] of [['POST', '/hooks/nightly'], ['GET', '/metrics'], ['POST', '/hooks/nightly']]) {
      const r = await ask(method, path);
      assert.equal(r.status, 500, path); assert.match(r.body, /Internal server error/); assert.equal(r.body.includes('db.internal'), false);
    }
  } finally { web.closeAllConnections(); web.close(); }
});
