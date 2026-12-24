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

The day a rule counts from is the decision date: `decisionDate`, `decision date` or `_decisionDate` in the input, else the day of its product, else today in the time zone of the organization. See [The decision date](#the-decision-date).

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

### The decision date

Every case is decided for one day. For a product the first of these counts: the day chosen for a simulation; `decisionDate`, `decision date` or `_decisionDate` in the input; the data field the product names; the fixed date of the product; the day of the run it is part of; today in the time zone of the organization, else of the server. Callers get the approved settings of the product, also for one of its rules that is called by its own name.

- A date is `YYYY-MM-DD`, `YYYYMMDD` or `D/M/YYYY`.
- A call to a published API names its day in the body; when the body names none, the query counts.
- A product that reads the day from a field refuses a request with `NO_DECISION_DATE` when the field holds something that is no date, or when it is missing or blank and the product has no fixed date. This also holds when a flow calls the product and does not send the field, unless the request itself names a decision date: a flow hands that on to what it calls.
- A day in the input that nobody can read is taken as today, unless the product reads its day from a field.
- A rule or a scorecard called by itself outside its own dates answers `NOT_IN_FORCE`. In a list only the item concerned gets the error. A product goes on without such a rule: the trace has the step as skipped, with `Starts on 2026-04-01` or `Ended on 2026-03-31`.
- A scorecard called by itself takes the date in the request too. Before, `TODAY()` and `DAYS()` in it counted from today whatever was sent.

### Body, flat or nested

An operation of a published API can take its body in two ways: `"x-body": "flat-or-nested"` in its request schema, in the Studio **The body may be flat or nested** under More options of the operation. These are then the same request:

```json
{ "Application": { "Id": "A-1" }, "Applicant": { "Age": 30 } }
{ "Application.Id": "A-1", "Applicant.Age": 30 }
{ "input": { "Application.Id": "A-1", "Applicant": { "Age": 30 } } }
```

- The body is put into the shape the schema declares, then checked against the schema as always. The decision and its record hold the declared shape.
- A name without its object (`"Age"`) works when only one object has it and the body names no object at all. With two places the answer is 400: `is in Application and Applicant: write Application.Age or Applicant.Age`.
- The same field sent twice with different values is 400: `was sent twice with different values`.
- Names count as they are written, capitals and type included. Lists are left as they are. A field the API does not declare stays where it was sent.
- In the gateway the fields are those of the product in the path or the body. In `/batch` the names in an error start with `items[i].`.
- Test cases and bulk runs of the operation take the same bodies. A bulk run with a row that cannot be put into shape is not started, and the message names the row.

Without `x-body` the body is taken as it is sent. Turning the choice on breaks no caller; turning it off does, and needs a new version. While an update is rolled out, a copy of the server on the older version ignores the choice and may answer a flat body with 400: turn it on once every copy is updated.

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
- The record holds `programVersion`, the version of XRules that made the decision. Records from before this version have none.
- When a [limit](#limits) was broken, `lineage.limits` names it, and `lineage.turnedBy` the one that changed the decision. The answer to the caller says neither.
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
- A product that reads its decision date from a field takes that field and not `at`; a request without it gets no decision.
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
| 422 | `NO_DECISION_DATE` | The product reads its [decision date](#the-decision-date) from a field that is missing or blank, without a fixed date, or that holds no date. On every address, published APIs too |
| 409 | `NOT_IN_FORCE` | A rule or a scorecard is called outside its dates, by itself, by a flow, a sub-flow or a script. On every address, published APIs too. Inside a step of a product it is `STEP_FAILED` with 500 |
| 400 or 500 | `EMPTY_KEY` | A Write to database step that refuses an empty key got one, and wrote nothing. 400 when the key came with the request; 500 when the flow worked it out, or when the step is in a flow that this one calls. Empty is no value or only blanks; 0 and false are values |
| 500 | `FLOW_ERROR` | Another part of the flow failed, for example a connection that is not set up on this server (it was a 404 or 400 on `/api/v1/flows/{slug}/execute`) |
| 400 | `NOT_PUBLISHED` | A rule or a flow called by its own name has no published version |
| 404 | `NOT_FOUND` | The version in the address is not a published version |

```json
{ "error": { "code": "STEP_FAILED", "message": "No decision: step \"Affordability\" failed (Input is missing field \"monthly_income\")",
  "details": [ { "step": "Affordability", "message": "Input is missing field \"monthly_income\"" } ], "requestId": "..." } }
```

- The call is recorded as failed, with its trace (Monitor › Executions). An error is not kept for `Idempotency-Key`: the same key may be sent again.
- A database lookup or write that waits more than 10 seconds for a free connection fails with the reason `DATABASE_BUSY`; see [Connections to PostgreSQL](self-hosting.md#connections-to-postgresql).
- An enforced limit that cannot be worked out for a case gives no decision.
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
- A script that catches the error of a call can read the code of a refusal as `e.code`, for example `NOT_IN_FORCE`.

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

## Webhooks

XRules sends a `POST` with a JSON body to the address of a webhook when one of its events happens.

| Event | Sent when |
|---|---|
| `rule.published` | The approval of a rule is complete, or a rule was published without approval or by an emergency fix. Not for a rule that goes live through an import, a release, the approval of a product or a split |
| `rule.archived` | A rule was taken out of use |
| `job.completed`, `job.failed` | A background job ended |
| `execute.success`, `execute.error` | A rule answered a call, or the call failed |
| `flow.success` | A flow answered a call to its own address, `/api/v1/flows/{slug}/execute`. Not for published APIs |
| `monitoring.alert` | An alert fired. With `metric: "release_unit"`: a planned go-live did not happen, or a unit was rolled back by itself. It goes to every webhook of the organization that asks for the event, whatever teams may view |

| Header | Value |
|---|---|
| `X-XRules-Event` | The event; `test` for a test |
| `X-XRules-Delivery-Id` | The same on every try: use it to leave out a message you have |
| `X-XRules-Timestamp` | Time of this try, in seconds |
| `X-XRules-Signature-V2` | `sha256=` and the HMAC-SHA256 of `<timestamp>.<body>` with the secret of the webhook. Refuse a timestamp more than 5 minutes old |
| `X-XRules-Signature` | `sha256=` and the HMAC-SHA256 of the body, as before |
| `X-XRules-Delivery` | As before |

A message is received when the answer is 2xx. Otherwise it is tried again after 10 seconds, 1, 5 and 30 minutes, 2, 6 and 12 hours: 8 tries, also over a restart of the server. Any 4xx except 408, 425 and 429, and an address that may not be called, ends it at once. With more than 50 receivers failing at the same moment a later try can come later than that. When 10,000 messages of a webhook wait already, another one is sent once only: see [Webhook deliveries](self-hosting.md#webhook-deliveries).

These are for signed-in people who may change the webhook:

| Call | What it does |
|---|---|
| `GET /webhooks/:id/deliveries?before=<time>` | The newest 50 deliveries before that time, without the message. Received ones stay for 7 days, others for 30; of many that failed only the newest 5,000 |
| `POST /webhooks/:id/test` | Sends one message that says it is a test, once, also when the webhook is off |
| `POST /webhooks/:id/deliveries/:deliveryId/retry` | Sends one again that was not received. The webhook has to be on; a test is not sent again, send a new one |

## Internal / UI API — auth via JWT

These power Studio. Auth via `Authorization: Bearer <jwt>`. Not intended for production traffic.

| Group | Routes |
|---|---|
| Auth | `POST /auth/login`, `POST /auth/signup`, `GET /auth/me` |
| Projects | `/projects`, `/projects/:id`, `/projects/:id/freeze`: see [Freeze of a project](#freeze-of-a-project) |
| Rules | `/rules`, `/rules/:id`, `/rules/:id/publish`, `/rules/:id/versions`, `/rules/:id/test-cases` |
| Flows | `/flows`, `/flows/:id` |
| Limits | `/limits`, `/limits/try`, `/limits/:id/submit`: see [Limits](#limits) |
| Segments | `/platform/segments`: see [Segments](#segments) |
| Test | `/test-suites`, `/test-suites/:id/run`, `/datasets`, `/scenarios`, `/platform/tests/:id/cause`: see [Why a test case fails](#why-a-test-case-fails) |
| Sim | `/platform/sim-runs`, `/simulations/diff`, `/simulations/replay`, `/simulations/sweep` |
| Deploy | `/releases`, `/environments`, `/environments/:id/pin`, `/platform/units` |
| Beside the old system | `/api/v1/shadow`: see [Compare with the old system](#compare-with-the-old-system) |
| Import | `/migrate`: see [Migration importers](migration-importers.md) |
| Integrations | `/connections`, `/api-keys`, `/webhooks`, `/api/v1/rules/:id/openapi.json` |
| Tools | `/tools/duplicates/:ruleId`, `/tools/dependencies/:ruleId`, `/tools/drd/:projectId` |
| Assistant | `/assistant/chat` |
| Monitor | `/executions`, `/jobs`, `/dashboard`, `/bi/audit/v2`, `/platform/monitor/live`, `/platform/alerts`, `/platform/audit` |

### Dates of rules and products

- The settings of a product take `decisionDateField`, the path of a date or text field of the project; `""` clears it. A field that is missing, is a total or is inside a list is refused with 400. It is approved with the product.
- A rule definition takes `validFrom` and `validTo` for the whole rule, and on each entry of `rules` of a decision table. Both days are included. They are stored as `YYYY-MM-DD`; `20260301` and `1/3/2026` are accepted and written that way. A value that is no date, or an end before the start, is refused on create, save and import, with the number of the line.
- To take the dates of a rule out, send `null`. A shared rule that is saved without the two keys keeps the dates it has.

### API keys

`POST /api-keys/:id/rotate` with `{ "overlapDays": 7, "expiresInDays": 365 }`, both optional, puts a new key in the place of one. It answers 201 with the new key, shown once, and `replaces: { id, prefix, endsAt }`: until `endsAt` both keys work. `overlapDays` is 0 to 30; an old key that ends sooner by itself keeps its own end. Without `expiresInDays` the new key lasts as many days as the old one was made for, or as many as the organization allows when that is less. `null` makes a key without an end, which is refused where the organization has a limit. A key that is off cannot be replaced. The new key reads back the decisions of the old one. A key can be replaced once, and again when its new key was deleted. With `overlapDays: 0`, another copy of the server may take the old key for up to 15 seconds more.

`PUT /tenant` with `{ "apiKeyMaxDays": 365 }` sets the most days a new key may last, 1 to 3650, and `null` turns it off. Keys that exist are not changed. Without a limit the API still makes a key without an end when none is asked for.

### Time zone

`PUT /tenant` with `{ "timeZone": "Europe/London" }` says which day "today" is for the decision date; `""` clears it, and the time zone of the server counts. `GET /tenant` gives it back. Other copies of the server read a change within a minute.

### Limits

A limit is a condition that no decision of a product, or of any product of a project, may meet. Only its approved content is applied, after the last step of the product and for every caller.

| Call | What it does |
|---|---|
| `GET /limits?project_id=&topic=` | `{ rows: [{ id, projectId, topicId, product, state, live, draft, version, ownerName, mayEdit, reviewId, updatedAt }] }`. `state` is Draft, Waiting, Live, Starts later, Live with changes or Ended. With `topic`: the limits that reach this product |
| `POST /limits` | `{ projectId, topicId, name, when, effect: "record" or "enforce", reasonCode, startsAt, owner }`. `topicId: null` is every product; `enforce` needs a `reasonCode` that declines or refers. Answers with the row and `warnings` |
| `PATCH /limits/:id` | The same fields, all optional. A limit stays with its product: another `projectId` or `topicId` is refused with 400, its own may be sent along. 409 while a request is waiting. A live limit cannot be given a later start |
| `POST /limits/try` | The fields of a limit, not saved: `{ checked, over, turned, failed, products, warnings }` for the live decisions of the last 30 days, at most 1,000 a product and 5,000 in all. `failed` counts those that would get no decision. 403 when the condition reads request data and the person may not see the inputs of those decisions; a condition on results only can be tried |
| `POST /limits/:id/submit` `{ note }` | `{ reviewId }`, or `{ live: true }` where no approval is needed. The request holds the figures of `/limits/try`, unless they are refused to its sender |
| `POST /limits/:id/discard` | Takes a change back |
| `DELETE /limits/:id` | `{ removed: true }` for one that was never live or has ended; else its end is sent for approval: `{ removed: false, reviewId }`, or `{ removed: false, live: true }` where no approval is needed |

`when` is written as in a calculation, for example `approved_line > 500000` or `DSR > 0.6`. It cannot read a product setting, nor a total that is itself worked out from other data, and a text or date field has to be compared with a value. Another copy of the server uses a newly approved limit within about 10 seconds.

### Freeze of a project

From one day to another the rules of a project stay as they are.

| Call | What it does |
|---|---|
| `GET /projects/:id/freeze` | `{ from, to, reason, exceptions: [{ userId, why, name }], setBy, setAt, active }`, or `null` when there is none or it is over. `active` is `false` while it is still to come. For everybody who may open the project |
| `PUT /projects/:id/freeze` | Sets one, or changes the one there is: `{ "from": "2027-03-01", "to": "2027-03-15", "reason": "Compared with the old system", "exceptions": [{ "userId": "...", "why": "does the move" }] }`. Administrators of the project |
| `DELETE /projects/:id/freeze` | Ends it. 404 when there is none. Administrators of the project |

- Both days count, on the clock of the installation (`DISPLAY_TZ`), not in the time zone of the organization. At most 366 days and 20 `exceptions`, each a person with at least the role of an editor in the project and a `why`.
- A write that has to wait answers 409 `PROJECT_FROZEN`, with the days, the reason and who may change rules. The rights are checked first: who may not do it gets 403. Scripts, git and MCP get the same answer. An approval that has to wait answers 409 `APPROVAL_BLOCKED` with the same text, like every approval that is not possible yet.
- `POST /platform/units/activate` is refused for now and for a frozen day, not for an `at` after the freeze. `/platform/units/rollback` always works. A roll back of the whole project is refused only when it goes to a release that is newer than the one that runs and never ran there.
- A planned go-live that waits has `waitsUntil` in the overview of the units. The change history has `project.freeze`, `project.unfreeze`, `unit.activate.held` and `live_param.waits`.

What waits and what goes on: [Freeze the rules of a project](user-guide.md#freeze-the-rules-of-a-project).

### Segments

A segment is a name for the requests of a project that meet a few conditions.

| Call | What it does |
|---|---|
| `GET /platform/segments?project_id=` | `[{ id, name, rules, updatedAt }]`, for people who may view data, models or products |
| `POST /platform/segments` | `{ projectId, name, rules: [{ field, op, value }] }`, answers 201 with the segment. Needs the right to edit data, as the three below do |
| `PATCH /platform/segments/:id` | `{ name?, rules? }`. Only what is sent is written |
| `DELETE /platform/segments/:id` | Its name is free again. Runs that used it keep their figures |
| `POST /platform/segments/sample` | `{ projectId, name, dataset or fileId, segment?, rows?, pick?: "first" or "random", seed? }` makes a data set from rows of another one (`dataset` is its slug) or of an uploaded file. `rows` is 5,000 when left out and 20,000 at most, `pick` is `first`. Answers 201 with `{ id, slug, name, projectId, rows, found, looked, more }`. `more`: the source was not read to its end, so `found` counts what was found so far |

- `op` is `eq`, `ne`, `gt`, `gte`, `lt` or `lte` with one value, `in` or `notin` with a list of up to 200, `between` with `[from, up to]` (the second is not in it), `filled` or `empty` without a value. `gt`, `gte`, `lt`, `lte` and `between` take a number or a day (`YYYY-MM-DD`). All conditions of a segment hold; there are 1 to 20.
- A request without the field meets only `ne`, `notin` and `empty`. A `field` that no request has is not refused.
- 400 for a condition that cannot be read and for the 21st segment of a project, 409 for a name that is taken.
- A sample answers 400 when no row matches, 403 when the segment reads personal data, fewer than 20 rows are in it or outside it and the person may not see the inputs of decisions, and 409 when a decision behind the rows was deleted meanwhile: send the call again.
- A sample of recorded decisions is open to the same people as the data set it was taken from, and goes when the decisions go.

### Why a test case fails

`GET /platform/tests/:id/cause` says what is different since a case passed. 404 when the case does not exist, was removed, or belongs to a project the person cannot open. `{ "cause": null }` when the case does not fail, has not passed since results keep what they ran on, or holds a recorded decision the person may not read. Else:

```json
{ "cause": { "since": "2026-12-12T08:00:00.000Z", "certain": true, "more": 0,
  "items": [ { "kind": "rule", "how": "changed", "name": "Affordability",
    "change": { "action": "rule.update", "by": "ann@example.com", "at": "2026-12-20T09:00:00.000Z", "projectId": "...", "item": "...", "entry": "...", "more": 1 } } ] } }
```

- `kind` is `input`, `expected`, `rule`, `flow`, `product`, `limit`, `lines`, `setting`, `list`, `word`, `reason`, `reasons`, `model`, `dataset`, `missing`, `day`, `program` or `other`. `how` is `changed`, `new` or `gone`.
- `aspect`: of a product `steps`, `settings` or `day`; of a missing name `rule`, `flow` or `dataset`. `names`: the paths of the expected values. `from` and `to`: of a day and of the program. `startsAt`: a limit whose first day came in between. `hidden`: the person may not open the item, so it has no name.
- `change` is the last change that fits, for people who may read the change history of its project; `change.more` counts the earlier ones since the case passed. `entry` opens that entry of the change history in the Studio (`?entry=`).
- At most 10 items; `cause.more` counts the rest. `certain` is `false` whenever something else can be the reason, and always, except for edited expected values, for a program whose version ends in `-dev`.

### Monitoring and alerts

- `GET /platform/monitor/live?topic=<id>` also gives `limits: { any, rows: [{ id, name, effect, n, share, before }] }` and `review: { outcomes, capacity, n, share, before, days: [{ day, n, over }] }`.
- It gives `segments: [{ id, name, n, share, approvalRate, avgLimit, errors, base, since, few }]` as well. `n: null` means not counted yet or, with `few`, too few to show. `since` is the first hour that was counted, when earlier decisions of the period were not. `base` holds the same figures for the time before, or `null`.
- `PUT /platform/monitor/live/:topicId/settings` also takes `reviewOutcomes` (a list) and `reviewCapacity` (a whole number above 0, or `null`).
- `POST /platform/alerts/decision` has two more metrics: `decision_limit_breaches`, with an optional `limitId` and a number of decisions as threshold, and `decision_review_load`, whose threshold is a percentage of the daily capacity.

### Simulations, backtests and bulk runs

- `POST /platform/sim-runs` takes `decisionDate`: every row is decided for this day, whatever the row or the product names.
- A simulation gives `limits: [{ id, name, effect }]`, and for each version `limits` (id to count), `turned` and `review: { cases, share, perDay, over }`. It keeps the limits that were in force when it was made.
- `POST /platform/sim-runs` takes `named`, the ids of up to 4 [segments](#segments). In the run, `summary.segments` then has `{ field: "segment:<id>", name, rows: [{ value, n, rates, avgLines, losses }], few? }` beside the fields: `value` is the name of the segment or `All others`, and the lists have one entry for each version. With `few` the rows are left out. A segment whose figures would cover only a part of the rows is not there, and `summary.notPerformed` names it.
- `source.stats: { score, bad }` of a backtest or a bulk run names the fields that hold the score and the outcome that came later. Where the rows say who turned bad, the summary has `stats: { badField, scoreField, known, bads, badRate, approved, badApproved, badRateApproved, scored, ks, auc, gini, expected, gap }`; a value that cannot be worked out is `null`. A comparison of two runs has `stats: { now, before, badRateGap }`.

### Copies of recorded decisions

| Call | What it does |
|---|---|
| `POST /platform/explore/decisions/data-set` `{ topicId, name, from, to, outcomes?, reasons?, segment?, rows?, pick?: "latest" or "random", seed? }` | 201 with `{ id, slug, name, projectId, rows, found, more, hidden, kept }`. At most 366 days and 20,000 `rows` (5,000 when left out). `more`: others may fit beyond the newest 100,000 that were looked at. `segment` is the id of a [segment](#segments) |
| `POST /platform/explore/decisions/cases` `{ topicId, ids, expect?: "all" or "decision" }` | 201 with `{ created, updated, skipped: [{ id, why }], hidden, kept }`, for 1 to 200 ids. `decision` compares only the outcome, the reasons and the result code |

Only answered calls of the product itself can be copied. `hidden` names the personal data that was taken out, `kept` what stayed because a rule reads it. Both answer 403 to a person who may not see the inputs of the decisions, 400 when nothing fits, and 409 when decisions were deleted while they were being copied: send the call again. A case has `inputHidden: true` when its values are left out for the person who asks.

### Compare with the old system

Paths under `/api/v1/shadow`, for signed-in people:

| Call | What it does |
|---|---|
| `GET /topics/:id` | Also `byField` (`field, total, same`), `byRule` (`ruleId, name, kind, total, same`; `ruleId` is `null` when no rule gives the result, the rule was removed or a limit gave it), `counted` (requests in those tables) and `moved` (requests whose old answer changed since the baseline). The two tables hold the answer compared last for each request, whatever version gave it |
| `GET /topics/:id/rows?show=moved` | The requests whose old answer changed, each with `changes: [{ field, was, now }]` |
| `POST /topics/:id/rows/:rowId/trace` | Runs one request again on its own day with what is approved now: `{ at, answer, error, steps, sameAsKept }`. Nothing is kept. Needs the right to see the data of requests |
| `POST /topics/:id/baseline` | Sets the baseline: `{ baselineAt, requests }`. An earlier one is replaced |
| `GET /topics/:id/differences.xlsx` | Has a second sheet, Old answer changed, once there is a baseline |

The thresholds `shadowMatchMin` (0.95) and `shadowRequestsMin` (100) belong to the go-live check "Match with the old system". That check counts only answers of what is approved now.

### Release of single units

- `POST /platform/units/activate` and `/platform/units/rollback` take a `note`. Promote and change of release of a project take one too.
- `at` with a zone (`2026-01-31T09:00+07:00` or `...Z`) is that moment. Without one it is the time in `DISPLAY_TZ`, and a date alone is the start of that day. A time more than 5 minutes ago is refused, when it is asked for and when it is approved. A plan that is found more than 60 minutes late does not go live. One that waited for the end of a [freeze](#freeze-of-a-project) is measured from then on.
- `POST /platform/units/plan/cancel` with `{ projectId, env, unit, note? }` takes a planned go-live back. It needs the release right, also works on a frozen day, and answers 409 while the switch is being made.

### Change history

`GET /platform/audit?project_id=...` takes `f.by=ann@example.com,bob@example.com` for people, `f.resourceId=<id>` for one item, `groupBy=by` for the people with their number of entries, and `sort=by` or `sort=-by`. An address nobody has gives an empty list. Every row has `userId`.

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
