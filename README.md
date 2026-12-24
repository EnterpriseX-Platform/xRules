<div align="center">

# XRules

**The modern, AI-native, self-hostable decision platform.**

Open-source decision rules engine. Run on your VPS. AI-native. Faster than Drools, simpler than Camunda, more flexible than closed-cloud SaaS.

[![License: AGPL-3.0](https://img.shields.io/badge/License-AGPL--3.0-blue.svg)](LICENSE)
[![Status: Beta](https://img.shields.io/badge/Status-Beta-yellow.svg)]()
[![Made with: Rust + TypeScript](https://img.shields.io/badge/Made%20with-Rust%20%2B%20TypeScript-orange.svg)]()

[Quick Start](#quick-start) · [Documentation](#documentation) · [Why XRules](#why-xrules) · [Roadmap](#roadmap)

</div>

---

## What is XRules?

XRules is a **business rules and decision platform** that lets engineering and product teams design, test, deploy, and serve decision logic — without burying it in application code.

You author **rules** (Decision Tables, Trees, Scripting, Lookup, Scorecards, AI Agents, Model Calls), wire them together in **Flows**, attach **JSON Schemas** for typed I/O, **publish** versioned snapshots to environments, and expose them as **REST endpoints with auto-generated OpenAPI** for any client to call.

Every rule call is logged, every version is immutable, every execution is reproducible.

## Why XRules

| | XRules | Drools | Camunda DMN | DecisionRules.io |
|---|---|---|---|---|
| License | AGPL-3.0 | Apache 2.0 | Camunda License | Closed |
| Self-host | ✅ | ✅ | ✅ | ❌ |
| Stack | Rust + TypeScript | Java/JVM | Java/JVM | Closed |
| Modern UI | ✅ Tailwind / RunLoop-style | ❌ Workbench (2010) | ✅ | ✅ |
| AI-native (LLM rule type) | ✅ first-class | ⚠️ via custom | ❌ | ✅ |
| AI authoring assistant | ✅ | ❌ | ❌ | ✅ |
| Scorecard rule type | ✅ | ⚠️ via DRL | ❌ | ❌ |
| Decision Flow editor | ✅ ReactFlow + 22 node types | ⚠️ rule flow | ✅ BPMN | ✅ |
| Auto OpenAPI per rule | ✅ | ❌ | ❌ | ✅ |
| Per-rule versioning + comparison | ✅ | ⚠️ KIE versions | ✅ | ✅ |
| Async Jobs | ✅ | ⚠️ | ✅ | ✅ |
| Standards | DMN 1.4 / PMML 4.4 / JSON Schema 2020-12 / OpenAPI 3.1 | DMN 1.x / DRL | DMN 1.3 / BPMN 2.0 | DMN-aligned |

We are **not** trying to be every BRMS. We are trying to be the one a developer-led team picks because:

- It runs on a $10/month VPS with one Docker Compose command.
- Every rule is JSON-serializable and version-controllable in Git.
- LLM-backed AI Agents are a built-in rule kind, not an afterthought.
- The UI is dense and ergonomic for builders, not click-through wizards for analysts.

## Architecture

```
┌──────────────────┐    ┌──────────────────┐    ┌──────────────────┐
│  xrules-studio   │───▶│  xrules-backend  │───▶│  xrules-engine   │
│  Next.js 14      │    │  Express+Prisma  │    │  Rust (Axum+Tonic)│
│  (port 3000)     │    │  (port 4000)     │    │  (50051 / 50060) │
│  RunLoop theme   │    │  Auth · CRUD ·   │    │  Stateless rule  │
│  monaco · RF     │    │  OpenAPI gen ·   │    │  executor (DMN,  │
│                  │    │  Solver API ·    │    │  Lookup, Tree,   │
│                  │    │  Webhook · Jobs ·│    │  Script, AI)     │
│                  │    │  BI · Test runs  │    │                  │
└──────────────────┘    └────────┬─────────┘    └──────────────────┘
                                 │
                          ┌──────┴──────┐
                          │ PostgreSQL  │
                          └─────────────┘
```

Three services. One PostgreSQL. That's it.

## Quick Start

### Option 1 — Docker Compose (recommended)

```bash
git clone https://github.com/EnterpriseX-Platform/xRules.git xrules
cd xrules
./install.sh          # makes the secrets, builds, starts, says where the first password is

# Open the studio
open http://localhost:3000
```

`./install.sh --demo` also adds demo data, for a try on your own machine. Its accounts have published passwords:

| User | Password | Role |
|---|---|---|
| `admin@example.com` | `admin123`, unless it is your first administrator | Owner |
| `editor@example.com` | `editor123` | Editor |
| `viewer@example.com` | `viewer123` | Viewer |

Upgrades, a reverse proxy, copies of the database: [Installing XRules](docs/deployment/docker.md).

### Option 2 — Local development

Requires: Node 20+, Rust 1.93.1 (rustup takes it from `apps/xrules-engine/rust-toolchain.toml`), Docker (for PostgreSQL only).

```bash
./scripts/setup.sh   # once: packages, database (:5461), tables, demo data
./scripts/dev.sh     # database, engine (:50051 + :50060), backend (:4000), Studio (:3000); Ctrl+C ends them
./scripts/stop.sh    # ends them from another terminal, and the database
```

Or by hand:

```bash
# 1. PostgreSQL (:5461)
docker compose up -d postgres

# 2. Backend (terminal 1)
cd apps/xrules-backend
npm install
cp .env.example .env
npx prisma db push
npm run db:seed
npm run dev          # :4000

# 3. Engine (terminal 2)
cd apps/xrules-engine
cargo run            # :50051 + :50060

# 4. Studio (terminal 3)
cd apps/xrules-studio
npm install
npm run dev          # :3000
```

### Option 3 — Helm (Kubernetes)

Build the images, push them to your registry, then:

```bash
helm install xrules deploy/helm/xrules -n xrules --create-namespace \
  --set global.imageRegistry=registry.example.com \
  --set ingress.enabled=true --set ingress.host=xrules.example.com
```

The chart makes the secrets. The steps and values are in [Installing XRules](docs/deployment/docker.md#kubernetes).

## Concepts

```
Workspace (tenant)
└── Project (domain grouping)
    ├── Folder (5 levels deep)
    │   ├── Rule    ← Decision Table | Tree | Scorecard | Formula
    │   │              | Script | Lookup | AI Agent | Model Call
    │   └── Flow    ← Decision Flow (sync) | Integration Flow (async, Job-backed)
    ├── Connection  (outbound creds: HTTP / DB / Kafka / S3)
    ├── Model       (uploaded ML/PMML/LLM artifacts)
    ├── Dataset     (sample data for batch testing)
    ├── Test Suite  (assertions across rules)
    ├── Scenario    (named what-if input)
    ├── Simulation  (DIFF / REPLAY / SWEEP)
    ├── Release     (immutable snapshot bundle)
    └── Environment (dev / staging / prod — pins one Release)

Workspace-scoped: API Keys, Webhooks, Audit Logs, Members.
```

### Rule Lifecycle

```
DRAFT  →  READY  →  PUBLISHED  →  ARCHIVED
                        │
                        ▼
                   pinned in Environment
                       │
                       ▼
              POST /api/v1/{env}/rules/{slug}/execute
```

Publishing creates an immutable RuleVersion, and the API runs published versions only. An edit starts a new draft that callers do not see until it is published.

## API

## Addresses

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
Tenant codes are lowercase, set at creation and never change; `api, idp, login, settings, p, admin, health, static, _next, _studio, help` are reserved.
Old addresses (`/xrules-api/...`, `/api/{tenant}/{name}/v{n}/...`) answer until the sunset date with `Deprecation`, `Sunset` and `Link` headers; Monitor › API Traffic lists who still calls them.

Rule-level API (internal, `/api/v1`):

```bash
curl -X POST 'https://xrules.example.com/api/v1/rules/discount-tiers/v/3/execute' \
  -H 'X-API-Key: xr_live_…' \
  -H 'X-Strategy: FIRST_MATCH' \
  -H 'X-Correlation-Id: req-123' \
  -H 'X-Audit: true' \
  -H 'Content-Type: application/json' \
  -d '{
    "data": { "customerTier": "platinum", "orderAmount": 1500 }
  }'
```

Returns:

```json
{
  "output": { "discountPercent": 20, "freeShipping": true },
  "duration_ms": 4,
  "version": 3,
  "correlation_id": "req-123"
}
```

Every published rule auto-generates an OpenAPI 3.1 spec at `GET /api/v1/rules/{slug}/openapi.json` (with an API key or a sign-in). Drop it into Swagger UI, Postman, or any code generator.

### SDKs

```ts
// TypeScript
import { XRulesClient } from '@xrules/sdk';

const client = new XRulesClient({ apiKey: process.env.XRULES_KEY });
const result = await client.rules.execute('discount-tiers', {
  customerTier: 'platinum',
  orderAmount: 1500,
});
```

```python
# Python
from xrules import XRulesClient

client = XRulesClient(api_key=os.environ['XRULES_KEY'])
result = client.rules.execute('discount-tiers', {
    'customerTier': 'platinum',
    'orderAmount': 1500,
})
```

## Documentation

- [Quick Start](docs/quick-start.md) — your first rule in 5 minutes
- [Self-hosting Guide](docs/self-hosting.md) — Docker Compose, Helm, environment vars
- [Rule Types](docs/rule-types.md) — when to use Table vs Tree vs Scorecard vs Script vs AI Agent
- [Flow Designer](docs/flows.md) — 22 node types and how to wire them
- [API Reference](docs/api.md) — Solver, Management, BI, Jobs APIs
- [Architecture](docs/architecture.md) — service topology, data model, scaling notes

## Roadmap

| Quarter | Theme | Highlights |
|---|---|---|
| Q1 ✅ | Foundation | DT/Tree/Scoring/Lookup/Script/AI/Model rule types · Flow Designer · Releases · Environments · Solver API |
| Q2 | Production | Multi-region · SSO/SAML (EE) · Connectors marketplace · Approval workflows |
| Q3 | Scale | Cluster mode · Read replicas · Cold storage tier · GDPR data residency |
| Q4 | Ecosystem | VS Code extension · Postman fork · Terraform provider · GitHub App |

## Commercial / Enterprise

XRules core is **AGPL-3.0**. Self-host any business use, modify the code, ship modifications under AGPL.

For commercial deployments that cannot accept AGPL terms (closed-source product embedding, cloud resale), **Enterprise licenses** are available with:

- SSO / SAML / SCIM
- Audit log retention beyond 90 days
- Multi-region high-availability
- Priority support SLA
- Advanced connectors (Snowflake, Oracle DB, SAP)

Contact: enterprise@xrules.dev (placeholder)

## Contributing

We welcome contributions! See [CONTRIBUTING.md](CONTRIBUTING.md).

```bash
# Fork → branch → PR
git clone https://github.com/YOUR-USER/xrules.git
cd xrules
docker compose up -d postgres
cd apps/xrules-backend && npm install && npx prisma db push && npm run db:seed
cd ../xrules-studio && npm install
cd ../xrules-engine && cargo build
```

By contributing, you agree the work will be released under AGPL-3.0.

## Security

If you discover a vulnerability, please email security@xrules.dev rather than opening a public issue. See [SECURITY.md](SECURITY.md).

## License

[GNU Affero General Public License v3.0](LICENSE) — © 2026 XRules contributors.

> ⚖️ **Note on AGPL**: If you run a modified version of XRules **as a service** (i.e. users interact with it over the network), you must offer your users access to the corresponding source code. This is the AGPL "network use" clause. If you only use XRules internally, this does not apply.
