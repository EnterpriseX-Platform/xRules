# Quickstart

Get a self-hosted XRules instance running on your machine.

## Prerequisites

- Docker Engine 24 + Docker Compose 2.20, `git` and `openssl` (recommended), OR
- Node.js 20+, Rust 1.93.1 (rustup takes it from `apps/xrules-engine/rust-toolchain.toml`), PostgreSQL 15+ for source install

## Option A — Docker Compose (recommended)

```bash
git clone https://github.com/EnterpriseX-Platform/xRules.git xrules
cd xrules
./install.sh
```

The script asks for the e-mail address of the first administrator, makes the secrets, builds and starts everything. The first time takes 10 to 20 minutes. Open the Studio at http://localhost:3000 and sign in with that address; the password is the line `ADMIN_PASSWORD` in `.env`. Change it after the first sign-in.

For a try with demo data on your own machine: `./install.sh --demo`. Its accounts (`admin@example.com` / `admin123`, `editor@example.com` / `editor123`, `viewer@example.com` / `viewer123`) have published passwords. If you made `admin@example.com` your first administrator, it keeps the password in `.env`.

## Option B — From source

```bash
git clone https://github.com/EnterpriseX-Platform/xRules.git xrules
cd xrules
./scripts/setup.sh   # once: packages, database (5461), tables, demo data
./scripts/dev.sh     # database, engine (50051/50060), backend (4000), Studio (3000); Ctrl+C ends them
./scripts/stop.sh    # ends them from another terminal, and the database
```

## First rule

1. **Studio → Projects → New Project** — name it "demo".
2. **Build → Rules → New Rule** — pick **Decision Table**.
3. Add 2 input columns (`amount`, `country`), 1 output column (`decision`), and a row:
   `amount > 1000 ∧ country = "US"` → `"approve"`.
4. **Publish** — version 1 is now executable. Someone else approves it first, unless approval is switched off in Organization settings. Later edits reach callers when they are published too.
5. **Integrate → API Keys → New** — create a key.
6. **Test it:**

```bash
curl -X POST http://localhost:4000/api/v1/rules/<rule-slug>/execute \
  -H 'Content-Type: application/json' \
  -H 'X-API-Key: <your-api-key>' \
  -d '{"input": {"amount": 1500, "country": "US"}}'
# → { "output": { "decision": "approve" }, "duration_ms": 12, "version": 1, ... }
```

## SDKs

- [TypeScript / JavaScript](../sdks/typescript/README.md) — `npm install @xrules/sdk`
- [Python](../sdks/python/README.md) — `pip install xrules`

## Next steps

- [Concepts](concepts.md) — projects, rules, flows, releases, environments
- [Architecture](architecture/overview.md) — service boundaries
- [Installing](deployment/docker.md) — one machine or Kubernetes, upgrades, reverse proxy
- [User guide](user-guide.md) — one page for each task

## Configuration

Required environment variables:

| Var | Service | Notes |
|---|---|---|
| `DATABASE_URL` | backend | Postgres URL |
| `JWT_SECRET` | backend | min 32 chars |
| `CONNECTION_ENC_KEY` | backend | 32 chars, encrypts connection secrets |
| `ENGINE_HUB_URL` | backend | default `http://localhost:50051` |
| `ANTHROPIC_API_KEY` | backend | optional — enables AI Agent + AI Assistant |
| `OPENAI_API_KEY` | backend | optional — alt to Anthropic |
| `NEXT_PUBLIC_BACKEND_URL` | studio | default `http://localhost:4000` |

Full reference in `.env.example`.
