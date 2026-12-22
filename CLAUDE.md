# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**XRules v2** — multi-tenant decision management platform with visual rule designer, modeled after `decisionrules.io`. Monorepo using npm workspaces + Turbo.

The system supports:
- **Projects** hold **Products**: steps with **Rules** (ten kinds), flows and links to shared rules
- **Flows** to orchestrate data fetch → transform → call products and rules → output; **APIs** publish them
- **JSON Schemas** checked on the request and answer of published API operations; a rule called by its own name is not checked
- **Per-rule auto-generated OpenAPI 3.1 specs** (one URL per rule)
- **Approval, Versions, Releases, Environments** (a release of the project or of one unit, pinned to a stage of the promotion path)
- **Simulation** over data sets: version compare, replay, sweep, optimise, champion / challenger
- **Test cases** on rules, products, flows and API operations; results on one page

## Architecture (3 services)

```
xrules-studio (Next.js 14)  →  xrules-backend (Express + Prisma)  →  xrules-engine (Rust)
   thin client                     CRUD + Auth + OpenAPI gen           pure execution
   port 3000                       port 4000                            port 50051 HTTP / 50060 gRPC
```

- **xrules-studio** (`apps/xrules-studio/`): App Router thin client. IBM Carbon g10, light only. Addresses are `/{tenant}/p/{projectId}/...`; `src/middleware.ts` takes the tenant off and `next.config.js` maps `/p/...` to the pages in `src/app/(app)/projects/[projectId]/`. Zustand for auth/project state. TanStack Query for server state. Monaco for schema/JSON editing. ReactFlow for flow designer.
- **xrules-backend** (`apps/xrules-backend/`): Express + TypeScript + Prisma. Single source of truth for the schema. JWT auth (UI), API-Key auth (public Execute API). Rights = project role + team right (see Rights). AES-256-GCM for connection secrets. Routes in `src/routes/index.ts`: `/platform/...` (products, data, approvals, units, simulation, monitor), `/projects, /rules, /flows, /models, /datasets, /simulations, /releases, /environments, /connections, /webhooks`, and the public API under `/api/...`.
- **xrules-engine** (`apps/xrules-engine/`): Rust pure executor (Axum + Tonic). Stateless — receives inline rule/flow definition via gRPC/HTTP and returns output. No DB.

Beside these three:
- `apps/xrules-ml`: Python model service (prepare, train, predict, PMML), port 4600, called by the backend only (`XRULES_ML_URL`)
- `apps/xrules-identity`: OpenID Connect sign-in for xRules accounts, port 4700, its own schema in the same database
- `apps/xrules-mcp`: MCP server for drafts from Claude; cannot publish

Other folders: `tools/loadtest` (k6 load test of the decision API), `e2e` (Playwright), `sdks`, `deploy` and `k8s`, `scripts`.

**Removed from v1**: separate `ml-engine`, `llm-engine`, `ai-engine`, `pmml-engine` services. Models are trained and run by `apps/xrules-ml`; the backend keeps their versions and artifacts (`ModelVersion`) and calls it directly, not through the engine. Studio's separate `prisma/` is gone — backend owns the schema.

## Build & Dev Commands

```bash
./scripts/setup.sh          # First-time setup (dev DB + deps)
./scripts/dev.sh            # Database, engine, backend and Studio together (Ctrl+C ends them)
./scripts/stop.sh           # Ends what dev.sh started, and the database
```

### Root (Turbo)
```bash
npm run dev | build | lint       # The npm apps only (no engine, no xrules-ml)
npm run db:setup                  # cd backend && prisma generate && db push
npm run db:migrate                # cd backend && prisma migrate dev
npm run db:studio                 # Prisma Studio
```

### Studio (`apps/xrules-studio`)
```bash
npm run dev      # Next dev (port 3000) — Studio is at /
npm run build    # Production build
npm run lint     # ESLint
npm test         # every *.test.ts(x) with tsx (scripts/run-tests.mjs); npm test -- approvals picks files
```

### Backend (`apps/xrules-backend`)
```bash
npm run dev          # tsx watch (port 4000)
npm run build        # tsc
npx prisma generate  # After schema.prisma changes
npx prisma db push   # Sync schema to DB (dev)
npm run db:seed      # Seed demo data
npm test             # as in the Studio; no database needed
```

### Engine (`apps/xrules-engine`)
```bash
cargo run --bin xrules-engine   # Dev (50051 HTTP, 50060 gRPC)
cargo test [unit|integration|e2e]
cargo run --bin export_openapi  # Engine's OWN OpenAPI (not per-rule)
```

### Database
```bash
docker compose up -d postgres   # PostgreSQL on port 5461
# user: xrules / pass: xrules_secret / db: xrulesdb
```

## v2 Entity Hierarchy

```
Workspace (tenant)
└── Project
    ├── Topic             (a product: ordered steps, settings, approved copy)
    ├── Rule              + RuleVersion (immutable snapshots) + RuleDependency; in a product, or shared (`library`)
    ├── Flow              + FlowVersion
    ├── ApiSpec           + ApiOperation (each operation is a flow)
    ├── VocabularyTerm, ValueSet, ReasonCode, ProductSetting
    ├── Model             + ModelVersion
    ├── Connection        (Oracle/HTTP/Postgres/MySQL/Redis/Kafka/S3 — encrypted at rest)
    ├── Dataset           + DatasetSnapshot + DatasetRow
    ├── TestCase          (on a rule, product, flow or operation)
    ├── Simulation        (DIFF | REPLAY | CHAMPION_CHALLENGER | SWEEP | OPTIMISE), Experiment (champion / challenger)
    ├── ReviewRequest     (every request for approval)
    ├── Release           (of the project, or of one unit)
    └── Environment       (one release, plus releases of single units)
```

Workspace-scoped: `ApiKey`, `Webhook`, `WorkspaceMember`, `AuditLog`. `Execution` belongs to the rule, flow or project it ran.

## Key Conventions

- **Schema source of truth**: `apps/xrules-backend/prisma/schema.prisma`. Studio consumes types via API; never imports `@prisma/client`.
- **TypeScript imports**: `@/*` → `src/*` in studio.
- **Frontend routing**: the address is `/{tenant}/p/{projectId}/...`; the files are in `src/app/(app)/projects/[projectId]/...`. Write links without the tenant (`/p/...`): the link and router shims add it. Organization pages have short addresses (`/apis`, `/connections`, `/monitor`) in `next.config.js`. Auth pages at root (`/login`, `/signup`).
- **Rule type values** (10): `DECISION_TABLE | DECISION_TREE | SCORECARD | FORMULA | SCRIPT | LOOKUP | AI_AGENT | MODEL_CALL | RULE_FLOW | NEXT_BEST_OFFER`. (`WORKFLOW` is gone — flows are first-class.)
- **Rule status**: `DRAFT → READY → PUBLISHED → ARCHIVED`. Publish creates a `RuleVersion` snapshot.
- **Execution endpoint**: `POST /api/v1/rules/:id/execute` (latest approved version, never a draft) or `POST /api/v1/rules/:id/v/:n/execute` (pinned to a published version). Published APIs: `POST /{tenant}/v{n}/decisions/{name}`, beside `/scores`, `/predictions` and `/outcomes`. Auth via `X-API-Key` header.
- **Per-rule OpenAPI**: `GET /api/v1/rules/:id/openapi.json` — generated from `inputSchema` + `outputSchema`.
- **JSON Schema enforcement**: requests and answers of published API operations are checked with Ajv (`utils/ajv.ts`, used in `routes/gateway.routes.ts` and `platform/gateway-flow.ts`). `middleware/schemaValidate.ts` is not used.
- **Roles**: organization `OWNER > ADMIN > INTEGRATOR > MEMBER > VIEWER`; project `ADMIN > EDITOR > VIEWER`. Teams add rights by area (see Rights). To read: `assertProjectAccess` or `assertView`; to change: `assertEdit` or `assertEditItem`, all in `services/_access.ts`.
- **Connection secrets**: AES-256-GCM via `CONNECTION_ENC_KEY` env. Never returned in list/get unless `?reveal=true` and caller is admin.

## Frontend look

IBM Carbon g10; the rules and the shared components are in `docs/ui-foundation.md` (page frame, one primary action top right,
status words and colours, lifecycle bar). Use those components; do not hand-roll headers or status colours. No help-text lines
under titles or fields, icon tiles, greeting cards, spinners or rounded number badges.

## Standards Compliance

- **DMN 1.4** (OMG): Decision Tables, FEEL — partial (in Rust engine).
- **PMML 4.4**: upload and prediction in `apps/xrules-ml` (`pmml.py`).
- **JSON Schema 2020-12**: Input/Output schemas — Ajv on published API operations.
- **OpenAPI 3.1**: Auto-gen per rule.
- **Formulas**: xRules' own expressions over the project's words (`services/sandbox-expr.ts`). FEEL only as a subset for DMN tables in the engine; no JSONata.

## Environment

`apps/xrules-studio/.env.local`:
```
NEXT_PUBLIC_BACKEND_URL=http://localhost:4000
```

`apps/xrules-backend/.env`:
```
DATABASE_URL=postgresql://xrules:xrules_secret@localhost:5461/xrulesdb
JWT_SECRET=<min-32-chars>
ENGINE_HUB_URL=http://localhost:50051
CONNECTION_ENC_KEY=<random-32-chars>
PORT=4000
```

Optional:
```
XRULES_ML_URL=http://localhost:4600   # model service (this is the default)
# AI models are set under Admin › AI models. Without that, the first of these is used:
LLM_BASE_URL=... LLM_MODEL=... LLM_API_KEY=...   # own OpenAI-compatible server
ANTHROPIC_API_KEY=...
OPENAI_API_KEY=...
```

## Test Users (seeded)

Organization `xrules`. Sign in with the username or the e-mail address (`admin@example.com`).

| Username | Password | Organization role |
|---|---|---|
| admin | admin123 | OWNER |
| editor | editor123 | MEMBER |
| viewer | viewer123 | VIEWER |

## Apps and menus

Read `docs/system-picture.md` first: the whole system in one picture (what the things are, the way of a product to
live: seven steps while it has no rules, then the tabs Rules, Test, Approval, Go live; who may do what; what is real). Change it in the same commit when you change one of those.

Eight apps (`apps/xrules-studio/src/lib/apps.ts`), shown by team rights: Decision, Model Lab, Approvals, Integration,
Release Center, Monitor, Audit, Admin. The unit of work is a **product** (table `topics`), with steps that hold rules,
flows or links to shared rules.

Each rule type has its own designer in `components/rule/`: `DecisionTableView` (sentences or table), `CalcDesigner` (FORMULA),
`TreeDesigner`, `ScorecardDesigner`, `LookupDesigner`, `ScriptingDesigner`, `RuleFlowDesigner`, `AIAgentDesigner`; model calls
have a panel in the rule page.

## Rights

- `services/_access.ts`: `assertEdit(projectId, user, area, ctx)` and `assertEditItem(type, id, user)` = project role, then the
  team's right in the area. Every new write path uses one of them; `assertProjectAccess(..., 'write')` alone is not enough.
- Shared reasons, data fields and lists stay editable while a product waits: their edits go through `useSentAgain`
  (`components/vocab/SentAgain.tsx`), which tells first which requests become invalid. Never block them.
- `platform/model-changes.ts` decides whether a model or offer set is in use; what waits for approval with it counts.
- Go-live thresholds: `LIMITS` in `platform/gate.ts` names each with its check, unit and standard value; the team of the check owns it.
- `services/access.service.ts`: areas, actions, teams (limited to products and projects), custom areas, `can()`.
- Studio: `useCan()` in `lib/perms.ts` gives the same answer, to hide what would be refused.
- Callers of the API get approved versions only (`platform/served.ts`); drafts are for the Studio.

## In-process executors (backend)

`apps/xrules-backend/src/services/execute.service.ts::tryLocalExecutor` runs these in the backend:

- `AI_AGENT` → `services/llm.service.ts::callAIAgent`
- `SCORECARD` → `runScorecard`; `LOOKUP` → `runLookup` (match on the key column)
- `SCRIPT` → `services/sandbox.service.ts::runScripting` (a process of its own)
- `FORMULA` → `runFormula` (expressions are read, not run as code)
- `MODEL_CALL` → `platform/ml.ts::predict` (`apps/xrules-ml`)
- `NEXT_BEST_OFFER` → `platform/adaptive.ts::decide`
- `RULE_FLOW` → `services/flow-runtime.service.ts::runFlow`
- `DECISION_TREE` with a `root` → `runDecisionTree`
- `DECISION_TABLE` with "or" groups, reason codes, `EVALUATE_ALL`, or conditions the engine reads differently → the table evaluator of the backend

Other tables and trees go to the Rust engine over HTTP (`POST {ENGINE_HUB_URL}/api/v1/execute`). When the engine does not answer, a caller gets an error; only Studio runs go on without it.

## Webhooks

`services/webhooks.service.ts` — fire-and-forget dispatcher. HMAC-SHA256 signs the body; sends `X-XRules-Signature: sha256=…` and `X-XRules-Event` headers. Five tries, with waits of 1s / 5s / 30s / 5m; a 4xx other than 408 and 429 is not tried again. Events sent: `execute.success`, `execute.error`, `flow.success`, `monitoring.alert`. Per-webhook `ruleIds` filter.

## AI Assistant

`services/assistant.service.ts` + `routes/assistant.routes.ts` — `POST /assistant/chat` takes `{projectId, topicId?, messages[]}` and answers with the model set under Admin › AI models (else the one from the environment). `POST /assistant/task` explains a case, drafts a rule from a policy sentence or sums up failing tests of a product. The system prompt embeds the project's rules + flows.

The panel `components/assistant/AssistantPanel.tsx` is mounted inside `AppShell`. Open it with **Assistant** in the top bar or `⌘;` / `Ctrl+;`.

## SDKs

- TypeScript: `sdks/typescript/` — `@xrules/sdk`, exposes `XRulesClient` with `.execute()`, `.batchExecute()`, `.getOpenApi()`.
- Python: `sdks/python/` — `xrules`, exposes `XRulesClient` (sync) + `AsyncXRulesClient` (async, httpx-backed).

Both target the public Solver API (`/api/v1/rules/...`) with `X-API-Key` auth.

## Known gaps

The list with status is in `docs/system-picture.md`, section 6. Tests for the backend run without a database:
`npx tsx --test src/__tests__/<name>.test.ts`; `src/__tests__/fakes.ts` is the in-memory stand-in (people, teams, projects).
