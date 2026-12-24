// npx tsx --test src/__tests__/engine-health-address.test.ts
// The engine answers its health under /api/v1 only: every file that asks for it uses that address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '../../../..'); const read = (f: string) => readFileSync(join(root, f), 'utf8');
test('the probes of the engine ask an address it has', () => {
  const main = read('apps/xrules-engine/src/main.rs'); assert.match(main, /\.route\("\/health"/); assert.match(main, /\.nest\("\/api\/v1", internal_routes\)/);
  for (const f of ['deploy/helm/xrules/templates/engine.yaml', 'deploy/qa/k8s.yaml', 'deploy/uat/k8s.yaml']) {
    const asked = [...read(f).matchAll(/path: (\S+), port: 50051/g)].map(m => m[1]);
    assert.ok(asked.length, f); for (const p of asked) assert.equal(p, '/api/v1/health', f);
  }
  // the engine listens on IPv4 only, and "localhost" in the image can be the IPv6 address
  assert.match(read('deploy/docker/engine.Dockerfile'), /http:\/\/127\.0\.0\.1:50051\/api\/v1\/health /);
});
