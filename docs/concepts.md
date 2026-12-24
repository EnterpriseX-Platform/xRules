# Concepts

XRules is built around five primary entities. Understand these and the rest of the platform falls into place.

## Workspace
The top-level tenant boundary. Everything else is scoped to a workspace. Members have roles: `OWNER > ADMIN > MEMBER > VIEWER`.

## Project
A domain-scoped grouping inside a workspace. Each project has its own rules, flows, models, datasets, test suites, releases, and environments.

## Rule
An atomic decision unit. Eight types:

| Type | What it is | When to use |
|---|---|---|
| `DECISION_TABLE` | Tabular if-then matrix | Structured business rules with many branches |
| `DECISION_TREE`  | Branching IF/THEN/ELSE | Step-by-step decisions |
| `SCORECARD`      | Weighted point scoring → threshold decision | Credit, fraud, propensity |
| `FORMULA`        | Single expression | Lightweight calculations |
| `SCRIPT`         | Sandboxed JavaScript | Edge cases, custom logic |
| `LOOKUP`         | Key→value reference data | Currency rates, country mappings |
| `AI_AGENT`       | LLM-backed with structured output | Fuzzy decisions on unstructured input |
| `MODEL_CALL`     | Call uploaded ML/PMML artifact | Use trained predictors |

Every rule has `inputSchema` + `outputSchema` (JSON Schema 2020-12) which generate the per-rule OpenAPI 3.1 spec.

### Rule lifecycle
`DRAFT → READY → PUBLISHED → ARCHIVED`. Publishing creates an immutable `RuleVersion` snapshot that's pinnable in releases.

The API runs published versions only; the working copy is for the Studio. See [What runs, and when there is no decision](api-reference.md#what-runs-and-when-there-is-no-decision).

## Flow
Orchestrates rules. Two kinds:
- `DECISION` — synchronous, hard timeout, no jobs.
- `INTEGRATION` — asynchronous, Job-backed, can be long-running.

Flows are graphs of nodes (input, transform, rule call, HTTP, condition, switch, loop, llm prompt, ml model, …).

## Decision date
The day a case is decided for. "Today" in a rule, and the dates of lines and rules, are read against it. It comes from the request, from a data field the product names, or from a fixed date; otherwise it is today in the time zone of the organization. See [The decision date](api-reference.md#the-decision-date).

A line of a decision table, and a whole rule, may have a first and a last day (`validFrom`, `validTo`). A case of last year is decided with the lines of last year.

## Limit
What no decision of a product, or of any product of a project, may do, for example an approved line above a fixed amount. A limit is **recorded** (counted, the decision stays) or **enforced** (the decision gets the outcome of a reason, and only a stricter one). It is approved like a rule, belongs to no release, and holds for every way a product is decided.

## Segment
A name for the requests of a project that meet a few conditions, such as "New customers". A simulation and the live decisions show their figures for it, and a data set can hold only its requests. It decides nothing itself. See [Segments](api-reference.md#segments).

## Freeze
From one day to another the rules of a project stay as they are, for instance while its answers are compared with those of the system it moves from. Named people may change them all the same. Rolling back, decisions on calls and testing go on. See [Freeze of a project](api-reference.md#freeze-of-a-project).

## Test Suite + Dataset + Test Case
- A **Test Case** is a single input/expected pair attached to a rule.
- A **Dataset** is a CSV/JSONL file of input rows.
- A **Test Suite** binds {rules} × {dataset} → runs them all and aggregates pass/fail/error.

A test case and a data set can be made from recorded decisions. Only people who may see the inputs of those decisions can read them, they never leave the installation in an export, and they are deleted with the decisions.

A case that passed before and fails now says what is different since then, and who changed it. See [Why a test case fails](api-reference.md#why-a-test-case-fails).

## Release + Environment
A **Release** is a manifest of `{ruleId, version}[]` (plus flows + models). Releases are immutable.

An **Environment** (e.g. `dev`, `staging`, `production`) pins exactly one Release. The Solver API resolves `X-Environment: production` → that release's pinned versions.

## Connection
External system credential (HTTP, Postgres, Redis, Kafka, S3), with values for each environment. Encrypted at rest with `CONNECTION_ENC_KEY`. HTTP and Postgres connections can hold a CA to trust and a client certificate. Used by Flow nodes and AI Agents as model connectors.

## Webhook
Outbound event subscriptions. Events: `execute.success`, `execute.error`, `rule.published`, `monitoring.alert`, more. HMAC-SHA256 signed. Per-rule filtering supported. A message that was not received is tried again for about 21 hours, and every delivery is listed. See [Webhooks](api-reference.md#webhooks).

## API Key
Authenticates the public Solver API (`/api/v1/...`). Created in Studio → Integrations. Sent as `X-API-Key`. A key can be replaced by a new one while the old one still works for up to 30 days; an organization can limit how long a new key lasts.

## Solver headers
Per-call hints sent as `X-Context-<Key>: <Value>` headers. Available to rules via `context` parameter.

## DRD
Decision Requirements Diagram (DMN 1.4). Shows graph of rule→rule and flow→rule dependencies. Rendered at `Monitor → DRD`.

## Audit Log
Every state-changing operation gets an `AuditLog` row with actor, action, target, before/after diff. Browseable at `Monitor → Audit Log`.
