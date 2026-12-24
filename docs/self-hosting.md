# Settings for operators

Settings of the API server (`apps/xrules-backend`), what to do at an upgrade, and what an operator should know about the parts that
call or are called by other systems.

How to install and upgrade: [Installing XRules](deployment/docker.md).

- [Upgrading to this version](#upgrading-to-this-version)
- [Secrets](#secrets) · [Tables and migrations](#tables-and-migrations) · [Who can make an account](#who-can-make-an-account)
- [Version of the program](#version-of-the-program) · [Time zones](#time-zones)
- [Calls to outside addresses](#calls-to-outside-addresses) · [Connections to PostgreSQL](#connections-to-postgresql) · [Certificates of a connection](#certificates-of-a-connection)
- [Webhook deliveries](#webhook-deliveries) · [Webhook triggers](#webhook-triggers)
- [Planned changes and roll backs](#planned-changes-and-roll-backs) · [Removing old decisions](#removing-old-decisions)
- [Known limits](#known-limits)

## Upgrading to this version

Before:

1. Run the test cases of products that work with date fields. An approved rule answers the corrected way at once, without a new
   approval: two dates of eight digits are subtracted as days, and two blank dates give blank and not 0. The changelog has the list.
2. With Docker Compose, look at `.env`. `./install.sh` adds what is needed there, except `XRULES_TZ`.
   - `XRULES_TZ`: without it, times and dates without a zone are read and written in UTC; before, they were in Asia/Bangkok. Set it to keep
     them. It then also moves the day that counts as today, which was the day in UTC: see [Time zones](#time-zones).
   - `POSTGRES_PASSWORD` is needed now. An installation that never had it uses `xrules_secret`: put that in, then change it.
   - `XRULES_BIND=0.0.0.0` keeps the ports open to other machines. Without it they answer on this machine only.
3. [Make a copy of the database](deployment/docker.md#copies-of-the-database). `./install.sh` makes one by itself. It is the only way back:
   see "Going back" below.
4. An installation made with `prisma db push` needs its list of migrations written once. `./install.sh` does it. With
   `docker compose up -d --build` alone the new version stops, and **the API is down until it is done**: see
   [From db push to migrations](deployment/docker.md#from-db-push-to-migrations). With Helm and the manifests in `k8s/` the old pods keep
   running until then.
5. Check that each PostgreSQL database that flows read or write allows 10 connections for each copy of the API, and more where batches
   run: see [Connections to PostgreSQL](#connections-to-postgresql).

During:

6. **Migrate at a quiet time.** One migration needs the table of decisions (`executions`) for itself for a moment. Where another query reads that
   table for long, it waits, and new decisions wait behind it until that query has ended. Another one makes an index on the change history, and
   nothing is written there meanwhile. `./install.sh` stops the API for the migrations, so there callers wait in any case.
7. **Release the engine before the backend, or both together.** An older engine refuses a simulation with limits, with segments, with dates on
   lines or rules, or with date fields in formulas. Such a run then takes the slower way through the API, or does not start when it has one, three
   or four versions, recorded answers or other values of live settings. Answers to callers do not depend on this order.

After, once **every** copy of the server runs the new version, and not before:

8. Give lines or rules their dates, and let products read their decision date from a field. A copy on the older version knows neither: it decides
   with every line and rule, and does not look at the field.
9. Approve the first limit. A copy on the older version decides without it.
10. Save decisions as a data set or as test cases. A copy on the older version shows them to everybody who may open the project, and does
    not leave them out of exports.
11. Turn on "The body may be flat or nested" for an API. A copy on the older version may answer a flat body with 400.
12. Freeze the rules of a project for the first time. A copy on the older version knows no freeze: it takes changes, and makes planned go-lives
    and approved changes of live settings on frozen days.
13. Add the first segment. A copy on the older version counts live decisions and finishes simulations without segments. A simulation with segments
    that ran during the update has to be started again.

What you will see once:

- Saved results of test cases of decision tables that read a date field count as old. Run the cases again; the page of a request does it by itself.
- A test case that fails says why only after it has passed once on the new version. Run the test cases once after the upgrade. A pass on a copy
  of the older version does not count for this.
- Requests compared beside an old system count in the totals only, until **Run every request again** is used.
- People sign in again where `JWT_REFRESH_SECRET` was not set.
- A roll back switches the environment that calls are answered from, also where its short name differs from `XRULES_ENV`, such as
  `production` for `PROD`. Before, it could switch nothing there.

**Going back** means putting back the copy of the database from before the upgrade, then starting the older version. Do not start the older version on
the new database: it answers, but without the limits, the dates of lines and rules and the decision date from a field, and it gives no
sign of it. What was decided and changed since the copy was made is lost.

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

Where the migrations run in the container of the API instead, give that container a startup probe that allows 10 minutes. Otherwise the liveness
probe can stop a long migration half way. The manifests in `deploy/qa` and `deploy/uat` are made like this. With `COMPONENT=all` the jobs there
release the engine before the API; `both` is the API and the Studio, and leaves the engine as it is.

`prisma db push` is for development only: it can drop a column with its data to make the tables match.

## Who can make an account

On a new installation everybody who reaches the sign-in page can make an account, with an organization of its own. Turn "Self sign-up"
off in the settings of the administrator when only invited people should get in.

## Version of the program

Set `XRULES_VERSION` when an image is built (`--build-arg XRULES_VERSION=1.4`); `./install.sh` takes it from git. It is written on
every decision record as `programVersion`, shown as **Program** in the Studio, and returned as `version` by `/health` of the backend
and the engine. Without it both say the version of their package with `-dev` at the end. The evidence pack lists the versions that made the
decisions of its period; records from before have none.

Give every build a version of its own. A test case that fails says **Certain cause** only when the same version ran before and now, and never for a
version that ends in `-dev`, apart from edited expected values.

`/health` answers without a sign-in. Where the version should not be seen from outside, keep that path away from the public address.

## Time zones

| Setting | What it decides |
|---|---|
| Time zone of an organization (Admin › Organization) | Which day "today" is for a decision, and the days in the overview of **Beside the old system**. Other copies of the server read a change within a minute |
| `TZ` of the server | The same two, for an organization without a time zone of its own |
| `DISPLAY_TZ` | How times are written, how a date or time without a zone is read (a planned go-live, the start of a live setting), the first and last day of a freeze, and the days in the figures of manual review. Not used for the decision date |

With Compose, `XRULES_TZ` sets both `TZ` and `DISPLAY_TZ`. When it is not set, both are UTC. The Helm chart sets both from `timeZone`, the manifests in
`k8s/` in the ConfigMap `xrules-config`; there it is Asia/Bangkok unless you change it. Set the one you use before the first decision, and the time zone of each organization.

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

## Connections to PostgreSQL

Database lookup and Write to database keep their connections open and use them again. There is one pool for each connection and
environment, **in each copy of the API and in each worker thread of a batch**. Three copies with the default of 10 can open 30 connections
for one XRules connection. Paged reads of batches and simulations, and the connection test, open one of their own beside the pool.

| Setting | Meaning |
|---|---|
| `XRULES_DB_POOL_MAX` | Most connections of a pool. Default 10, at most 50. `poolMax` in the settings of a connection, set through the API, wins over it |
| `XRULES_DB_POOL_WAIT_MS` | How long a call waits for a free connection, or for a new one to open. Default 10000. After that the step fails; when all are in use the reason is `DATABASE_BUSY` |

An idle connection is closed after 30 seconds, every connection after 30 minutes, and a pool nobody used after 5 minutes. Each use is one
transaction (`BEGIN READ ONLY` ... `ROLLBACK` for a lookup), so a pooler in transaction mode works. A batch with more lookups at the same
time than connections waits, and may fail with `DATABASE_BUSY`: raise `XRULES_DB_POOL_MAX` where that happens. Oracle connections have no pool.

With Compose, write these two settings into `.env`, and `XRULES_BACKGROUND` and `XRULES_LOKI_URL` below as well. With Helm they go into
`backend.extraEnv`, with the manifests in `k8s/` into the ConfigMap `xrules-config`.

## Certificates of a connection

REST API and PostgreSQL connections take these settings for each environment. They are text in PEM form, checked when they are saved, and
stored encrypted with the rest. In the Studio they are under More options of the connection.

| Setting | Meaning |
|---|---|
| `ca` | A certificate authority to trust, beside the ones the server trusts already |
| `clientCert`, `privateKey`, `privateKeyPassphrase` | The certificate XRules shows, and its key. The key and the passphrase are never shown again |
| `ssl` | PostgreSQL: encrypt the connection |
| `verifyCert` | PostgreSQL: check the certificate of the server and its name |

REST calls always check the server; a CA of your own is the way to reach one with its own certificate. The certificates go to the address of
the connection only, not to another one it redirects to.

A PostgreSQL connection that is saved with TLS for the first time checks the server, unless `verifyCert` is `false`. A script that
makes such connections to a server with its own certificate now has to send `ca`, or `verifyCert: false`. One stored earlier goes on without
the check until somebody turns it on or adds a CA; the list of connections says "Server certificate not checked" with the environments
(`uncheckedTls` in the API). In a connection that is one address (`url`), the address says what is done about TLS, until a certificate
or `verifyCert: true` is set beside it: then `ssl...` parts of the address are ignored. Names of certificate files in an address (`sslcert`,
`sslkey`, `sslrootcert`, `sslpassword`) are refused when it is saved.

## Webhook deliveries

Every message to a webhook is a row of `webhook_deliveries`. The body is kept, encrypted, only while it was not received. Rows of received
messages go after 7 days, others after 30. A webhook that asks for `execute.success` adds a row for each call: with heavy traffic this is
the fastest growing of the new tables.

A receiver that is away for long cannot fill the table. For each webhook up to 10,000 messages wait for a later try, and up to 10,000 that failed are
kept; once an hour the failed ones are cut down to the newest 5,000. A message beyond that is still sent once. When it is not received it is
not kept: there is no later try, and **Deliveries** does not show it. Only the server log says so (`[webhook] ... more that do not arrive are not kept`).

`WEBHOOK_DELIVERY_TIMEOUT_MS` (default 10000) is how long one try may take. A server that is stopped waits for the messages it is sending;
later tries go on after a restart, on any copy. Received messages are written once a second, so a crash can lose up to a second of the
list, and a message whose first try was cut off.

What is sent and how to check it: [Webhooks](api-reference.md#webhooks).

## Planned changes and roll backs

The copy of the API server that runs the background work makes planned go-lives and approved changes of live settings when their time
comes. With `XRULES_BACKGROUND=off` on every copy none of this happens.

- A planned go-live looks again when its time comes, and does not happen when the release was revoked, the environment is frozen, the release was
  rolled back in the stage before, something it needs is missing, or it is more than 60 minutes late. Test cases and the go-live checks are not run again.
- While the rules of a project are frozen, a planned go-live and an approved change of a live setting wait. They are made at the first look after the last day,
  within a few minutes after midnight in `DISPLAY_TZ`, or after the freeze was ended. The change history says once that they wait
  (`unit.activate.held`, `live_param.waits`), and a planned go-live leaves a note as well.
- A go-live that waited is late when no copy of the server looked at it for more than 60 minutes across the end of the freeze. Then it does not happen, and is
  reported like any other that was missed. Keep the server running when a freeze ends.
- The 30 minutes after a go-live are judged on their own calls, also when the server stood still when they ended. When they are read more than 60 minutes
  after their end there is an alert and no automatic roll back.
- Each change of live settings is made once, all its values together or none, in the order of the dates. One that fails is tried again
  every minute and does not hold up the others. Settings that were deleted, or are no live settings any more, are listed as skipped.
- Calls, roll backs and emergency reverts use the environment whose short name or name is `XRULES_ENV`, in capitals or not. For `PROD` this
  includes the short name `production`.
- An environment is remembered for up to 3 seconds: another copy of the server may answer from the earlier release that long after a switch.
- What did not happen, and every automatic roll back, is a note for the people who may view that product, model or shared rule, or who may
  release, and a webhook event `monitoring.alert`.

## Removing old decisions

An organization may set how many days its decisions are kept (Admin › Safety, off by default). The copy of the API server
that runs the background work then looks every hour, and deletes finished rows of `executions` 500 at a time, with a short
pause between, for at most 10 minutes. A first clean-up of a large table therefore takes several hours. With
`XRULES_BACKGROUND=off` on every copy nothing is deleted.

The number of days is kept in `system_settings` (`decisions-keep:<organization id>`), and nothing is deleted unless the newest
entry of the change history about it says the same number. Set it on the Safety page or with `PUT /tenant`, not in the database.

Copies go with the decisions, counted from the day of the decision: test cases and rows of data sets made from recorded decisions, samples of
such data sets, and the snapshots that were prepared or made up from such rows. A data set that a run still reads waits for the next pass. The change history
has `dataset.clean` and `case.clean`, and `decisions.delete` says how many copies went when an administrator deleted decisions. What is not
followed is listed under [Known limits](#known-limits).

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

## Known limits

**Deleted decisions.** These stay after a decision is deleted or its period has ended:

- a webhook message that was not received: it is kept encrypted for up to 30 days, and may still be sent by a later try for about 21 hours;
- rows of bulk and simulation runs, and what a model learned from a data set;
- a test case that somebody changed and saved as a new one: it has no mark of the decision, so it is not hidden and can be exported;
- outcome, line, score and reasons in kept backtests and go-live checks.

A flow or a rule that reads a data set of decisions does not ask for the rights of a person.

**Limits.** A limit that is approved while a batch runs does not apply to the rest of it. A flow or a rule of the gateway that changes the
answer after the product is not held against the limits again. The page for limits can be edited in production too, because limits are not
part of a release. A simulation with a limit over a total of a list always takes the way through the API, and does not start then with one, three
or four versions, recorded answers or other values of live settings.

**Freeze of a project.** It holds for the days on the clock of the installation (`DISPLAY_TZ`), also for an organization with another time zone.

- Rules, lines and limits with dates of their own still start and end during it.
- Data fields for data that had none can be added, also as a list. When a rule reads that data already, the type of a new field can change what drafts give, and what
  callers get in an organization that works without approval.
- Whether a release ran in an environment is read from the change history. Where old entries were removed, a release that ran long ago and is newer than the one
  that runs counts as new. Somebody named in the freeze, or with a fix session, can still go back to it.
- A step that skipped a new version of a shared rule does not take it by itself when the freeze ends, only at the next approval of that rule, or when somebody sets the step to the latest version again.
- An ended freeze leaves its entries in the change history and nothing else.

**Segments.** Another copy of the server counts live decisions by the earlier conditions for up to 30 seconds after a change. Those figures are kept apart and do not
mix with the new ones.

- Fewer than 20 requests in a segment, or outside it, are not shown for personal data to people who may not see inputs. This protects one figure. Somebody who may
  add segments can still compare two that differ by one person, or two periods.
- The break-down of a simulation by a field has no such count: it lists the values of a personal field with small numbers too.
- In live decisions personal data is known by the name of a field. One with an unusual name, or one that only a data set marks as personal, is not noticed.
- Names, conditions and the values in them are readable for everybody who may view data, models or products of the project.
- There is no alert by segment, and a segment is no column of the result dashboards.

**Why a test case fails.** The person and time come from the change history, from at most the newest 1,000 entries since the case passed. A change that the system made by itself has no entry there. It has no
person, and when it was made while the cases ran, "Certain cause" can be said although it is only likely. An import of test cases does not say which ones it changed, so it can be named for a case it left alone.
Each result keeps one short mark for everything the case read, and a case that passes keeps them twice.

**Dates.** The go-live checks take earlier results again as long as nothing was changed; that a line starts or ends in between does not
make them old. Lines of tables inside a calculation have no dates. When the database fails before the time zone of an organization was
read for the first time, that one call takes today from the server's zone.

**Beside an old system.** Each call to the address the old system sends to works out what the product answers with now, with several
queries. Send many requests in one call where there are many. The go-live check measures what is live, not a release that waits,
and it does not see a change of a rule in another project that a script calls by a name it works out.

**Files of a project release** hold the values of the environments with the history of the units: notes, and who asked and approved. Look at
who gets such a file.

**Helm.** Turning `postgres.enabled` off in an upgrade without `postgres.externalUrl` leaves the old address in the Secret, which leads to
the database that was removed. The new pods wait and fail while the old ones stay: give the new address.

**Existing installations** keep their ports open to other machines: the first `./install.sh` writes `XRULES_BIND=0.0.0.0` to change nothing. With a reverse
proxy on the same machine, set `127.0.0.1`.
