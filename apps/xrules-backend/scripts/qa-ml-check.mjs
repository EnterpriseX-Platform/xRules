// Models end to end against a running API: data set → preparation → training → publish → prediction with an API key.
//   local: XR_EMAIL=… XR_PASSWORD=… node scripts/qa-ml-check.mjs http://localhost:4000
//   QA:    run by Jenkins (ML_CHECK) inside an API pod, with the deployment's own first admin account
// Works in a temporary private project; its models, data sets, keys and the project are removed at the end. About a minute.
const BASE = process.argv[2] || `http://localhost:${process.env.PORT || 4000}`;
const EMAIL = process.env.XR_EMAIL || process.env.ADMIN_EMAIL, PASSWORD = process.env.XR_PASSWORD || process.env.ADMIN_PASSWORD;
const T0 = Date.now();
let token = '', tenant = '', fails = 0;
const undo = [];
async function call(method, path, body, headers = {}) {
  const r = await fetch(BASE + path, { method, headers: { 'Content-Type': 'application/json', ...(token && !headers['X-API-Key'] ? { Authorization: `Bearer ${token}`, ...(tenant && { 'X-Tenant': tenant }) } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, data: j?.data, error: j?.error, body: j, text, headers: r.headers };
}
const check = (name, ok, got) => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` — ${JSON.stringify(got)?.slice(0, 500)}`}`); };
const anon = (path, body, headers = {}) => { const t = token; token = ''; return call('POST', path, body, headers).finally(() => { token = t; }); };

async function main() {
  const li = await call('POST', '/auth/login', { email: EMAIL, password: PASSWORD });
  token = li.data?.access_token; if (!token) throw new Error(`Sign-in failed (${li.status})`);
  tenant = (await call('GET', '/workspaces')).data?.[0]?.slug || '';
  const stamp = Date.now().toString(36);
  const P = (await call('POST', '/projects', { name: `ml-check ${stamp}`, visibility: 'PRIVATE' })).data;
  undo.push(() => call('DELETE', `/projects/${P.id}`));

  // 300 rows like a budget file: some quantities missing, three extreme amounts, an id column, Thai text
  let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const kinds = { 'บุคลากร': 15000, 'ครุภัณฑ์': 40000, 'สิ่งก่อสร้าง': 90000 };
  const lines = ['item_id,category,qty,amount,readiness,ok'];
  for (let i = 0; i < 300; i++) {
    const c = Object.keys(kinds)[Math.floor(rnd() * 3)], q = 1 + Math.floor(rnd() * 59);
    lines.push([`T${i}`, c, i % 25 === 3 ? '' : q, Math.round(q * kinds[c] * (0.8 + rnd() * 0.4) * ([5, 90, 170].includes(i) ? 60 : 1)), (q / 15 + rnd() * 0.3).toFixed(2), q > 25 ? 'yes' : 'no'].join(','));
  }
  const up = (await call('POST', '/data/datasets/upload', { projectId: P.id, name: `ml-check ${stamp}`, fileName: 'rows.csv', contentBase64: Buffer.from(lines.join('\n')).toString('base64') })).data;
  undo.push(() => call('DELETE', `/datasets/${up.id}`));
  // two Applies: the model has to take both
  await call('POST', `/data/datasets/${up.id}/prepare`, { steps: [{ op: 'fillna', columns: ['qty'], method: 'median' }, { op: 'derive', name: 'unit_cost', expr: 'amount / qty' }] });
  const ap = await call('POST', `/data/datasets/${up.id}/prepare`, { steps: [{ op: 'outliers', columns: ['amount'], method: 'zscore', action: 'remove' }, { op: 'drop', columns: ['item_id'] }] });
  check('prepare applied', ap.status === 200 && ap.data.rows < 300, ap);

  // 2185 a, b — the project's own data sets with the shared ones
  const list = (await call('GET', `/data/datasets?project_id=${P.id}&shared=1`)).data;
  const own = list.find(d => d.id === up.id);
  check('own data set is listed for training, named by its project', own && !own.shared && own.projectName === P.name && list.every(d => d.projectId === P.id || d.shared), own);
  const page = (await call('GET', `/data/datasets?project_id=${P.id}`)).data;
  check('project list has only its own', page.length === 1 && page[0].shared === false, page);
  const prep = (await call('GET', `/data/datasets/${up.id}/preparation`)).data;
  check('preparation of both applies is joined', prep.steps.map(s => s.op).join() === 'fillna,derive,outliers,drop' && prep.complete, prep);

  const M = (await call('POST', '/models', { projectId: P.id, project_id: P.id, name: `ml-check ${stamp}`, type: 'ML' })).data;
  undo.push(() => call('DELETE', `/models/${M.id}`));
  const good = { datasetId: up.id, algorithm: 'random_forest', target: 'ok', features: ['qty', 'unit_cost', 'category'], params: { n_estimators: 40, max_depth: 6 }, scaler: 'standard', testSize: 0.2 };

  // 2186 a — wrong settings are refused before a version exists, for every parameter of every algorithm
  const cat = (await call('GET', '/models/ml/catalogue')).data;
  const wrong = [];
  for (const a of cat.algorithms) for (const [k, spec] of Object.entries(a.params)) for (const v of ['abc', -3, ...(spec.type === 'int' ? [2.5] : [])])
    wrong.push([{ algorithm: a.id, params: { [k]: v }, target: a.task === 'clustering' ? null : 'ok' }, `params.${k}`]);
  wrong.push([{ testSize: 0.9 }, 'testSize'], [{ testSize: 'x' }, 'testSize'], [{ search: { type: 'grid', params: { max_depth: [3, 'abc'] } } }, 'search.max_depth'],
    [{ search: { type: 'random', params: { max_depth: [3, 4] }, iterations: 0 } }, 'search.iterations'], [{ target: 'amount' }, 'features']);
  const res = await Promise.all(wrong.map(([o]) => call('POST', `/models/${M.id}/train`, { ...good, ...o })));
  const miss = wrong.filter(([, f], i) => res[i].status !== 400 || !res[i].error?.details?.some(d => d.field === f));
  check(`${wrong.length} wrong settings refused on their own field`, !miss.length, miss);
  check('no version was made', (await call('GET', `/models/${M.id}/versions`)).data.length === 0);

  // 2186 b, 2185 c — grid and random search, preparation in the version
  const wait = async id => { for (;;) { const v = (await call('GET', `/models/versions/${id}`)).data; if (v.status !== 'training') return v; if (Date.now() - T0 > 170_000) throw new Error('Training did not finish'); await new Promise(r => setTimeout(r, 700)); } };
  const started = [];
  for (const search of [{ type: 'random', params: { max_depth: [2, 3, 4, 5, 6, 8], n_estimators: [20, 30, 40] }, iterations: 4 }, { type: 'grid', params: { max_depth: [3, 6] } }]) started.push(await call('POST', `/models/${M.id}/train`, { ...good, search }));
  check('training started', started.every(s => s.status === 201), started);
  const [v1, v2] = await Promise.all(started.map(s => wait(s.data.id)));
  check('random search: chosen rounds, reported as random', v1.status === 'ready' && v1.report.search.type === 'random' && v1.report.search.tried === 4, v1.error || v1.report?.search);
  check('grid search: every combination', v2.status === 'ready' && v2.report.search.type === 'grid' && v2.report.search.tried === 2, v2.error || v2.report?.search);
  check('raw inputs, not the calculated column', v1.report.inputs.map(i => i.name).join() === 'qty,amount,category', v1.report.inputs);
  check('outlier rows left out of training only', v1.report.rows === 300 && v1.report.split.test === 60 && v1.report.split.train + v1.report.removedRows === 240 && v1.report.removedRows > 0, v1.report);
  const html = (await call('GET', `/models/versions/${v1.id}/report.html`)).text;
  check('report shows preparation and search type', ['Preparation', 'unit_cost = amount / qty', 'Fill missing', 'Outliers', 'Random', 'Rounds'].every(t => html.includes(t)), html.slice(0, 300));

  const raw = { qty: 30, amount: 1200000, category: 'ครุภัณฑ์' };
  const p1 = await call('POST', `/models/versions/${v1.id}/predict`, { rows: [raw, { ...raw, qty: null }] });
  check('raw rows are predicted', p1.status === 200 && p1.data.results.length === 2 && p1.data.results[0].prediction === 'yes', p1);

  // 2186 c — a wrong value names its row and field
  const bad = await call('POST', `/models/versions/${v1.id}/predict`, { rows: [raw, { ...raw, amount: 'abc' }] });
  check('wrong value: row and field', bad.status === 400 && bad.error.message === 'Row 2: amount must be a number (got "abc")' && bad.error.details[0].row === 2, bad);
  const gone = await call('POST', `/models/versions/${v1.id}/predict`, { rows: [{ qty: 1, category: 'x' }] });
  check('missing field is named', gone.status === 400 && gone.error.message === 'Missing input fields: amount', gone);

  // 2187 — the published version for other systems
  await call('POST', `/models/versions/${v2.id}/publish`); await call('POST', `/models/versions/${v1.id}/publish`);
  const info = (await call('GET', `/models/versions/${v1.id}/api`)).data;
  check('address, request and real answer', info.path === `/${tenant}/v1/predictions/${M.slug}` && Object.keys(info.request.rows[0]).join() === 'qty,amount,category' && info.response.version === v1.version, info);
  const url = `/api${info.path}`;
  const mk = async o => { const k = (await call('POST', '/api-keys', { name: `ml-check ${stamp}`, scopes: ['execute'], workspaceSlug: tenant, expiresInDays: 1, ...o })).data; undo.push(() => call('DELETE', `/api-keys/${k.id}`)); return k.key; };
  const key = await mk({});
  const ok = await anon(url, info.request, { 'X-API-Key': key });
  check('API key calls the published version', ok.status === 200 && JSON.stringify(ok.body) === JSON.stringify(info.response) && !ok.headers.get('deprecation'), ok);
  const pin = await anon(`${url}?v=${v2.version}`, info.request, { 'X-API-Key': key });
  check('?v= calls the version published before', pin.status === 200 && pin.body.version === v2.version, pin);
  const byId = await anon(`/api/${tenant}/v1/predictions/${M.id}`, info.request, { 'X-API-Key': key });
  check('model id works as the name', byId.status === 200, byId);
  const want = [['no key', 401, {}, info.request], ['unknown key', 401, { 'X-API-Key': 'xr_live_nothing' }, info.request], ['session token instead of a key', 401, { Authorization: `Bearer ${token}` }, info.request],
    ['key without the execute scope', 403, { 'X-API-Key': await mk({ scopes: ['read'] }) }, info.request], ['key limited to chosen APIs', 403, { 'X-API-Key': await mk({ specIds: ['cxxxxxxxxxxxxxxxxxxxxxxxx'] }) }, info.request],
    ['wrong value', 400, { 'X-API-Key': key }, { rows: [{ ...raw, amount: 'abc' }] }], ['no rows', 400, { 'X-API-Key': key }, {}]];
  for (const [n, st, h, b] of want) { const r = await anon(url, b, h); check(`${n} → ${st}`, r.status === st && !!r.body?.error?.message, r); }
  const none = await anon(`/api/${tenant}/v1/predictions/no-such-model`, info.request, { 'X-API-Key': key });
  check('unknown model → 404', none.status === 404, none);
}

try { await main(); } catch (e) { fails++; console.log(`FAIL stopped: ${e.message}`); }
for (const f of undo.reverse()) await f().catch(() => {});
console.log(`${fails ? `${fails} FAILED` : 'ALL PASS'} in ${Math.round((Date.now() - T0) / 1000)} s`);
process.exit(fails ? 1 : 0);
