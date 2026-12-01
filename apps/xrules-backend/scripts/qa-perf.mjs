// QA performance helpers, run inside an API pod (kubectl exec … node scripts/qa-perf.mjs <command>).
//   profile <topicId> [rounds]   run the topic's test cases in this process, print ms per decision and the top
//                                CPU functions (self time) from a V8 CPU profile
//   mkkey <specId> <ratePerMin>  create a 1-day API key for that spec; prints ONLY the raw key (pipe it into a secret)
//   spec <specId>                print the API's OpenAPI document
//   rmkey                        delete the keys made by mkkey
import inspector from 'node:inspector';
import { promisify } from 'node:util';
import crypto from 'node:crypto';

const [cmd, a1, a2] = process.argv.slice(2);
const { prisma } = await import('../dist/config/database.js');
const NAME = 'qa-loadtest (temporary)';

if (cmd === 'profile') {
  const { runTopic } = await import('../dist/platform/topic-run.js');
  const cases = await prisma.testCase.findMany({ where: { deletedAt: null, targetType: 'topic', targetId: a1 } });
  const rounds = Number(a2 || 5);
  const run = async (opts) => { const ms = []; for (let r = 0; r < rounds; r++) for (const c of cases) { const t = process.hrtime.bigint(); await runTopic(a1, c.input, opts); ms.push(Number(process.hrtime.bigint() - t) / 1e6); } return ms; };
  const stat = ms => { const s = [...ms].sort((x, y) => x - y); const q = p => s[Math.min(s.length - 1, Math.floor(p * s.length))].toFixed(1); return `n=${s.length} avg=${(s.reduce((x, y) => x + y, 0) / s.length).toFixed(1)} p50=${q(.5)} p95=${q(.95)} p99=${q(.99)} max=${q(1)} ms`; };
  await run({ cacheMs: 60_000 });   // warm up
  console.log(`cases ${cases.length} × ${rounds}`);
  console.log(`no cache (tests / Studio): ${stat(await run({}))}`);
  const s = new inspector.Session(); s.connect(); const post = promisify(s.post.bind(s));
  await post('Profiler.enable'); await post('Profiler.setSamplingInterval', { interval: 200 }); await post('Profiler.start');
  const ms = await run({ cacheMs: 60_000 });
  const { profile } = await post('Profiler.stop');
  console.log(`API path (cached):          ${stat(ms)}`);
  const self = new Map(); const dt = profile.timeDeltas; const byId = new Map(profile.nodes.map(n => [n.id, n]));
  profile.samples.forEach((id, i) => { const n = byId.get(id); const f = n.callFrame; const k = `${f.functionName || '(anon)'} ${String(f.url).replace(/^.*\/(dist|node_modules)\//, '$1/')}:${f.lineNumber + 1}`; self.set(k, (self.get(k) || 0) + (dt[i] || 0)); });
  const total = [...self.values()].reduce((x, y) => x + y, 0);
  console.log('top self time:');
  for (const [k, v] of [...self].sort((x, y) => y[1] - x[1]).slice(0, 30)) console.log(`  ${(v / total * 100).toFixed(1).padStart(5)}%  ${k}`);
} else if (cmd === 'mkkey') {
  const spec = await prisma.apiSpec.findUnique({ where: { id: a1 } });
  const owner = await prisma.workspaceMember.findFirst({ where: { workspaceId: spec.workspaceId, role: { in: ['OWNER', 'ADMIN'] } } });
  const raw = 'xr_live_' + crypto.randomBytes(24).toString('base64url');
  await prisma.apiKey.create({ data: { name: NAME, keyHash: crypto.createHash('sha256').update(raw).digest('hex'), prefix: raw.slice(0, 16) + '...', scopes: ['execute'],
    expiresAt: new Date(Date.now() + 86_400_000), specIds: [a1], rateLimitPerMin: Number(a2 || 6000), systemName: 'loadtest', workspaceId: spec.workspaceId, createdById: owner.userId } });
  process.stdout.write(raw);
} else if (cmd === 'spec') {
  const { openapi } = await import('../dist/services/apispecs.service.js');
  process.stdout.write(JSON.stringify(await openapi(a1)));
} else if (cmd === 'rmkey') {
  const r = await prisma.apiKey.deleteMany({ where: { name: NAME } });
  console.log(`removed ${r.count} temporary key(s)`);
} else { console.error('usage: profile|mkkey|rmkey'); process.exitCode = 2; }
await prisma.$disconnect();
