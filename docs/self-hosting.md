# Settings for operators

Settings of the API server (`apps/xrules-backend`) that decide what it may call, and addresses that outside systems use.

How to install and upgrade: [Installing XRules](deployment/docker.md).

## Secrets

| Setting | What it protects | When it is lost or changed |
|---|---|---|
| `JWT_SECRET` | Who is signed in | Everybody signs in again |
| `JWT_REFRESH_SECRET` | The longer sign-in that renews the short one. Not set: made from `JWT_SECRET` | Everybody signs in again |
| `CONNECTION_ENC_KEY` | The passwords of connections, encrypted in the database | They cannot be read any more. Keep a copy |
| `XRULES_SIGNING_KEY` | The signature of releases. Not set: made from `JWT_SECRET`. Installations that take releases from each other need the same one | Releases signed before are not recognized as signed |
| the password in `DATABASE_URL` | The database | The API does not start |

Make each one with `openssl rand -hex 32`. `install.sh`, the Helm chart and `k8s/create-secret.sh` do it, and never show them.

With `NODE_ENV=production` the API looks at them when it starts. A secret that is missing, shorter than 32 characters, or
that stands in this repository (a default, an example, a guide) is named in the log, without its value:

```
[secrets] JWT_SECRET is a value published with the source code or its guides. See docs/self-hosting.md, "Secrets".
```

An installation that runs keeps running; [change the secret](deployment/docker.md#changing-a-secret) at a time that suits you. A **new**
installation is not made with a missing or published one: the step that makes the tables refuses it.
`XRULES_STRICT_SECRETS=true` refuses such a start everywhere; a short one stays a warning.

## Tables and migrations

`node dist/install/database.js migrate` makes the tables or brings them up to the version of the image. It runs before the API, in a
container of its own, and copies that start together wait for each other. The API itself changes no tables. For a database made with
`prisma db push` see [From db push to migrations](deployment/docker.md#from-db-push-to-migrations).

`prisma db push` is for development only: it can drop a column with its data to make the tables match.

## Who can make an account

On a new installation everybody who reaches the sign-in page can make an account, with an organization of its own. Turn "Self sign-up"
off in the settings of the administrator when only invited people should get in.

## Calls to outside addresses

Flows, webhooks, connections, alerts, files and model settings hold addresses that people of an organization write. The
server calls such an address only after it has checked it:

- only `http` and `https` (and the ports of the databases and Kafka brokers of a connection);
- never this server itself, link-local and cloud metadata addresses, multicast addresses, or the installation's own
  services: the hosts of `ENGINE_HUB_URL`, `XRULES_ML_URL`, `DATABASE_URL`, `SSO_ISSUER` and of every other setting
  that ends in `_URL`, the public address included;
- redirects are followed at most five times and each one is checked again.

A refused address is answered with status 400 and "This address cannot be called from here".

| Setting | Meaning |
|---|---|
| `XRULES_OUTBOUND_PRIVATE` | `deny` refuses private networks too (10.x, 172.16-31.x, 192.168.x and the like). Default: allowed, because organizations connect to systems inside their network. |
| `XRULES_OUTBOUND_ALLOW` | Host names, separated by commas, that are let through although they would be refused. Name the public host here when flows or webhooks call this installation's own API. Name only hosts that every organization may call. |
| `NODE_ENV` | `production` refuses addresses of this machine (`localhost`). Any other value lets them through, so that development on one machine works; the installation's own services stay closed. |

The Oracle driver opens its own connections: every host in its connect string is checked before, the hosts a listener
sends it on to are not. Where that matters, limit the outgoing traffic of the server in the network as well.

Portal sign-in (the connector of an organization) may use the hosts of `XRULES_PUBLIC_URL`, `XRULES_PUBLIC_API_URL` and
`SSO_ISSUER`.

## Removing old decisions

An organization may set how many days its decisions are kept (Admin › Safety, off by default). The copy of the API server
that runs the background work then looks every hour, and deletes finished rows of `executions` 500 at a time, with a short
pause between, for at most 10 minutes. A first clean-up of a large table therefore takes several hours. With
`XRULES_BACKGROUND=off` on every copy nothing is deleted.

The number of days is kept in `system_settings` (`decisions-keep:<organization id>`), and nothing is deleted unless the newest
entry of the change history about it says the same number. Set it on the Safety page or with `PUT /tenant`, not in the database.

PostgreSQL uses the space of deleted rows again for new ones; it does not give it back to the disk by itself. The deletion
does not reach copies outside the database: backups, and the lines sent to Loki when `XRULES_LOKI_URL` is set.

## Webhook triggers

A published trigger flow of type webhook is started with

```
POST {API address}/hooks/{organization}/{trigger}
X-Hook-Token: {secret of the trigger}
```

`{organization}` is the organization's short name in its web address, `{trigger}` the short name of the flow. The address
without the organization (`/hooks/{trigger}`) keeps working for callers set up earlier, but only while one published
trigger of the whole installation has that short name; otherwise it answers 404. Move such callers to the new address.
