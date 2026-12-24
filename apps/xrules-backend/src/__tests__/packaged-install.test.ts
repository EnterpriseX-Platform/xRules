// npx tsx --test src/__tests__/packaged-install.test.ts
// The files people install from say the same: every part is in each of them, asks for its health where that part answers it, runs
// without root rights, and no secret stands in them. The workflow "Packaged install" runs them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { parse, parseAllDocuments } from 'yaml';
import { isPublished } from '../config/secrets.js';

const root = join(__dirname, '../../../..'); const read = (f: string) => readFileSync(join(root, f), 'utf8');
const files = (dir: string): string[] => readdirSync(join(root, dir), { withFileTypes: true }).flatMap(e => e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`]);
const docs = (f: string): any[] => parseAllDocuments(read(f)).map(d => { assert.deepEqual(d.errors, [], f); return d.toJS(); }).filter(Boolean);

/** Where each part answers its health, and the text of its code that says so. */
const PARTS = [
  { part: 'backend', port: 4000, health: '/health', code: 'apps/xrules-backend/src/index.ts', says: "'/health'" },
  { part: 'studio', port: 3000, health: '/login', code: 'apps/xrules-studio/package.json', says: 'next' },
  { part: 'engine', port: 50051, health: '/api/v1/health', code: 'apps/xrules-engine/src/main.rs', says: '"/health"' },
  { part: 'ml', port: 4600, health: '/health', code: 'apps/xrules-ml/app.py', says: '"/health"' },
  { part: 'identity', port: 4700, health: '/healthz', code: 'apps/xrules-identity/src/server.mjs', says: '/healthz' },
];
const compose = parse(read('docker-compose.production.yml'), { merge: true });

test('every part has an image that is not root and tells its health', () => {
  for (const p of PARTS) {
    assert.ok(read(p.code).includes(p.says), p.code); const image = read(`deploy/docker/${p.part}.Dockerfile`); const last = image.slice(image.lastIndexOf('\nFROM ') + 1);
    assert.match(last, /^USER 10001:10001$/m, p.part); assert.match(last, /^HEALTHCHECK /m, p.part); assert.ok(last.includes(`http://127.0.0.1:${p.port}`) && last.includes(p.health), p.part);
  }
});
test('Compose: every part, only the Studio, the API and identity have a port, and that is on this machine alone', () => {
  assert.deepEqual(Object.keys(compose.services).sort(), ['postgres', 'migrate', ...PARTS.map(p => p.part)].sort());
  for (const [name, s] of Object.entries<any>(compose.services)) {
    for (const port of s.ports || []) assert.match(port, /^\$\{XRULES_BIND:-127\.0\.0\.1\}:/, name);
    assert.equal(!!s.ports, ['backend', 'studio', 'identity'].includes(name), name); if (name !== 'postgres') assert.deepEqual(s.cap_drop, ['ALL'], name);
  }
  assert.deepEqual(compose.services.identity.profiles, ['identity']);
});
test('Compose: one container makes the tables, and the API waits for it', () => {
  const { migrate, backend, identity } = compose.services;
  assert.deepEqual(migrate.command, ['node', 'dist/install/database.js', 'migrate']); assert.equal(migrate.restart, 'no'); assert.equal(migrate.image, backend.image); assert.deepEqual(migrate.environment, backend.environment);
  assert.equal(migrate.container_name, undefined);                              // "compose run" would want the same name for a second container
  for (const s of [backend, identity]) assert.equal(s.depends_on.migrate.condition, 'service_completed_successfully');
});
test('Compose: a secret that is needed stops the start when it is missing, and none has a value here', () => {
  const text = read('docker-compose.production.yml');
  for (const name of ['JWT_SECRET', 'CONNECTION_ENC_KEY', 'POSTGRES_PASSWORD']) { assert.ok(text.includes(`\${${name}:?`), name); assert.ok(!text.includes(`\${${name}:-`), name); }
  for (const [, name, value] of text.matchAll(/\$\{([A-Z_]*(?:SECRET|PASSWORD|KEY|KEYS)):-([^}]*)\}?/g)) assert.ok(value === '' || value.startsWith('${'), name);
});
test('the kind of place never starts with "prod" by itself: that would make the Studio read-only', () => {
  for (const v of [compose.services.backend.environment.XRULES_ENV.replace(/^\$\{XRULES_ENV:-(.*)\}$/, '$1'), parse(read('deploy/helm/xrules/values.yaml')).environment, docs('k8s/base/configmap.yaml')[0].data.XRULES_ENV, /^XRULES_ENV=(.*)$/m.exec(read('.env.example'))?.[1],
    ...['development', 'staging', 'production'].map(o => parse(docs(`k8s/overlays/${o}/kustomization.yaml`)[0].patches[0].patch).data.XRULES_ENV)]) { assert.ok(v); assert.doesNotMatch(v, /^prod/i); }
});
test('the example of the settings holds no secret, and only names Compose knows', () => {
  const env = read('.env.example'); const text = read('docker-compose.production.yml');
  for (const name of ['JWT_SECRET', 'JWT_REFRESH_SECRET', 'CONNECTION_ENC_KEY', 'POSTGRES_PASSWORD', 'ADMIN_PASSWORD']) assert.match(env, new RegExp(`^${name}=$`, 'm'));
  for (const [, name] of env.matchAll(/^#? ?([A-Z][A-Z_]+)=/gm)) assert.ok(text.includes(`\${${name}`), name);
});
test('Compose: every part has one clock, and what the documents name for the API reaches it', () => {
  const env = compose.services.backend.environment;
  for (const v of [env.TZ, env.DISPLAY_TZ, ...['engine', 'ml', 'studio', 'identity'].map(n => compose.services[n].environment.TZ)]) assert.equal(v, '${XRULES_TZ:-UTC}');
  for (const name of ['XRULES_DB_POOL_MAX', 'XRULES_DB_POOL_WAIT_MS', 'XRULES_BACKGROUND', 'XRULES_LOKI_URL']) assert.equal(env[name], `\${${name}:-}`);
});
test('install.sh shows no secret, never makes tables with "db push" and copies the database before an upgrade', () => {
  const s = read('install.sh'); assert.doesNotMatch(s, /prisma (db push|migrate)/);
  assert.doesNotMatch(s, /(note|warn|bold|echo)[^\n]*\$\(env_get [A-Z_]*(SECRET|PASSWORD|KEY)[A-Z_]*\)/); assert.doesNotMatch(s, /\|\s*sed[^\n]*(SECRET|PASSWORD)/);
  const up = s.slice(s.indexOf('upgrade_database() {')); const at = (t: string) => { const i = up.indexOf(t); assert.ok(i > 0, t); return i; };
  assert.ok(at('database.js baseline') < at('compose stop backend') && at('compose stop backend') < at('  back_up ||') && at('  back_up ||') < at('compose up -d; then'));
});
test('no other start makes tables with "db push"', () => {
  for (const f of ['install.sh', 'docker-compose.production.yml', ...files('deploy/docker'), ...files('deploy/helm'), ...files('k8s').filter(f => !f.endsWith('.md'))]) assert.doesNotMatch(read(f), /prisma db push|db:push/, f);
});

const chart = (f: string) => read(`deploy/helm/xrules/templates/${f}`);
test('Helm: every part with its health, the tables made before the API, every value it reads is in values.yaml', () => {
  for (const p of PARTS) {
    const asked = [...chart(`${p.part}.yaml`).matchAll(/httpGet: \{ path: (\S+), port: (\d+) \}/g)].map(m => `${m[2]}${m[1]}`); assert.deepEqual(asked, [`${p.port}${p.health}`, `${p.port}${p.health}`], p.part);
    assert.match(chart(`${p.part}.yaml`), /include "xrules\.pod"/); assert.match(chart(`${p.part}.yaml`), /include "xrules\.container"/);
  }
  assert.match(chart('backend.yaml'), /initContainers:[^]*command: \["node", "dist\/install\/database\.js", "migrate"\][^]*\n      containers:/);
  const values = parse(read('deploy/helm/xrules/values.yaml'));
  for (const f of files('deploy/helm/xrules/templates')) for (const [, path] of read(f).matchAll(/\.Values\.([A-Za-z]+(?:\.[A-Za-z]+)*)/g)) assert.notEqual(path.split('.').reduce((v: any, k) => v?.[k], values), undefined, `${f}: ${path}`);
});
test('Helm: secrets have no value in values.yaml, are kept, and reach a pod out of the Secret only', () => {
  const v = parse(read('deploy/helm/xrules/values.yaml'));
  for (const s of [v.jwt.secret, v.jwt.refreshSecret, v.signingKey, v.encryption.connectionKey, v.postgres.password, v.postgres.externalUrl, v.admin.password, v.sso.clientSecret, v.llm.apiKey, v.llm.openaiKey, v.llm.anthropicKey]) assert.equal(s, '');
  assert.match(chart('secrets.yaml'), /helm\.sh\/resource-policy: keep/); assert.match(chart('secrets.yaml'), /lookup "v1" "Secret"/);
  for (const f of files('deploy/helm/xrules/templates').filter(f => !f.endsWith('secrets.yaml'))) assert.doesNotMatch(read(f), /\.Values\.(jwt\.|signingKey|encryption\.|postgres\.password|postgres\.externalUrl|admin\.password|sso\.clientSecret|llm\.\w*[kK]ey)/, f);
});

const base = files('k8s/base').filter(f => !f.endsWith('kustomization.yaml')).flatMap(docs); const kinds = (kind: string, of = base) => of.filter(d => d.kind === kind);
test('Kubernetes: every part with its health, no root, and every file is in the list', () => {
  const all = [...base, ...docs('k8s/components/identity/identity.yaml')]; const list = docs('k8s/base/kustomization.yaml')[0].resources;
  assert.deepEqual([...list].sort(), files('k8s/base').map(f => f.slice('k8s/base/'.length)).filter(f => f !== 'kustomization.yaml').sort());
  for (const p of PARTS) {
    const d = kinds('Deployment', all).find(x => x.spec.template.spec.containers[0].image === `xrules/${p.part}`); assert.ok(d, p.part); const pod = d.spec.template.spec; const c = pod.containers[0];
    for (const probe of [c.readinessProbe, c.livenessProbe]) assert.deepEqual(probe.httpGet, { path: p.health, port: p.port }); assert.equal(pod.securityContext.runAsNonRoot, true); assert.equal(c.securityContext.allowPrivilegeEscalation, false);
    const service = kinds('Service', all).find(x => x.metadata.name === d.metadata.name); assert.equal(service.spec.ports[0].port, p.port); assert.deepEqual(service.spec.selector, d.spec.selector.matchLabels);
  }
  const api = kinds('Deployment').find(d => d.metadata.name === 'xrules-api'); assert.deepEqual(api.spec.template.spec.initContainers[0].command, ['node', 'dist/install/database.js', 'migrate']);
});
test('Kubernetes: no Secret and no published value in the files; the script makes the names they read', () => {
  const script = read('k8s/create-secret.sh');
  for (const f of files('k8s').filter(f => f.endsWith('.yaml'))) for (const d of docs(f)) {
    assert.notEqual(d.kind, 'Secret', f);
    JSON.stringify(d, (k, v) => { if (typeof v === 'string' && /password|secret|key$/i.test(k)) assert.ok(!isPublished(v), `${f}: ${k}`); if (k === 'secretKeyRef' && v.name !== 'grafana-secrets') assert.ok(script.includes(`line ${v.key} `), `${f}: ${v.key}`); return v; });
  }
  assert.doesNotMatch(read('k8s/monitoring/grafana/configmap.yaml'), /admin_password/);
});
test('Helm and Kubernetes send the same addresses to the same parts', () => {
  const paths = (text: string) => [...text.matchAll(/(?:"path"|path:) "?(\/[^",\s]*|\/_studio[^"]*)"?/g)].map(m => m[1]);
  const helm = new Set(paths(chart('ingress.yaml'))); const plain = [...kinds('Ingress'), ...kinds('Ingress', docs('k8s/components/identity/identity.yaml'))].map(i => i.spec.rules[0].http.paths[0].path);
  assert.equal(plain.length, 5); for (const p of plain) assert.ok(helm.has(p), p);
});
