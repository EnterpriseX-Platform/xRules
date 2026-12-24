# Installing XRules

One machine with Docker Compose, or Kubernetes with Helm. Settings of the API server are in
[Settings for operators](../self-hosting.md).

| Part | Image | Port | Health | What it does |
|---|---|---|---|---|
| `postgres` | `postgres:16-alpine` | 5432 | `pg_isready` | The only place where data is kept |
| `migrate` | `xrules/backend` | | | Makes the tables, or brings them up to the version, then ends |
| `engine` | `xrules/engine` | 50051, 50060 | `/api/v1/health` | Runs the rules (HTTP, gRPC) |
| `ml` | `xrules/ml` | 4600 | `/health` | Trains and scores models; no sign-in of its own |
| `backend` | `xrules/backend` | 4000 | `/health` | The API |
| `studio` | `xrules/studio` | 3000 | `/login` | The web pages |
| `identity` | `xrules/identity` | 4700 | `/healthz` | Sign-in for several applications (optional) |

## One machine

Needs Linux or macOS, Docker Engine 24, Docker Compose 2.20, `openssl`, 4 GB of memory (8 GB to build the images) and 20 GB of disk.

```bash
git clone https://github.com/EnterpriseX-Platform/xRules.git xrules
cd xrules
./install.sh
```

The script asks for the e-mail address of the first administrator, makes the secrets, builds the images and starts everything.
At the end it says where the Studio is. The password is the line `ADMIN_PASSWORD` in `.env`; change it after the first sign-in.
Without a terminal, give the address with `ADMIN_EMAIL=… ./install.sh`.

`.env` holds every secret and is readable by you only. Keep a copy in a safe place, apart from the copies of the database.

The Studio (3000) and the API (4000) answer on this machine only. Before others use them, put a reverse proxy with TLS in front.

`./install.sh --demo` adds the demo data of the [quick start](../quickstart.md). Its accounts have published passwords, so the
script refuses it when other machines can reach the ports.

### By hand

```bash
cp .env.example .env && chmod 600 .env      # then fill in what is empty
docker compose -f docker-compose.production.yml up -d --build
```

Compose stops before it starts anything when `JWT_SECRET`, `CONNECTION_ENC_KEY` or `POSTGRES_PASSWORD` is missing.

### Settings in `.env`

| Setting | Meaning |
|---|---|
| `JWT_SECRET`, `JWT_REFRESH_SECRET`, `CONNECTION_ENC_KEY`, `XRULES_SIGNING_KEY` | See [Secrets](../self-hosting.md#secrets) |
| `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB` | Written into the database when it is first made. Letters and digits only in the password: it becomes part of an address |
| `ADMIN_EMAIL`, `ADMIN_PASSWORD` | The first administrator, made at a start when the address has no account |
| `XRULES_ENV` | What kind of place this is, `UAT` by default. A name that starts with `prod` makes the Studio read-only: changes then come in as releases |
| `XRULES_TZ` | Time zone, for example `Asia/Bangkok`. UTC when it is not set. See [Time zones](../self-hosting.md#time-zones) |
| `XRULES_BIND` | `127.0.0.1` (only this machine) or `0.0.0.0` |
| `XRULES_DB_POOL_MAX`, `XRULES_DB_POOL_WAIT_MS` | Connections to each database that flows read or write, and how long a call waits for one. See [Connections to PostgreSQL](../self-hosting.md#connections-to-postgresql) |
| `XRULES_BACKGROUND` | `off` makes the API answer calls only: jobs, schedules, planned changes, later tries of webhooks and the removal of old decisions stand still |
| `XRULES_LOKI_URL` | Address of a Loki server that gets a line for each decision as well |
| `STUDIO_PORT`, `BACKEND_PORT`, `IDENTITY_PORT` | Ports on this machine: 3000, 4000, 4700 |
| `PUBLIC_APP_URL`, `PUBLIC_BACKEND_URL` | Public addresses of the Studio and of its API. The second is written into the pages: build again after changing it |
| `SSO_ISSUER`, `SSO_CLIENT_ID`, `SSO_CLIENT_SECRET`, `SSO_LABEL`, `SSO_SCOPES`, `SSO_GROUPS_CLAIM` | Sign-in through an OpenID Connect provider |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL`, `LLM_API_KEY` | AI models |

After a change: `docker compose -f docker-compose.production.yml up -d --build`.

## Behind a reverse proxy

One host serves everything. The proxy sends these paths on:

| Path | To | The path becomes |
|---|---|---|
| `/_studio/…` | backend, 4000 | `/…` (without the prefix) |
| `/{organization}/v{number}/…` | backend, 4000 | `/api/{organization}/v{number}/…` |
| `/idp…`, `/{organization}/idp…` | identity, 4700, when it is used | unchanged |
| everything else | studio, 3000 | unchanged |

Set `PUBLIC_APP_URL=https://xrules.example.com` and `PUBLIC_BACKEND_URL=https://xrules.example.com/_studio` in `.env` and build
again. For nginx:

```nginx
server {
  listen 443 ssl;
  server_name xrules.example.com;
  # ssl_certificate …; ssl_certificate_key …;
  client_max_body_size 50m;
  proxy_read_timeout 300s;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  proxy_set_header X-Forwarded-For $remote_addr;

  location /_studio/ { proxy_pass http://127.0.0.1:4000/; }
  location ~ "^/([a-z0-9][a-z0-9-]*)/(v[0-9]+)(/.*)?$" { proxy_pass http://127.0.0.1:4000/api/$1/$2$3$is_args$args; }
  location ~ "^/([a-z0-9][a-z0-9-]*/)?idp(/.*)?$" { proxy_pass http://127.0.0.1:4700; }
  location / { proxy_pass http://127.0.0.1:3000; }
}
```

## Sign-in for several applications

XRules signs people in with their password by itself. The part `identity` is an OpenID Connect provider with the same accounts,
for installations where other applications use the same sign-in:

```bash
./install.sh --identity https://xrules.example.com
```

It needs a public https address that the browser **and** the containers reach, with the paths above. The script makes its
signing key, cookie key and store key, sets the public addresses, and adds `identity` to `COMPOSE_PROFILES` in `.env`.
Administrators are asked for a code from an app on their phone; `OPERATOR_2FA=optional` changes that, except where `XRULES_ENV`
starts with `prod`.

## Upgrade

```bash
cd xrules
git pull
./install.sh
```

The script changes no value in `.env`; it adds what is new. Then it

1. builds the images while the old version keeps running;
2. looks whether the database needs the step in [From db push to migrations](#from-db-push-to-migrations), and does it;
3. stops the API and writes a copy of the database to `backups/`, readable by you only (`XRULES_BACKUP=off` leaves it out);
4. runs the migrations, then starts the new version.

Old copies in `backups/` are yours to remove.

**Do not upgrade with `git pull && docker compose up -d --build` alone** when the tables were made with `prisma db push`, as earlier versions of
the script did. The new version stops at such a database, and the API is down until `./install.sh`, or the baseline by hand, has run.

With several copies, release the engine before the backend or together with it. Wait until every copy of the backend runs the new version before you
use what is new. What to do before, during and after, and how to go back, is in
[Upgrading to this version](../self-hosting.md#upgrading-to-this-version).

## Copies of the database

```bash
# make one
docker compose -f docker-compose.production.yml exec -T postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > xrules.dump

# put one back: everything that is in the database now is replaced
docker compose -f docker-compose.production.yml stop backend
docker compose -f docker-compose.production.yml exec -T postgres sh -c 'dropdb -U "$POSTGRES_USER" --force "$POSTGRES_DB" && createdb -U "$POSTGRES_USER" "$POSTGRES_DB"'
docker compose -f docker-compose.production.yml exec -T postgres sh -c 'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --no-owner --exit-on-error' < xrules.dump
docker compose -f docker-compose.production.yml up -d
```

A copy is of use only with the `CONNECTION_ENC_KEY` of the installation it comes from. When the copy is of an earlier version,
the last command brings its tables up to date; to go back to that version, check its code out first and build.

## From db push to migrations

Earlier versions made the tables with `prisma db push`, which leaves no list of what was done. This version uses migrations, and
refuses such a database until the list is written:

```
[database] This database has tables but no list of its migrations: it was made with "prisma db push".
```

`./install.sh` does this step for you. By hand, after a copy of the database:

```bash
docker compose -f docker-compose.production.yml build
docker compose -f docker-compose.production.yml run --rm migrate node dist/install/database.js baseline --check    # only says what it finds
docker compose -f docker-compose.production.yml run --rm migrate node dist/install/database.js baseline
docker compose -f docker-compose.production.yml up -d
```

It runs the migrations one by one in an empty schema (`xrules_baseline_check`, removed afterwards), compares the tables after each
with yours, and writes down the ones your database already has. Your tables and rows are only read. The user of the database needs
the right to make a schema. Two rules that `db push` never made are added when the rows allow it: one organization per
account, and one place for integrations per organization.

When it says that the tables are not those of any version, nothing was changed. The lines below that message name what differs,
for example a column somebody added. Put those back and run it again. Do not use `prisma migrate resolve` to get past it: the
later migrations expect the tables they were written for.

### Steps db push did not run

Some migrations also move rows. `db push` made their tables and never ran that part. The step lists the ones this concerns. An
installation whose data was made **after** that version has nothing to do. For older data, run those you need, in this order, with the
API stopped and a copy of the database at hand:

| Migration | What it does with rows | Again? |
|---|---|---|
| `20261113150000_tenant_projects`, `20261118130000_row_ids_cuid` | Fill columns that must not be empty, so `db push` could not have kept such rows | Not needed |
| `20261115090000_tenant_integration_hub` | Moves connections, data sets and integration flows from projects to the organization | Not as it is: it also makes the column. Ask first (an issue in the repository) |
| `20261201120000_topic_baselines` | Moves the baselines of products into their own table | Safe |
| `20261201150000_cases_on_their_rule` | Puts test cases of the old suites on their rule | Safe |
| `20261201235000_dedupe_alert_events` | Deletes alerts and notes that were written twice | Safe |
| `20261202020000_tags_collections_views` | Turns folders into tags | Safe |
| `20261202030000_api_operations_spec` | Gives older APIs their public path | Safe |
| `20261222090000_served_versions` | Writes down the approved versions that callers get. Without it some callers can go back to an older published version | Safe, and the one that matters most |
| `20261222100000_product_approved_copy` | Marks products so that their approved copy is made from what is live | Not needed: a product without a copy gets one from what is live |
| `20261223100000_review_people` | Adds the person to requests that wait | Safe |

```bash
docker compose -f docker-compose.production.yml exec -T postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1 -1' \
  < apps/xrules-backend/prisma/migrations/20261222090000_served_versions/migration.sql
```

## When a migration fails

The API does not start, and the old tables stay as the failed migration found them: each one runs as a whole or not at all.

```bash
docker compose -f docker-compose.production.yml logs migrate
```

The log names the migration and the reason. Put the reason right, tell Prisma that the migration is to run again, and start:

```bash
docker compose -f docker-compose.production.yml run --rm migrate npx prisma migrate resolve --rolled-back <name of the migration>
docker compose -f docker-compose.production.yml up -d
```

Or go back: put the copy of the database back and start the version before.

## Changing a secret

| Secret | How |
|---|---|
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | New values in `.env`, then `up -d`. Everybody signs in again. Without `XRULES_SIGNING_KEY` the signature of releases changes with `JWT_SECRET`: release files made before are then taken as unsigned by this installation |
| `POSTGRES_PASSWORD` | In the database first: `docker compose -f docker-compose.production.yml exec postgres sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\password"'`. Then the same value in `.env`, then `up -d` |
| `CONNECTION_ENC_KEY` | The stored passwords of connections cannot be read with another key. Note them, change the key, `up -d`, then type every password in again |
| `ADMIN_PASSWORD` | Used once. Change the password in the Studio |

## Kubernetes

Needs Kubernetes 1.23, Helm 3.8 and ingress-nginx. The images are not published: build them and push them to your registry.

```bash
R=registry.example.com; V=1.0
docker build -f deploy/docker/backend.Dockerfile  -t $R/xrules/backend:$V  --build-arg XRULES_VERSION=$V .
docker build -f deploy/docker/studio.Dockerfile   -t $R/xrules/studio:$V .
docker build -f deploy/docker/engine.Dockerfile   -t $R/xrules/engine:$V   --build-arg XRULES_VERSION=$V apps/xrules-engine
docker build -f deploy/docker/ml.Dockerfile       -t $R/xrules/ml:$V .
docker build -f deploy/docker/identity.Dockerfile -t $R/xrules/identity:$V .      # only with identity.enabled
for i in backend studio engine ml identity; do docker push $R/xrules/$i:$V; done
```

```yaml
# my-values.yaml
global: { imageRegistry: registry.example.com }
backend: { image: { tag: "1.0" } }
studio: { image: { tag: "1.0" } }
engine: { image: { tag: "1.0" } }
ml: { image: { tag: "1.0" } }
admin: { email: you@example.com }
ingress:
  enabled: true
  host: xrules.example.com
  tls: { enabled: true, secretName: xrules-tls }
```

```bash
helm install xrules deploy/helm/xrules -n xrules --create-namespace -f my-values.yaml
helm upgrade xrules deploy/helm/xrules -n xrules -f my-values.yaml
```

The chart makes every secret that is not given, at the first install, and keeps it in the Secret `xrules-secrets`
(`<release>-secrets`). Upgrades leave the values alone, and `helm uninstall` leaves the Secret and the volume of the database. The
password of the first administrator is its key `ADMIN_PASSWORD`. Keep a copy of the Secret in a safe place.

Before each API pod starts, its first container (`database`) runs the migrations; pods that start together wait for each other. Make
a copy of the database before `helm upgrade`. The chart starts the new engine and the new API at the same moment: until all pods are new, some
simulations may be refused. A database made with `db push` needs the baseline once: run
`node dist/install/database.js baseline` in a pod with the new image and the same Secret.

**Tools that only render** (`helm template`, Argo CD, Flux with a diff) cannot see the Secret in the cluster, and would make new
values every time. Give the chart a Secret of your own with `existingSecret`:

| Key | |
|---|---|
| `DATABASE_URL`, `JWT_SECRET`, `CONNECTION_ENC_KEY` | needed |
| `POSTGRES_PASSWORD` | with `postgres.enabled`; the same as in `DATABASE_URL`, whose host is `<release>-postgres` |
| `ADMIN_PASSWORD` | for the first administrator |
| `JWT_REFRESH_SECRET`, `XRULES_SIGNING_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `LLM_API_KEY`, `SSO_CLIENT_SECRET` | optional |
| `SSO_CLIENT_SECRET`, `IDP_SIGNING_KEY` (RSA, PEM), `IDP_COOKIE_KEYS`, `IDP_STORE_KEY` (64 hex characters) | with `identity.enabled` |

**A database of your own**: `postgres.enabled: false` and `postgres.externalUrl`, or `DATABASE_URL` in your Secret. The migrations need
a direct connection, not a pooler that shares connections between transactions.

Without Helm: [k8s/README.md](../../k8s/README.md).

## When something does not work

| What you see | Look at |
|---|---|
| `set it in .env; an installation that never had it uses xrules_secret` | An installation from before `POSTGRES_PASSWORD` was required. Put `POSTGRES_PASSWORD=xrules_secret` in `.env`, start, then change it as above |
| `password authentication failed` in the log of `migrate` | `POSTGRES_PASSWORD` was changed in `.env` only. The database keeps the one it was made with |
| The sign-in page opens and signing in fails with a network error | `PUBLIC_BACKEND_URL` is written into the pages: it must be the address the browser uses. Change it and build again |
| `[secrets] …` in the log of `backend` | [Secrets](../self-hosting.md#secrets) |
| The Studio is read-only | `XRULES_ENV` starts with `prod` |
