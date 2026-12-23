# API Reference

## Public addresses (tenant first)

| What | Address |
|---|---|
| Studio | `https://<host>/{tenant}/p/{projectId}/...`, `/{tenant}/settings/...` (old `/p/...` redirects to the session's tenant) |
| Sign in | `/{tenant}/idp` (username first, then password) · break-glass `/{tenant}/login?local=1` · root `/` asks for the e-mail |
| Platform admin | `/admin`, `/admin/idp` |
| Gateway | `POST /{tenant}/v1/decisions` (product in the body) |
| Published API | `POST /{tenant}/v{n}/decisions/{name}` (name and version set on the API page) |
| Past decision | `GET /{tenant}/v{n}/decisions/{decisionId}` |
| Scorecard | `POST /{tenant}/v{n}/scores/{name}` |
| Published model | `POST /{tenant}/v{n}/predictions/{model}` with `{ "rows": [ {...} ] }` (`?v=N` = version N) |
| OpenAPI | `GET /{tenant}/v{n}/openapi.json` |
| Studio backend (internal) | `/_studio/...` |

The tenant in the URL must be the API key's tenant (otherwise 404); an `X-Tenant` header, when sent, must match it.
Tenant codes are lowercase, set at creation and never change; `api, idp, login, settings, p, admin, health, static, _next, _studio` are reserved.
Old addresses (`/xrules-api/...`, `/api/{tenant}/{name}/v{n}/...`) answer until the sunset date with `Deprecation`, `Sunset` and `Link` headers; Monitor › API Traffic lists who still calls them.


The XRules backend exposes two API surfaces:

## Public Solver API — auth via API Key

These endpoints are intended for production traffic from your applications. Auth is via `X-API-Key`.

### Execute a rule

```
POST /api/v1/rules/:slugOrId/execute
POST /api/v1/rules/:slugOrId/v/:version/execute   # pin version
```

**Headers**
| Header | Notes |
|---|---|
| `X-API-Key` | required |
| `X-Environment` | optional — pins to env's Release |
| `X-Context-*` | optional — passed as `context` to rule |

**Body** — `{ "input": { … } }`, the input conforming to the rule's `inputSchema`. `"input"` may be a list: see Batch execute.

**Response**
```json
{ "output": { … }, "duration_ms": 12, "version": 7, "correlation_id": "cor-…" }
```

The rule or flow is looked up by id, alias or slug inside the key's organization and, for a key limited to projects, inside those projects. Anything else answers 404 `NOT_FOUND`, the same as a name nobody has. The rule catalogue (`GET /api/v1/rules` and its versions), a rule's `openapi.json`, scorecards and past decisions keep to the same limits.

A key limited to chosen APIs or operations reads the past decisions of those only, plus the ones it made itself, and finds only those APIs in `GET /{tenant}/v{n}/openapi.json`. An outcome sent for a decision outside the key's reach comes back as `not_found`. On a published API, an operation of the organization that the key does not name answers 403 `FORBIDDEN`; one of another organization answers 404.

### Decide a product, rank offers, send outcomes

```
POST /api/v1/topics/:productId/decide        { "input": {…}, "key": "…" }   # also with a sign-in token
POST /api/v1/offer-sets/:id/decide           { "input": {…} }
POST /api/v1/adaptive/outcomes               { "decisionId": "…", "outcome": "accepted" }, or { "outcomes": [ … ] }
```

The key is checked before the id is looked up, the same way as for a rule:

| Status | `error.code` | When |
|---|---|---|
| 401 | `UNAUTHORIZED`, `INVALID_API_KEY` | No key, or one that is unknown, expired or disabled |
| 403 | `FORBIDDEN` | The key has no `execute` scope |
| 403 | `KEY_LIMITED_TO_APIS` | The key may only call chosen REST APIs or operations |
| 404 | `NOT_FOUND` | The product, offer set or decision does not exist, or is outside the key's organization or projects (this was 403 for another organization) |
| 429 | `RATE_LIMITED` | Over the key's calls a minute |

### The record of a decision

Every live decision is kept once, answered or refused: a published API, a product decided by its id, a flow, and each item of a list. The id is what `GET /{tenant}/v{n}/decisions/{decisionId}` and the outcomes (`decisionId`) take.

| Call | Where the id is |
|---|---|
| `POST /api/v1/topics/{id}/decide` | `execution_id` beside `data`, and the header `X-Execution-Id` (also on an error) |
| `POST /api/v1/flows/{slug}/execute` | `X-Execution-Id` |
| `/batch` of a published API | `executionIds`, in the order of the items |

- `X-Request-Id` comes back as it was sent, or as a new one, and an outcome may name it too. The items of a list share it, so an outcome for one of them names the item's own id.
- When a record cannot be written the answer still goes out, without an id; the server log says so.
- A list of inputs is one call in Monitor and one decision for each item in the counts of decisions.
- An organization may keep decisions for a limited number of days (Admin › Safety). An older one is gone: `GET …/decisions/{decisionId}` answers 404, and an outcome for it comes back as `not_found`. By default they are kept for good.

`PUT /tenant` with `{ "keepDecisionsDays": 365, "confirm": true }` sets the number, 30 to 3650, and `null` turns it off (owner or administrator, not while acting as somebody else). Turning it on or making it shorter without `confirm` answers 428 `CONFIRM_REQUIRED`. `GET /tenant` gives `keepDecisionsDays` and `decisionsCleanFrom`, the first moment anything is deleted: 24 hours after it was turned on or made shorter. `GET /tenant/decisions-held` (owner or administrator) lists the simulations on live traffic that hold back older decisions: `id`, `name`, `from` and `until`, both `null` when it holds all.

### Send the decisions of an old system

While a product runs beside the system it replaces, that system sends what it decided. XRules answers the same request with approved content, performs no step that sends or writes, keeps both answers and compares them. No execution is recorded.

```
POST /api/v1/topics/:productId/shadow     X-API-Key as for a decision
{ "items": [ { "key": "2026-000123", "at": "2026-12-01T09:30:00+07:00", "input": {…}, "answer": { "RESULT_CD": "A", "line": 50000 } } ] }
```

- One request can be sent without `items`. At most 500 in a call. `key` and `at` may be left out.
- `key` is the number the old system knows the request by, never a row number: a `key` sent again takes the place of the first and is kept as long as a new request. Who was found right about a difference stays when nothing in the request, the answers or the difference changed.
- `at` is when the old system decided, as a time or a day. Rules that count in days use that day; without `at` it is today.
- `answer` is what the old system gave. Names and codes are paired on the product's page **Beside the old system**. Capital letters in a name do not matter as long as one result fits.
- Numbers have to be equal. Set **Up to ± is same** for a result where a rounding is no difference. The order of a list does not matter.
- With a sign-in token in place of a key, the person needs the right to edit the product, and the organization has to be open to them at that moment. The same holds for `/decide`, where opening the project is enough.
- The response counts `kept`, `same`, `different` and `failed`, and gives the `differences` of each item. It is not a decision to act on.

| Status | `error.code` | When |
|---|---|---|
| 409 | `SHADOW_NOT_STARTED`, `SHADOW_ENDED` | Nobody started it for this product, or it has ended |
| 400 | `NOT_PUBLISHED` | The product has nothing approved to answer with |
| 400 | `VALIDATION_ERROR` | `input` or `answer` is missing, or a key stands there twice |

### What runs, and when there is no decision

A call runs approved versions only. A product (its API, a batch or a bulk run) runs the release live in the environment, else the latest **published** version of each rule and flow. A rule or a flow called by its own name runs its latest published version, whatever release is live. An edit made in the Studio reaches callers when it is published, not when it is saved. Test runs in the Studio keep reading the working copies. "Try it" on an API runs the draft of its flow, and its product step runs the release that is live, else the working copies. A simulation runs the version you choose.

A project release holds the approved version of each rule and flow, not a draft that is open when the release is made. A step that was never approved is not in it: a product whose steps were all approved once goes on without the new step, any other product answers `NOT_PUBLISHED` and names the step. An API pinned to a release answers only while that release is approved.

When a decision cannot be given, the answer is an error and never an outcome:

| Status | `error.code` | When |
|---|---|---|
| 500 | `STEP_FAILED` | A step of the product could not be worked out (a field a table needs is missing, a service did not answer, a formula failed). `error.details` lists `{ step, message }` |
| 500 | `NOT_PUBLISHED` | The product has rules nobody published yet, or its API is pinned to a release that is not approved. `error.details` names the rules |
| 500 | `UNKNOWN_REFERENCE` | A script or a step names a rule, flow, product or offer set that this organization does not have. The answer is the same when another organization has it |
| 500 | `CALL_LOOP` | A rule, flow or product ends up calling itself. The message names the chain: `The rule "Limit" ends up calling itself: Limit → Score → Limit` |
| 500 | `CALL_TOO_DEEP` | More than 20 rules, flows and products call one another in a row. The message names them |
| 500 | `FLOW_ERROR` | Another part of the flow failed, for example a connection that is not set up on this server (it was a 404 or 400 on `/api/v1/flows/{slug}/execute`) |
| 400 | `NOT_PUBLISHED` | A rule or a flow called by its own name has no published version |
| 404 | `NOT_FOUND` | The version in the address is not a published version |

```json
{ "error": { "code": "STEP_FAILED", "message": "No decision: step \"Affordability\" failed (Input is missing field \"monthly_income\")",
  "details": [ { "step": "Affordability", "message": "Input is missing field \"monthly_income\"" } ], "requestId": "..." } }
```

- The call is recorded as failed, with its trace (Monitor › Executions). An error is not kept for `Idempotency-Key`: the same key may be sent again.
- A flow can answer a failed product itself: draw the product step's **If it fails** line, for example to a response that refers the case to a person.
- In `/batch`, and in a call to a rule or a scorecard with a list of inputs, an item that failed is `{ "error", "code", "details" }`; the other items are answered. In a bulk run the row is an error and nothing is written back for it.
- Once every step of a product was published and the product answered a call, a rule added later waits for its own approval: callers get the product without it, and the trace says it was left out. Before that, the product is refused.
- A **For each** step stops the call when an item fails, unless the step is set to go on: then the failed items are in `<name>_errors`.
- When the organization works without approval (Organization settings), a rule that was never published runs as it is; a published rule still hides its open draft. Switching approval on publishes what the rules of a product that answered calls run at that moment, so the product keeps its answers. A rule or a flow that is called by its own name and was never published answers `NOT_PUBLISHED` from then on: publish it first.
- `error.message` and `error.details` never name an address, a host or a user. The full error is in the recorded trace.
- Not versioned yet, so an edit shows at once unless a release is live: a topic's steps and settings, reason codes, words, value sets and product settings.

#### Upgrading from a version that ran working copies

Callers used to get the working copy of a product without a live release. After the upgrade they get the last published version, so before upgrading look at what is open:

```sql
-- working copies callers can get today, and will not get after the upgrade until they are approved
SELECT p.name AS project, coalesce(t.name, '(called by its own name)') AS product, x.kind, x.name, x.status, x.last_published, x.variables
FROM (
  SELECT 'rule' AS kind, r.name, r.status::text, r."projectId", r."topicId", (SELECT max(v.version) FROM rule_versions v WHERE v."ruleId" = r.id AND v.status = 'PUBLISHED') AS last_published,
    r."ruleVariables" IS NOT NULL AS variables
  FROM rules r WHERE r.status NOT IN ('PUBLISHED', 'ARCHIVED')
  UNION ALL
  SELECT 'flow', f.name, f.status::text, f."projectId", f."topicId", l.version, false
  FROM flows f LEFT JOIN LATERAL (SELECT v.version, v.graph FROM flow_versions v WHERE v."flowId" = f.id AND v.status = 'PUBLISHED' ORDER BY v.version DESC LIMIT 1) l ON true
  WHERE f.status::text <> 'ARCHIVED' AND (f.status::text <> 'PUBLISHED' OR l.graph IS DISTINCT FROM f.graph)
) x JOIN projects p ON p.id = x."projectId" LEFT JOIN topics t ON t.id = x."topicId" ORDER BY 1, 2, 3, 4;
```

- `last_published` filled: callers go back to that version. Approve the draft first if it should stay live.
- `last_published` empty: the product answers `NOT_PUBLISHED` until the rule or flow is approved and published, or archived. With approval switched off it keeps running. A published flow without any version is listed too; the migration gives it one.
- `variables` true: versions did not hold a rule's variables before, so the published version gets the ones the rule has now, also when an open draft changed them. Check these before upgrading.
- The migration `20261222090000_served_versions` keeps approved changes that had left no version. It publishes no open draft, apart from the variables named above.
- Make a new project release after the upgrade: older ones can hold drafts that were open when they were made.
- The migration `20261223100000_review_people` adds who asked and who signed off to approval requests. Open requests are filled in by e-mail address.
- A rule or flow without test cases of its own is approved on the cases of its product. They count when the product runs the rule or flow and they ran on it as it is now. Results from before this version do not say what they ran on: run the cases of a product once before its next change is sent. The approval page runs them by itself.
- Where approval is needed, these answer as before but no longer take effect at once: `POST /models/:id/input-map` and a change of an offer set (`waiting` in the answer), taking another version of a shared rule or a scorecard in a step (`waits: true`). A script that relied on them needs the approval as a next step.

#### What a rule or flow may call

- A name in a script (`DR.solve`), a rule flow or a flow is looked up in the project of the rule or flow that makes the call, then in the rest of its organization, never outside it. A name that two other projects use is refused: write `<project>/<name>`.
- A rule, flow or product may not lead back to itself, not even under a condition that would end it: a For each inside such a circle multiplies long before it is deep. Work through a list with For each or a loop in the script. Inside a product the failed step is reported as `STEP_FAILED`, with the chain in its message.
- A script may work for 5 seconds (its `timeoutMs`, at most 30 seconds) and may take 2 minutes with the calls it waits for. A formula with a loop in it may take 1 second. A failing step is tried again 10 times at most, and a flow has at most 200 steps in a row.

### Batch execute

```
POST /api/v1/rules/:slugOrId/batch-execute
{ "inputs": [ {…}, {…} ] }
```

Returns a list in input order, each item as for one input, or `{ "error", "code" }` for an item that failed. The same as `/execute` with a list in `input`.

### Per-rule OpenAPI 3.1

```
GET /api/v1/rules/:slugOrId/openapi.json
```

Auto-generated from the rule's input/output schemas. Drop into any OpenAPI tooling. It asks for an API key (`X-API-Key`) or a signed-in user, also at the older address `/openapi.public.json`.

## Internal / UI API — auth via JWT

These power Studio. Auth via `Authorization: Bearer <jwt>`. Not intended for production traffic.

| Group | Routes |
|---|---|
| Auth | `POST /auth/login`, `POST /auth/signup`, `GET /auth/me` |
| Projects | `/projects`, `/projects/:id` |
| Rules | `/rules`, `/rules/:id`, `/rules/:id/publish`, `/rules/:id/versions`, `/rules/:id/test-cases` |
| Flows | `/flows`, `/flows/:id` |
| Test | `/test-suites`, `/test-suites/:id/run`, `/datasets`, `/scenarios` |
| Sim | `/simulations/diff`, `/simulations/replay`, `/simulations/sweep` |
| Deploy | `/releases`, `/environments`, `/environments/:id/pin` |
| Integrations | `/connections`, `/api-keys`, `/webhooks`, `/api/v1/rules/:id/openapi.json` |
| Tools | `/tools/duplicates/:ruleId`, `/tools/dependencies/:ruleId`, `/tools/drd/:projectId` |
| Assistant | `/assistant/chat` |
| Monitor | `/executions`, `/jobs`, `/dashboard`, `/bi/audit/v2` |

## Rate limiting & quotas

Calls a minute are set per API key (Settings › API Keys); a key without a number of its own gets 600. The count is one per key, for all of these together: published APIs and the gateway, `/api/v1/rules/{id}/execute` with its version and batch forms, `/api/v1/flows/{slug}/execute`, `/api/v1/topics/{id}/decide`, `/api/v1/offer-sets/{id}/decide`, `/api/v1/adaptive/outcomes`, `/api/v1/score/{name}`, `/{tenant}/v{n}/scores/{name}`, `/{tenant}/v{n}/predictions/{model}`, `/{tenant}/v{n}/outcomes`, the rule catalogue (`GET /api/v1/rules` and its versions) and `/api/v1/rules/{id}/openapi.json`. Reading a past decision or the tenant's OpenAPI is not counted. A call with a list of inputs is one call. An operation of an API can have a limit of its own on top.

| Header | On | What |
|---|---|---|
| `RateLimit-Limit` | every answer | Calls a minute |
| `RateLimit-Remaining` | every answer | Calls left in this minute (also as `X-RateLimit-Remaining`) |
| `RateLimit-Reset` | every answer | Seconds until the count starts again |
| `Retry-After` | 429 | Seconds to wait |

Over the limit the answer is 429 `RATE_LIMITED`. When the key and the operation both have a limit, the headers tell about the one that ends first. Each copy of the API counts for itself: with two copies a key can get up to twice its number.

A key that may only call chosen REST APIs or operations answers 403 `KEY_LIMITED_TO_APIS` on rules (also with a version, the catalogue and their OpenAPI), flows, products, offer sets and their outcomes, scores and predictions. `/{tenant}/v{n}/outcomes` stays open to it.

## SDKs

The recommended way to call the public API:

- TypeScript / JavaScript: [@xrules/sdk](../sdks/typescript/README.md)
- Python: [xrules](../sdks/python/README.md)
