// npx tsx --test src/__tests__/connection-tls.test.ts
// A connection with a certificate authority and a client certificate of its own: what is refused when it is saved, HTTPS calls that
// show it, and PostgreSQL connections that check the server or are shown as ones that do not. The certificates are made here, by openssl.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { db, person, reset } from './fakes.js';
import { httpGet, httpRequest, pgOptions } from '../data/connectors.js';
import * as conns from '../services/connections.service.js';
import { safeFetch } from '../utils/safe-fetch.js';
import { pgTls, tlsOf, uncheckedIn, withoutTls, withTls } from '../utils/tls-settings.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xr-tls-')); const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');
const ssl = (...args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
const EC = ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes'];
const signed = (name: string) => { ssl('req', '-new', ...EC, '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', `/CN=${name}`); ssl('x509', '-req', '-in', `${name}.csr`, '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial', '-days', '5', '-out', `${name}.pem`, '-extfile', 'names.txt'); };
let ca = '', cert = '', key = '', locked = ''; let server: https.Server, other: https.Server; let at = '', elsewhere = ''; let seen: string[] = [], strayed = 0;
const listen = (s: https.Server) => new Promise<string>(ok => s.listen(0, '127.0.0.1', () => ok(`https://127.0.0.1:${(s.address() as any).port}`)));

before(async () => {
  fs.writeFileSync(path.join(dir, 'names.txt'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  ssl('req', '-x509', ...EC, '-keyout', 'ca.key', '-out', 'ca.pem', '-days', '5', '-subj', '/CN=Test authority');
  signed('server'); signed('caller'); ssl('pkcs8', '-topk8', '-in', 'caller.key', '-out', 'locked.key', '-passout', 'pass:open sesame', '-v2', 'aes-256-cbc');
  [ca, cert, key, locked] = ['ca.pem', 'caller.pem', 'caller.key', 'locked.key'].map(read);
  const own = { key: read('server.key'), cert: read('server.pem'), ca };
  other = https.createServer(own, (_q, r) => { strayed++; r.end('{}'); }); elsewhere = await listen(other);
  server = https.createServer({ ...own, requestCert: true, rejectUnauthorized: true }, (q, r) => {
    seen.push(String((q.socket as any).getPeerCertificate().subject?.CN));
    if (q.url === '/away') { r.statusCode = 302; r.setHeader('location', `${elsewhere}/x`); r.end(); return; }
    r.setHeader('content-type', 'application/json'); r.end('{"ok":true}');
  }); at = await listen(server);
});
after(() => { for (const s of [server, other]) { s?.closeAllConnections(); s?.close(); } fs.rmSync(dir, { recursive: true, force: true }); });
let arch: any; beforeEach(() => { reset(); arch = person('arch', 'ADMIN'); seen = []; strayed = 0; });

const rc = (cfg: any) => ({ type: 'http', env: 'UAT', cfg, allowedObjects: [], writeTargets: [] }) as any;
test('an HTTPS call over a connection trusts its authority and shows its certificate', async () => {
  const mine = () => ({ baseUrl: at, ca, clientCert: cert, privateKey: key });
  assert.deepEqual(await httpGet(rc(mine()), '/a'), { ok: true }); assert.deepEqual(seen, ['caller']);
  assert.deepEqual(await httpGet(rc({ ...mine(), privateKey: locked, privateKeyPassphrase: 'open sesame' }), '/a'), { ok: true });
  const r = httpRequest(rc(mine()), '/b'); assert.ok(r.tls); assert.equal((await safeFetch(r.url, { headers: r.headers }, { tls: r.tls })).status, 200);
  assert.equal('tls' in httpRequest(rc({ baseUrl: at }), '/b'), false);
  seen = []; await assert.rejects(httpGet(rc({ baseUrl: at }), '/a')); await assert.rejects(httpGet(rc({ baseUrl: at, ca }), '/a')); await assert.rejects(safeFetch(`${at}/a`));
  assert.deepEqual(seen, [], 'neither an unknown authority nor a caller without a certificate gets through, also after a call that had both');
});
test('the certificates go to the address of the connection only', async () => {
  const cfg = { baseUrl: at, ca, clientCert: cert, privateKey: key };
  await assert.rejects(httpGet(rc(cfg), '/away')); await assert.rejects(httpGet(rc(cfg), `${elsewhere}/x`)); assert.equal(strayed, 0);
});
test('one set of certificates is one context, and nothing of a key can be read from it', () => {
  const a = tlsOf({ ca, clientCert: cert, privateKey: key })!; assert.equal(tlsOf({ privateKey: key, clientCert: cert, ca, host: 'x' }), a); assert.notEqual(tlsOf({ ca }), a); assert.equal(tlsOf({ host: 'h' }), undefined);
  assert.doesNotMatch(JSON.stringify(a), /PRIVATE|BEGIN/); assert.throws(() => tlsOf({ clientCert: 'x', privateKey: 'y' }), /cannot be used: enter them again/);
});

// ---------------------------------------------------------------- saving
test('a certificate that cannot work is refused when it is saved, in words that hold nothing of the key', () => {
  const bad = (cfg: any, why: RegExp, now?: number) => assert.throws(() => withTls('http', cfg, {}, now), (e: any) => { assert.equal(e.statusCode, 400); assert.match(e.message, why); assert.doesNotMatch(e.message, /BEGIN|open sesame|OSSL|error:/); return true; });
  bad({ ca: 'hello' }, /^The CA certificate is not a PEM certificate$/); bad({ ca: 5 }, /given as text/);
  bad({ clientCert: cert }, /needs its private key/); bad({ privateKey: key }, /needs its client certificate/); bad({ clientCert: 'x', privateKey: key }, /client certificate is not a PEM/);
  bad({ clientCert: cert, privateKey: 'x' }, /^The private key is not a PEM private key$/); bad({ clientCert: cert, privateKey: read('server.key') }, /does not belong to the client certificate/);
  bad({ clientCert: cert, privateKey: locked }, /needs its passphrase/); bad({ clientCert: cert, privateKey: locked, privateKeyPassphrase: 'no' }, /cannot be opened with this passphrase/);
  bad({ clientCert: cert, privateKey: key }, /^The client certificate ended on \d{4}-\d\d-\d\d$/, Date.now() + 30 * 86_400_000);
  bad({ envs: { UAT: { host: 'h' }, PROD: { ca: 'x' } } }, /^PROD: The CA certificate/);
  withTls('http', { clientCert: cert, privateKey: locked, privateKeyPassphrase: 'open sesame' });
  assert.deepEqual(withTls('oracle', { ca: 'whatever' }), { ca: 'whatever' }, 'another kind of connection has no such settings');
});
test('pasted with other line ends, or as one line, it is the same certificate', () => {
  for (const f of [(s: string) => s.replace(/\n/g, '\r\n'), (s: string) => s.replace(/\n/g, '\\n'), (s: string) => s.trim().replace(/\n/g, ' '), (s: string) => `\n  ${s}\n`])
    assert.deepEqual(withTls('http', { ca: f(ca), clientCert: f(cert), privateKey: f(key) }), { ca: ca.trim(), clientCert: cert.trim(), privateKey: key.trim() });
});
test('what is stored already is not asked for again, and a key goes with its certificate', () => {
  const was = { baseUrl: 'https://a.test', clientCert: cert.trim(), privateKey: key.trim() }; const later = Date.now() + 30 * 86_400_000;
  assert.deepEqual(withTls('http', { ...was, baseUrl: 'https://b.test' }, was, later), { ...was, baseUrl: 'https://b.test' }, 'a certificate that ended does not keep somebody from changing the rest');
  assert.deepEqual(withTls('http', { ...was, clientCert: '' }, was), { baseUrl: 'https://a.test', clientCert: '' });
});

// ---------------------------------------------------------------- PostgreSQL
test('PostgreSQL: a stored connection goes on as it was, a certificate of an authority makes it check', () => {
  assert.equal(pgTls({ host: 'h' }), undefined); assert.deepEqual(pgTls({ host: 'h', ssl: true }), { rejectUnauthorized: false }); assert.deepEqual(pgTls({ host: 'h', ssl: true, verifyCert: true }), { rejectUnauthorized: true });
  const own = pgTls({ host: 'h', ca, clientCert: cert, privateKey: key })!; assert.equal(own.rejectUnauthorized, true); assert.ok(own.secureContext); assert.equal(pgTls({ host: 'h', ca, verifyCert: false })!.rejectUnauthorized, false);
  const url = 'postgres://u:p@h/db?sslmode=no-verify&application_name=x';
  assert.equal((pgOptions({ url }) as any).connectionString, url); assert.equal('ssl' in pgOptions({ url }), false, 'the address says it');
  const o: any = pgOptions({ url, ca }); assert.equal(o.connectionString, 'postgres://u:p@h/db?application_name=x'); assert.equal(o.ssl.rejectUnauthorized, true);
  assert.equal(withoutTls('postgres://h/db?sslmode=require&s%73l=0&uselibpqcompat=true'), 'postgres://h/db'); assert.equal(withoutTls('postgres://h/db'), 'postgres://h/db');
});
test('PostgreSQL: a connection that starts to use TLS checks the server, one that did not check is shown', async () => {
  const cfg = { envs: { UAT: { host: 'h', user: 'u', password: 'p', ssl: true }, PROD: { host: 'h2' } } };
  const made: any = await conns.create({ name: 'New', projectId: 'p1', type: 'postgres', config: cfg }, arch);
  const stored = (id: string) => JSON.parse(conns.decrypt(db('connection').find(c => c.id === id).configEnc)); assert.equal(stored(made.id).envs.UAT.verifyCert, true); assert.equal('verifyCert' in stored(made.id).envs.PROD, false); assert.deepEqual(made.uncheckedTls, []);
  db('connection').push({ id: 'old', projectId: 'p1', slug: 'old', name: 'Old', type: 'POSTGRES', meta: {}, configEnc: conns.encrypt(JSON.stringify(cfg)), createdAt: new Date(), updatedAt: new Date() });
  const old: any = await conns.update('old', { config: { envs: { ...cfg.envs, UAT: { ...cfg.envs.UAT, user: 'u2' } } } }, arch); assert.deepEqual(old.uncheckedTls, ['UAT']); assert.equal('verifyCert' in stored('old').envs.UAT, false, 'saving something else does not break it');
  assert.deepEqual((await conns.update('old', { config: { envs: { UAT: { ...cfg.envs.UAT, verifyCert: true } } } }, arch) as any).uncheckedTls, []);
});
test('PostgreSQL: what an address says about TLS', () => {
  const of = (q: string, o: any = {}) => uncheckedIn('POSTGRES', { url: `postgres://h/db${q}`, ...o }).length === 1;
  assert.deepEqual(['?sslmode=no-verify', '?ssl=no-verify', '?sslmode=require&uselibpqcompat=true'].map(q => of(q)), [true, true, true]); assert.deepEqual(['', '?sslmode=require', '?sslmode=verify-full', '?ssl=true', '?sslmode=disable'].map(q => of(q)), Array(5).fill(false));
  assert.equal(of('?sslmode=no-verify', { ca }), false); assert.deepEqual(uncheckedIn('HTTP', { ssl: true }), []); assert.deepEqual(uncheckedIn('POSTGRES', null), []);
  // files of the server are not opened for an address somebody typed; one that is stored already stays
  for (const k of ['sslcert', 'sslkey', 'sslrootcert', 'ssl%63ert']) { const url = `postgres://h/db?${k}=/etc/hosts`; assert.throws(() => withTls('postgres', { url }), /names certificate files of the server/); assert.deepEqual(withTls('postgres', { url }, { url }), { url }); }
});
test('the key and its passphrase are never sent to the browser', async () => {
  const c: any = await conns.create({ name: 'Bureau', projectId: 'p1', type: 'http', config: { baseUrl: 'https://bureau.test', ca, clientCert: cert, privateKey: locked, privateKeyPassphrase: 'open sesame' } }, arch);
  const seenBy: any = await conns.get(c.id, arch); assert.equal(seenBy.settings.clientCert, cert.trim()); assert.equal(seenBy.settings.privateKey, conns.MASK); assert.doesNotMatch(JSON.stringify([c, seenBy, db('auditLog')]), /PRIVATE|open sesame/);
  await conns.update(c.id, { config: seenBy.settings }, arch); assert.match(conns.decrypt(db('connection').find(x => x.id === c.id).configEnc), /ENCRYPTED PRIVATE KEY/, 'the mask keeps what is stored');
});
