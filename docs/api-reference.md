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

**Body** — JSON conforming to the rule's `inputSchema`.

**Response**
```json
{
  "success": true,
  "data": {
    "id": "exec_…",
    "ruleId": "…",
    "ruleVersion": 7,
    "output": { … },
    "duration": 12,
    "status": "SUCCESS"
  }
}
```

### What runs, and when there is no decision

A call runs approved versions only. A product (its API, a batch or a bulk run) runs the release live in the environment, else the latest **published** version of each rule and flow. A rule or a flow called by its own name runs its latest published version, whatever release is live. An edit made in the Studio reaches callers when it is published, not when it is saved. Test runs in the Studio keep reading the working copies. "Try it" on an API runs the draft of its flow, and its product step runs the release that is live, else the working copies. A simulation runs the version you choose.

A project release holds the approved version of each rule and flow, not a draft that is open when the release is made. A step that was never approved is not in it: a product whose steps were all approved once goes on without the new step, any other product answers `NOT_PUBLISHED` and names the step. An API pinned to a release answers only while that release is approved.

When a decision cannot be given, the answer is an error and never an outcome:

| Status | `error.code` | When |
|---|---|---|
| 500 | `STEP_FAILED` | A step of the product could not be worked out (a field a table needs is missing, a service did not answer, a formula failed). `error.details` lists `{ step, message }` |
| 500 | `NOT_PUBLISHED` | The product has rules nobody published yet, or its API is pinned to a release that is not approved. `error.details` names the rules |
| 500 | `FLOW_ERROR` | Another part of the API's flow failed |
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

### Batch execute

```
POST /api/v1/rules/:slugOrId/batch-execute
{ "inputs": [ {…}, {…} ] }
```

Returns `data: ExecuteResult[]` in input order.

### Per-rule OpenAPI 3.1

```
GET /api/v1/rules/:slugOrId/openapi.json
```

Auto-generated from the rule's input/output schemas. Drop into any OpenAPI tooling.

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

Configurable per API key. Default: unlimited (single-tenant self-host). For SaaS deployments, configure via env or backend config.

## SDKs

The recommended way to call the public API:

- TypeScript / JavaScript: [@xrules/sdk](../sdks/typescript/README.md)
- Python: [xrules](../sdks/python/README.md)
