# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**XRules v2** — multi-tenant decision management platform with visual rule designer, modeled after `decisionrules.io`. Monorepo using npm workspaces + Turbo.

The system supports:
- **Projects** as domain workspaces, with multiple **Rules** (decision tables/trees/formulas/scripts/lookups/model-calls)
- **Flows** to orchestrate data fetch → transform → call rules → output
- **Input/Output JSON Schemas** validated on every execution
- **Per-rule auto-generated OpenAPI 3.1 specs** (one URL per rule)
- **Versioning + Releases + Environments** (pin a release to dev/staging/prod)
- **Simulation**: version-diff, production-replay, sweep
- **Test Suites + Datasets + Test Cases** (batch + assertion testing)

## Architecture (3 services)

```
xrules-studio (Next.js 14)  →  xrules-backend (Express + Prisma)  →  xrules-engine (Rust)
   thin client                     CRUD + Auth + OpenAPI gen           pure execution
   port 3000                       port 4000                            port 50051 HTTP / 50060 gRPC
```

- **xrules-studio** (`apps/xrules-studio/`): App Router thin client. RunLoop-inspired theme (light default, indigo accent, monospace labels, dot-pattern bg). Multi-tenant routing under `[tenant]/projects/[projectId]/...`. Zustand for auth/project/theme state. TanStack Query for server state. Monaco for schema/JSON editing. ReactFlow for flow designer.
- **xrules-backend** (`apps/xrules-backend/`): Express + TypeScript + Prisma. Single source of truth for the schema. JWT auth (UI), API-Key auth (public Execute API). RBAC via `WorkspaceMember.role`. AES-256-GCM for connection secrets. Routes under `/projects, /rules, /flows, /test-suites, /datasets, /scenarios, /simulations, /releases, /environments, /connections, /api/v1/...`.
- **xrules-engine** (`apps/xrules-engine/`): Rust pure executor (Axum + Tonic). Stateless — receives inline rule/flow definition via gRPC/HTTP and returns output. No DB.

Beside these three: `apps/xrules-ml` (Python model service), `apps/xrules-identity` (sign-in), `apps/xrules-mcp` (drafts from Claude; cannot publish).

**Removed from v1**: separate `ml-engine`, `llm-engine`, `ai-engine`, `pmml-engine` services. Models are now first-class artifacts in `xrules-engine` adapters (Rust → optional Python/R sidecars). Studio's separate `prisma/` is gone — backend owns the schema.

## Build & Dev Commands

```bash
./scripts/setup.sh          # First-time setup (dev DB + deps)
./scripts/dev.sh            # Start all services concurrently
./scripts/stop.sh           # Stop all services
```

### Root (Turbo)
```bash
npm run dev | build | lint       # All apps
npm run db:setup                  # cd backend && prisma generate && db push
npm run db:migrate                # cd backend && prisma migrate dev
npm run db:studio                 # Prisma Studio
```

### Studio (`apps/xrules-studio`)
```bash
npm run dev      # Next dev (port 3000) — Studio is at /
npm run build    # Production build
npm run lint     # ESLint
npm test         # Jest
```

### Backend (`apps/xrules-backend`)
```bash
npm run dev          # tsx watch (port 4000)
npm run build        # tsc
npx prisma generate  # After schema.prisma changes
npx prisma db push   # Sync schema to DB (dev)
npm run db:seed      # Seed demo data
```

### Engine (`apps/xrules-engine`)
```bash
cargo run                       # Dev (50051 HTTP, 50060 gRPC)
cargo test [unit|integration|e2e]
cargo run --bin export_openapi  # Engine's OWN OpenAPI (not per-rule)
```

### Database
```bash
docker-compose up -d postgres   # PostgreSQL on port 5433
# user: xrules / pass: xrules_secret / db: xrulesdb
```

## v2 Entity Hierarchy

```
Workspace (tenant)
└── Project
    ├── Rule              + RuleVersion (immutable snapshots) + RuleDependency (DRD edges)
    ├── Flow              + FlowVersion
    ├── Model             (PMML / ML / LLM artifacts)
    ├── Connection        (HTTP/Postgres/MySQL/Redis/Kafka/S3 — encrypted at rest)
    ├── Dataset           (CSV/JSONL for batch testing)
    ├── TestCase          (per-rule assertion)
    ├── TestSuite + TestSuiteRule + TestRun + TestRunResult
    ├── Scenario          (named what-if input for simulation)
    ├── Simulation        (DIFF | REPLAY | CHAMPION_CHALLENGER | SWEEP)
    ├── Release           (manifest of {ruleId, version}[] + flows + models)
    └── Environment       (dev/staging/prod — pins one Release)
```

Workspace-scoped: `ApiKey`, `Webhook`, `WorkspaceMember`, `AuditLog`, `Execution`.

## Key Conventions

- **Schema source of truth**: `apps/xrules-backend/prisma/schema.prisma`. Studio consumes types via API; never imports `@prisma/client`.
- **TypeScript imports**: `@/*` → `src/*` in studio.
- **Frontend routing**: `/[tenant]/projects/[projectId]/...` — every project nested route lives here. Auth pages at root (`/login`, `/signup`).
- **Rule type values** (10): `DECISION_TABLE | DECISION_TREE | SCORECARD | FORMULA | SCRIPT | LOOKUP | AI_AGENT | MODEL_CALL | RULE_FLOW | NEXT_BEST_OFFER`. (`WORKFLOW` is gone — flows are first-class.)
- **Rule status**: `DRAFT → READY → PUBLISHED → ARCHIVED`. Publish creates a `RuleVersion` snapshot.
- **Execution endpoint**: `POST /api/v1/rules/:id/execute` (current version) or `POST /api/v1/rules/:id/v/:n/execute` (pinned). Auth via `X-API-Key` header.
- **Per-rule OpenAPI**: `GET /api/v1/rules/:id/openapi.json` — generated from `inputSchema` + `outputSchema`.
- **JSON Schema enforcement**: backend validates input via `middleware/schemaValidate.ts` before forwarding to engine. (Subset of JSON Schema 2020-12 — no Ajv dep.)
- **RBAC roles**: `OWNER > ADMIN > MEMBER > VIEWER`. Helper at `services/_access.ts` (`assertWorkspaceAccess`, `assertProjectAccess`).
- **Connection secrets**: AES-256-GCM via `CONNECTION_ENC_KEY` env. Never returned in list/get unless `?reveal=true` and caller is admin.

## Frontend look

IBM Carbon g10; the rules and the shared components are in `docs/ui-foundation.md` (page frame, one primary action top right,
status words and colours, lifecycle bar). Use those components; do not hand-roll headers or status colours. No help-text lines
under titles or fields, icon tiles, greeting cards, spinners or rounded number badges.

## Standards Compliance

- **DMN 1.4** (OMG): Decision Tables, FEEL — partial (in Rust engine).
- **PMML 4.4**: Model upload (R sidecar later).
- **JSON Schema 2020-12**: Input/Output schemas — subset validator in backend.
- **OpenAPI 3.1**: Auto-gen per rule.
- **JSONata / FEEL**: Formula language (planned).

## Environment

`apps/xrules-studio/.env.local`:
```
NEXT_PUBLIC_BACKEND_URL=http://localhost:4000
```

`apps/xrules-backend/.env`:
```
DATABASE_URL=postgresql://xrules:xrules_secret@localhost:5433/xrulesdb
JWT_SECRET=<min-32-chars>
ENGINE_HUB_URL=http://localhost:50051
CONNECTION_ENC_KEY=<random-32-chars>
PORT=4000
```

Optional (LLM features):
```
ANTHROPIC_API_KEY=...    # enables AI Agent rule + AI Assistant chat
OPENAI_API_KEY=...       # alt provider; either one works
```

## Test Users (seeded)

| Username | Password | Roles |
|---|---|---|
| admin | admin123 | Admin |
| editor | editor123 | Editor |
| viewer | viewer123 | Viewer |

## Apps and menus

Read `docs/system-picture.md` first: the whole system in one picture (what the things are, the seven-step path, who may do
what, what is real). Change it in the same commit when you change one of those.

Eight apps (`apps/xrules-studio/src/lib/apps.ts`), shown by team rights: Decision, Model Lab, Approvals, Integration,
Release Center, Monitor, Audit, Admin. The unit of work is a **product** (table `topics`), with steps that hold rules,
flows or links to shared rules.

Each rule type has its own designer in `components/rule/`: `DecisionTableView` (sentences or table), `CalcDesigner` (FORMULA),
`TreeDesigner`, `ScorecardDesigner`, `LookupDesigner`, `ScriptingDesigner`, `RuleFlowDesigner`, `AIAgentDesigner`; model calls
have a panel in the rule page.

## Rights

- `services/_access.ts`: `assertEdit(projectId, user, area, ctx)` and `assertEditItem(type, id, user)` = project role, then the
  team's right in the area. Every new write path uses one of them; `assertProjectAccess(..., 'write')` alone is not enough.
- `services/access.service.ts`: areas, actions, teams (limited to products and projects), custom areas, `can()`.
- Studio: `useCan()` in `lib/perms.ts` gives the same answer, to hide what would be refused.
- Callers of the API get approved versions only (`platform/served.ts`); drafts are for the Studio.

## In-process executors (backend)

`apps/xrules-backend/src/services/execute.service.ts::tryLocalExecutor` handles non-Rust rule kinds:

- `AI_AGENT` → `services/llm.service.ts::callAIAgent` (OpenAI / Anthropic)
- `SCORECARD` → in-file `runScorecard` (attribute/band/threshold)
- `SCRIPT` / `FORMULA` → `services/sandbox.service.ts::runScripting` (Node `vm`)
- `LOOKUP` → in-file `runLookup` (primary-key match)

Other kinds (`DECISION_TABLE`, `DECISION_TREE`) go to the Rust engine via Hub gRPC.

## Webhooks

`services/webhooks.service.ts` — fire-and-forget dispatcher. HMAC-SHA256 signs the body; sends `X-XRules-Signature: sha256=…` and `X-XRules-Event` headers. Retries: 1s / 5s / 30s / 5m / 30m. Events: `execute.success`, `execute.error`. Per-webhook `ruleIds` filter.

## AI Assistant

`services/assistant.service.ts` + `routes/assistant.routes.ts` — `POST /assistant/chat` takes `{projectId, messages[]}` and replies via Anthropic (default) or OpenAI. The system prompt embeds the project's rules + flows so the assistant can answer "what does rule X do" or "generate a Decision Table for Y".

Frontend dock at `components/assistant/AssistantPanel.tsx` is mounted inside `AppShell`. Toggle with the floating Sparkles button or `⌘;` / `Ctrl+;`.

## SDKs

- TypeScript: `sdks/typescript/` — `@xrules/sdk`, exposes `XRulesClient` with `.execute()`, `.batchExecute()`, `.getOpenApi()`.
- Python: `sdks/python/` — `xrules`, exposes `XRulesClient` (sync) + `AsyncXRulesClient` (async, httpx-backed).

Both target the public Solver API (`/api/v1/rules/...`) with `X-API-Key` auth.

## Known gaps

The list with status is in `docs/system-picture.md`, section 6. Tests for the backend run without a database:
`npx tsx --test src/__tests__/<name>.test.ts`; `src/__tests__/fakes.ts` is the in-memory stand-in (people, teams, projects).
