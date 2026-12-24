# Changelog

All notable changes to XRules will be documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Upgrade notes

The order of the steps, with the reasons, is in `docs/self-hosting.md` ("Upgrading to this version", "Known limits"). Some entries below have a note of their own: look for the word "upgrading".

Before:

- **Run the test cases before upgrading**, of products that use what is named first under Fixed, above all date fields in formulas: an approved rule answers the corrected way at once, without a new approval
- **Set `XRULES_TZ` with Compose.** Without it, times and dates without a zone are read and written in UTC, no longer in Asia/Bangkok. To keep the old display put `XRULES_TZ=Asia/Bangkok` into `.env`; it then also moves the day that counts as today. `./install.sh` does not add it
- `POSTGRES_PASSWORD` is needed in `.env`. An installation that never had it uses `xrules_secret`: put that in, then change it (`./install.sh` puts it in by itself). If `admin@example.com` still has the published password, change that too
- **An installation made with `prisma db push` needs its baseline.** The tables now come from migrations. `./install.sh` writes the baseline by itself, then makes a copy of the database and runs the migrations. By hand, make the copy first. With `docker compose up -d --build` alone the new version stops and says what to run, and **the API is down until then**: see "From db push to migrations" in `docs/deployment/docker.md`
- **Keep the copy of the database: it is the only way back.** The older version starts on the new database and answers, but without limits, dates of lines and rules, and the decision date from a field. Going back means putting the copy back
- Check that the databases that flows read or write allow 10 connections for each copy of the API, and more where batches run (`XRULES_DB_POOL_MAX`)
- A script that makes PostgreSQL connections with `ssl: true` to a server with its own certificate now has to send `ca`, or `verifyCert: false`
- The Kubernetes manifests in `k8s/` are written anew; those before did not start. Nothing of them is taken over

During:

- **Migrate at a quiet time.** Eight migrations, `20261224150000` to `20261224210000`, add tables, columns and indexes. They can be run again without harm. One needs a short lock on `executions`: behind a long query on that table, new decisions wait until the query ends. Another holds up what is written to the change history while it makes an index
- **Release the engine before the backend, or both together.** An older engine refuses a simulation with limits, with segments, with dates on lines or rules, or with date fields in formulas. Such a run then takes the slower way through the API, or does not start when it has one, three or four versions, recorded answers or other values of live settings

After:

- **Wait until every copy of the server runs the new version** before you give lines or rules dates, read a decision date from a field, approve a first limit, save decisions as a data set or test cases, turn on "The body may be flat or nested", freeze a project or add a first segment. A copy on the older version decides without the dates, the field and the limits, shows and exports recorded decisions, refuses a flat body, takes changes and go-lives of a frozen project, and counts without segments. A simulation with segments that ran during the update has to be started again
- **Run the test cases once after upgrading.** A case that fails says why only after it has passed once with this version. Saved results count as old once where the case runs a decision table that reads a date field, and where they are from a version that did not keep what a result ran on
- Requests compared beside an old system before this version count in the totals only: **Run every request again** brings them into the tables by result and by rule and into the go-live check
- In an installation whose served environment has another short name than `XRULES_ENV`, such as `production` for `PROD`, a roll back now switches that environment; before, it could switch nothing

### Added

- **Limits**: what no decision of a product, or of any product of a project, may do, for example an approved line above a fixed amount. A limit is recorded, or it changes the decision to the outcome of its reason, and then only to a stricter one. It is approved by a different person like any other change, can start on a date, and holds for every way a product is decided, also in older releases and challengers. **Try on live decisions** shows what it would have done in the last 30 days; who may not see the inputs of decisions can try a condition on results only. An enforced limit that cannot be worked out gives no decision, and in a simulation or a batch an error row, for a draft too. A limit stays with its product: a `PATCH` that names another product or project is refused with 400. Monitoring counts the decisions that broke each limit, an alert can fire at the first one, and a simulation shows for each version how many broke a limit and how many a limit changed
- **Manual review**: monitoring shows the share of decisions left to a person and the busiest day beside the number of reviews possible a day. An alert can watch today's number, and a simulation shows the share and the cases on a usual day for each version
- **Segments of a project.** Data has a tab Segments: a name for the requests that meet a few conditions, such as "New customers" or "Large loans" (up to 20 conditions that all hold, up to 20 segments a project). They are used again in three places:
  - **Simulation**: up to 4 under Measures, More options, Break down by. The results show for each version the approval rate and the average limit in the segment and outside it. A run keeps the conditions it was started with
  - **Data sets**: "Save as data set" in Decision traces can take only the decisions of a segment. "Take a sample" on a data set, or on a file uploaded for a simulation, makes a data set with the first or random rows, all or those of a segment
  - **Live decisions**: a table with the share, approval rate and average limit of each segment, now and before. A segment that is new or was changed is counted from then on, and the table says since when
- **A segment that reads personal data shows no figures** to people who may not see the inputs of decisions while fewer than 20 requests are in it or outside it
- **Why a test case fails.** A case that passed before and fails now says what changed since: the rule, flow, list, setting, reason, model, data set, limit, order of the steps, day, or the case itself. Each change shows who made it last and when, and opens that entry of the change history. The word "Certain" is used only when everything that can change the answer was compared, one thing differs and nothing new is read beside it, or when only the expected values were edited and the old ones still come; otherwise it says "Likely"
- **Freeze a project.** An administrator of a project can freeze its rules from one day to another, for instance while its answers are compared with those of the system it moves from. Rules, decision flows, products, reasons, lists, settings, limits, models and the plain values of an environment stay as they are, and no new release goes live, also not through a bundle, git, the assistant or MCP. New data fields can be added, one by one or as a list; a list waits when it holds a name that is taken or data that has a field already, and so does a single field for such data. The refusal says from when to when, why, and who may change rules all the same. Rolling back one part, the automatic roll back and fix sessions always work; a roll back of the whole project is refused only when it goes to a newer release that never ran. A model version that was live before can go live again, a bundle with nothing but integration flows, APIs and test cases can be imported, and monitoring, alerts, test cases, data sets, simulations and running beside the old system go on
- **What waits for a freeze goes live after it.** A planned go-live, or a change of a live setting that was approved before, says until when it waits and is made after the last day. A partial rollout keeps its share until then
- API: `/platform/segments` and `/platform/segments/sample`, `named` in `POST /platform/sim-runs`, `segment` in `POST /platform/explore/decisions/data-set`, `segments` in `GET /platform/monitor/live`; `GET /platform/tests/{id}/cause`; `GET`, `PUT` and `DELETE /projects/{id}/freeze` with the error `PROJECT_FROZEN` (409). New in the change history: `segment.create`, `segment.update`, `segment.delete`, `dataset.sample`, `project.freeze`, `project.unfreeze`, `unit.activate.held` and `live_param.waits`
- The change history opens an entry named in its address (`?entry=`)
- **Dates on the lines of a decision table and on a whole rule** ("Valid from", "Valid until", both included). They are read against the decision date, so a case of last year is decided with the lines of last year. A product goes on without a rule outside its days and says so in its steps; such a rule or scorecard called by itself, by a flow or by a script answers 409 `NOT_IN_FORCE`, on published APIs too. The dates are in the menu of a line, in Excel and CSV, in the table checks, in version compare and in the approval sentences
- **Decision date from a data field.** A product can read its decision date from a date or text field of the request. When the field is blank and the product has no fixed date, or when it holds no date, the request is refused with 422 `NO_DECISION_DATE`, on published APIs too, and never decided with today by accident. The OpenAPI documents name both answers
- **A simulation for a chosen day** ("Decision date" under More options, `decisionDate` in `POST /platform/sim-runs`)
- **A time zone for the organization**: "today" is the day there. Without one it is the time zone of the server, as before
- **Recorded decisions as a data set or as test cases** (Decision traces, menu): the answered calls of one product in up to 366 days, by outcome and reason, the latest or a random pick; or up to 200 chosen ones, each as a case that expects what was answered. Personal data that no rule reads is hidden. Both work in production, and as `POST /platform/explore/decisions/data-set` and `/cases`. Only calls of the product itself can be saved, not those through a flow or a published API, and no decision of a challenger as a case
- **Beside the old system: the match by result and by rule**, the most differences first. **Show steps** runs one request again and shows every step, without keeping anything. **Set baseline** keeps what the old system has answered by now; a request that it answers otherwise later is listed with both values, also in the workbook of the differences
- **Go-live check "Match with the old system"** for a product that runs beside another one: at least 100 requests answered by what is approved now, and at least 95% of them the same or accepted by a person. It does not block unless the team that owns it says so, both numbers can be changed, and it is worked out anew at every run
- **Import: pair your words with the names of the old system on the page**, for a strategy XML added to a project. Names written alike are suggested; a person chooses the name and whether it is an input or an answer. A JSON field map can still be dropped, and keeps what it says about values
- **Conversion report as a workbook, and sign-off of an import.** The report has the parts of the file and what became of them, the results by field, rule and reason, the differences and every sign-off. Somebody other than the person who imported it accepts the import or returns it with a reason; the entry stands in the audit log, and the page says when the results changed since
- **KS, Gini and the bad rate of the approved** on backtests and bulk runs whose rows say who turned bad, with the gap to the expected bad rate, worked out as in the go-live checks
- **Deliveries of a webhook**: what was sent, how it went and when the next try is. A message that was not received is tried 8 times over about 21 hours (after 10 seconds, 1, 5 and 30 minutes, 2, 6 and 12 hours), also after a restart, and can be sent again by hand. For each webhook up to 10,000 messages wait and up to 10,000 that failed are kept, cut down to the newest 5,000 every hour; beyond that a message is sent once and not kept, and only the server log says so. "Send a test" sends one message that says it is a test. New headers `X-XRules-Delivery-Id` (the same on every try), `X-XRules-Timestamp` and `X-XRules-Signature-V2` over the time and the body; the headers of before are unchanged
- **Replace an API key**: a new key with the same limits, while the old one goes on working for 0 to 30 days (7 unless another number is given). The new key reads back the decisions of the old one. A key can be replaced again when its new key was deleted
- **Most days an API key may last** (Admin › Safety), empty for no limit. A limit changes no key there is. Creating, changing and replacing a key are in the change history
- **Private CA and client certificate** for REST API and PostgreSQL connections, per environment. They are checked when they are saved: a wrong key, a missing passphrase or a certificate that ended is said at once
- **Body flat or nested**, as a choice of an API operation: dotted names and nested objects are both accepted and put into the shape the API declares, also in batches, test cases and bulk runs. A name with two possible places, or a field sent twice with different values, answers 400 and says which. Turning it on is no breaking change; turning it off is one
- **Refuse an empty key**, as a choice of a Write to database step: nothing is written, and the call answers 400 `EMPTY_KEY` when the key came with the request
- **A note on promote, change of release, go-live and roll back.** It is kept in the change history and with the release, with the go-live checks that were passed, who asked and who approved. Who approves a promotion or a go-live sees these checks in the request
- **A planned go-live can be cancelled before its time.** One that did not happen, and an automatic roll back, are told to the people of the project who may see that part, and to webhooks for `monitoring.alert`
- **The version of the program on every decision record**, on the page of a call and in `/health` of the backend and the engine. The evidence pack lists the versions that made the decisions of its period
- **The change history can be narrowed to a person and to one item**
- **An install that holds every part**: `./install.sh` makes the secrets, builds and starts the Studio, the API, the engine, the model service and PostgreSQL on one machine, and says where the first password is. `--identity https://…` adds sign-in for several applications, `--demo` the demo data
- **A Helm chart** (0.2.0, `deploy/helm/xrules`) with every part. It makes its secrets at the first install and keeps them in the cluster, and brings the routes of the Studio, the public API and sign-in. `existingSecret` takes a Secret of your own; use it with tools that only render the chart. `k8s/create-secret.sh` makes the Secrets for the plain Kubernetes manifests
- `node dist/install/database.js migrate` makes the tables or brings them up to the version before the API starts. Copies that start together wait for each other
- Compose hands `XRULES_DB_POOL_MAX`, `XRULES_DB_POOL_WAIT_MS`, `XRULES_BACKGROUND` and `XRULES_LOKI_URL` on from `.env`
- A script that catches the error of a refused call can read its code as `e.code`
- **An organization can choose how long decisions are kept** (Admin › Safety), from 30 to 3650 days. Off by default. Turning it on or shortening it is confirmed, nothing is deleted in the first 24 hours, and clearing the box stops it. Finished decision records go in small batches; the counts of Monitor, outcomes, results of experiments, the change history, approvals and versions stay. Each pass that deletes something is one entry in the change history. Late outcomes for a deleted decision are not stored: see "Choose how long decisions are kept" in the user guide. A simulation on live traffic that has not ended holds back the decisions it reads, and the Safety page names it. Migration `20261223160000_experiment_execution` adds one index
- **Import rules from Excel.** A workbook of decision tables becomes a product: the tables are found and put in the order in which they use each other, a guess about conditions and results can be put right before anything is made, every cell that is not read is named, and a sheet of test cases is run at once
- **A product beside the system it replaces.** The old system's requests and answers come in by API (`POST /api/v1/topics/{id}/shadow`) or as a file; approved content answers the same requests without sending anything. The page groups the differences, keeps who is right and why, makes test cases of them, and runs them again after a change is approved. Migration `20261223140000_shadow` adds two tables
- Delete an API key (organization and project API keys pages): owners and admins of the key's own organization, after a confirm dialog, written to the audit trail with the key's name (never its secret)
- Preparation steps of a data set are part of the model version: learned on the training rows, repeated for every prediction, so callers send raw columns. Rows removed as outliers are left out of training only
- Random parameter search (number of rounds) next to grid search
- `POST /{tenant}/v{n}/predictions/{model}`: a published model called with an API key (Execute scope); address, inputs, request and response on the version
- Read-only catalogue for calling systems (API key with `read` scope): `GET /api/v1/rules`, `GET /api/v1/rules/{idOrAlias}/versions`, `GET /api/v1/rules/{idOrAlias}/versions/{version}` (input/output schema per published version); API key form chooses scopes
- AGPL-3.0 license
- README, CONTRIBUTING, CODE_OF_CONDUCT, SECURITY documents
- GitHub Actions CI for backend (TypeScript) + studio (Next.js) + engine (Rust)

- **Sidebar restructure** following user journey: Build / Test / Deploy / Integrate / Monitor
- **Rules unified page** — single `/rules` URL with type filter chips and folder tree drag-drop
- **New Rule modal** — card-style picker over 8 rule types
- **Integrations section** — `/integrations/endpoints` per-rule OpenAPI viewer with curl + TS + Python snippets; API Keys + Webhooks moved here
- **DRD viewer** as the 8th tab on Rule Detail (ReactFlow auto-layout from RuleDependency)
- **Scorecard rule type** + designer (weighted attribute scoring)

- **AI Agent real LLM adapter** — model providers wired through Connection
- **JS sandbox** for Scripting Rule + Custom Code + Transform via `isolated-vm`
- **Backend Flow runner** evaluating all 22 node types (HTTP, DB, Branch, Switch, Foreach, Try/Catch, Sub-flow, AI Agent, Append, Join, Collect, …)
- **Webhook dispatcher** with HMAC-SHA256 signing
- **Test Suite real runner** — populates pass/fail/coverage per case
- **Tools UI panels** — Duplicates and Dependencies viewers
- **Visual debug overlay** on Decision Tables — green/red row tints from execution trace
- **Mapping UI panel** for Rule Call / HTTP / Transform nodes — visual data-dictionary picker
- **Rule comparison visual diff** per type (Table cell highlight, Tree node highlight)
- **Simple Bench** form mode + ignored-outputs UI in the Test tab
- **AI Assistant** chat panel + 3 sub-agents (Decision Table Architect, Test Data Generator, Rule Summarizer)
- **Templates library** — 10 starter rules importable from the New-Rule dialog

- **TypeScript SDK** at `sdk/typescript` (publishable as `@xrules/sdk`)
- **Python SDK** at `sdk/python` (publishable as `xrules-sdk`)
- **Docusaurus docs site** at `docs/`
- **Marketing landing page** at `apps/xrules-www`

### Changed

- **One order for the decision date everywhere**: the day chosen for a simulation, the date in the case, the field the product names, the fixed date of the product, the day of the run this one is part of, today. When a caller is answered, the approved settings of the product count, also for a rule of the product that is called by itself. A flow that is called with a decision date hands it on to what it calls; a published API reads it in the body, else in the query. A scorecard called by itself takes the decision date in the request too; before, `TODAY( )` and `DAYS( )` in it counted from today
- A test result also keeps what it ran on, part by part, and the last pass of a case is kept on its own
- **Test coverage** asks for no case for a line or a rule that is over, and the same conditions in two periods are no duplicate line
- **A DMN export of a product with dates on lines or rules is refused** and names the rules, since DMN cannot hold them
- The tab "Tags and archive" of the rule details is called "Settings" and holds the dates of the rule
- Results of test cases count as results of before when a limit that changes decisions of the product is approved or ended
- **PostgreSQL lookups and writes use a connection again** instead of a new one each time: 10 for each connection in each copy of the API (`XRULES_DB_POOL_MAX`, or `poolMax` in the connection, at most 50). A call that waits more than 10 seconds for one gets `DATABASE_BUSY`
- **A new PostgreSQL connection with TLS checks the certificate of the server.** Connections stored before go on as they were; the list names the ones that do not check. An address with `sslcert`, `sslkey`, `sslrootcert` or `sslpassword` is refused when it is saved: put the certificates into the connection
- The webhook event `rule.published` is sent when the approval is complete, not while it is carried out. `rule.archived`, `job.completed` and `job.failed` are sent too
- The form for a new API key starts with 365 days, or the limit of the organization. The API still makes a key without an end when none is asked for and there is no limit
- The alert for keys that end soon leaves out keys that ended already, and replaced keys nobody uses any more
- An answer without a decision is never kept for `Idempotency-Key`
- **A step that reads a value another step works out waits for that step** when the same person sent both for approval, as for a rule it calls. Steps that need each other wait for neither
- **A date or time without a zone is read on the clock of the installation** (`DISPLAY_TZ`), and a plain date means the start of that day there; for a live setting it was midnight UTC. A go-live planned for a time that has passed is refused, when it is asked for and when it is approved
- The ports of a new installation answer on its own machine only (`XRULES_BIND`). `install.sh` keeps an existing one open as it was; with Compose alone set `XRULES_BIND=0.0.0.0`
- `install.sh` adds the demo accounts only with `--demo`
- All images run without root rights
- The jobs in `deploy/qa` and `deploy/uat` release the engine before the API, and on UAT all parts unless another choice is made. The API there gets 10 minutes to start, so that a long migration is not stopped half way
- **Import from Excel into a table** first shows what it would change: lines new, changed with the old and the new value, removed and unchanged. Nothing is saved, and no new data is created, before the last button
- **One menu open at a time**: on a narrow window the side menu no longer lies over the open project menu; the app switcher, project, notifications, account, search and assistant close each other
- **Change history has numbered pages**, and sign-ins are left out before the pages are counted, so a page is full
- Test results also lists a product whose saved cases fail but were never run together, and says what each product is sold as
- Tables use the space left over for the name first; one that does not fit in a small window stacks its rows instead of scrolling sideways
- The page no longer waits for its fonts, so it opens where the font server cannot be reached
- Evidence pack tells the evidence of a request in words
- Executions across projects is the same list as All calls: search, filters, sorting and numbered pages over every row
- Dependency map: rules that call nothing stand in a block that fits the window
- The head of a product says once what changed
- Plainer look: no coloured bars at the side of boxes, messages and chosen entries, no glow behind the page, no sparkles icon
- A product sent for approval says who has to approve it; it said "Your turn" to the person who sent it when the product had no reasons or data of its own
- The Approvals menu item shows the number of the project on screen, as the page does
- **Every screen starts with what the person came for** (docs/screens.md lists who uses each screen, for what, and its main button). My work opens with the first thing that waits and its button; Test results, Jobs, Data health and Alerts show what is wrong first; Ready to go live? is one list of what stops the release and who fixes it; Live decisions compares now with before; the optimiser asks from what, towards what and within which limits. Rare choices are under More options or in the ⋮ menu, long names wrap instead of being cut, ids are left to the detail
- **All calls is one list**, and **Compare products shows only what differs**
- **Sending a change is called the same everywhere: Send for approval**
- Next best offer: **Test** no longer counts a contact; **Test and count a contact** does
- The top bar no longer names the organization; it is in the account menu
- **The Studio has a dark top bar and each page on one card.** The app switcher stands at the left of the bar and the side menu holds the pages of the app on screen; its search finds pages of every app. The page on screen is solid blue. The menu folds to icons from its last row, and starts folded in a window under 1056px. The top bar keeps the project, the environment, one search, the bell and the account
- **Every table has numbered pages above 50 rows** (50, 100 or 200 per page), and its search looks through all rows. In a narrow window each row becomes a block with its name on top, so no column is lost
- **One layout for every screen**: the main button of a page is at the right of its title, also on lists and on pages with one form; tabs, search, filters and empty lists look the same everywhere, and boxes start at the left edge and take the full width
- **Screens in a narrow window**: the buttons of a page stay at the right of its title, the steps of a task stay in one row (only the open step shows its name where they do not all fit), and lines under tabs and rows no longer bend at their ends
- **A request of a single rule or flow is judged on what goes live with it**, as one of a whole product already was: as it was sent, with what the same person sent along and the approved version of everything else. A draft of somebody else in a rule it calls, or in another step of its product, no longer holds it up and no longer lets it through. Submitting runs the test cases on that once; the dialog says so first where they write or send. A rule that calls another one the same person sent as well waits until that one is approved. Approving counts these results and does not run the cases once more
- **Approvals: a decided request shows the count it was approved on**, not how the test cases come out today; one from before this update says that no results were kept. Approve selected takes requests that wait for each other in the right order
- **A run of test cases performs a step that writes or sends once for each case, and opening a request starts none.** Where a request waits beside a draft of somebody else, what goes live with it has a run of its own: submitting starts it once, or the button on the request. People who may only read start no run that writes to or calls another system, also not through a rule that is a flow of its own or that records the offers it made. After this update a request that already waits, for a product that writes or sends, needs one press of that button by somebody who may edit
- **Results of test cases count for what they ran on.** One kept by an earlier version counts as old once: the page of the request runs the cases by itself, except where they write or send
- **A new look for the Studio, in the same colours.** Softer shapes for buttons, fields, lists, menus and dialogs; status as a word in a tinted capsule. Every list has its search on the left, one Filter button on the right (all columns in one box), the row's actions at the left end of the row and numbered pages under the table
- **The team right View holds for rules, flows, products, data sets and connections**, as it did for models, scorecards, releases and audit. Lists, searches, figures, dashboards and exports leave out what the teams of a person may not view; one item answers 403 "Your team cannot view this …". Any right in an area includes View. Rules and flows inside a product follow the right on the product. People in no team, organizations without teams, API keys, runs, tests and approvals work as before. Before upgrading, look at Admin › Teams: a team that relied on seeing an area without a right there needs View
- Lists for choosing (`/rules`, `/flows`, `/platform/topics`, `/data/datasets`, `/datasets`, `/connections` with `names=1`) give every item of the project by name, with `canView`, so that a step can still use an item of another area
- A rule and a flow carry `topicName` and `topicProduct`, the product they belong to; "used by" lists carry how many users are hidden
- The list of data sets no longer holds their rows; the rows come with one data set
- A shared dashboard about a product is shown to people who may view the product, and a scheduled report holds what its owner may view
- **Calls between rules, flows and products are safe to make.** A script, a rule flow or a flow finds what it names in its own project, then in its organization, and never in another one (a slug, an alias or an id could reach another organization's rule, and an id another organization's product or offer set). One it does not have answers `UNKNOWN_REFERENCE`. Rules, flows and products that lead back to themselves answer `CALL_LOOP` with the chain, and more than 20 in a row `CALL_TOO_DEEP`, instead of running until the server gives up. **Before upgrading:** a rule that calls itself on purpose, under a condition, is refused too; write it as a loop or a For each. A name that two other projects of the organization use has to be written `<project>/<name>`
- **The calls a minute of an API key hold on every public route**, not only on published APIs and predictions: rules by name (with version and batch), flows by name and scorecards. Answers carry `RateLimit-Limit`, `RateLimit-Remaining`, `RateLimit-Reset`, and `Retry-After` with a 429. A key limited to chosen REST APIs is refused on a pinned rule version and on scorecards as well, and a key limited to single operations on rules and flows
- **One check for API keys, and rights that follow the item.** Deciding a product (`/api/v1/topics/{id}/decide`), offer sets and their outcomes keep to the key's scope, chosen REST APIs, projects and calls a minute, as rules and flows do; anything outside the key's reach answers 404 like an unknown id (it was 403). An archived flow comes back with the right where it was and where it goes. Trying a flow in the Studio finds rules in its own project and organization and runs its sub-flows. Read-only members can run tests that send or write nothing outside, and read the fields of a simulation. Without teams, test cases of flows and APIs and sending Kafka events need the integration role again. A bulk run takes data sets, flows and operations only from projects its person can open, follows the right to see inputs for past calls, and asks the integration right before it writes to a database again
- **The rest of the public addresses keep to the limits of the API key too:** the rule catalogue and its versions, a rule's OpenAPI, scorecards, past decisions, the tenant's OpenAPI and outcomes follow the key's projects, chosen REST APIs and calls a minute. An operation of another organization's API answers 404 (it was 403 on the old address without the tenant); one of the own organization that the key does not name stays 403
- A connection that is missing or cannot be read on the server is no longer told to a caller of a flow as 404 or 400 with its name: the answer is 500 `FLOW_ERROR`, and the recorded call keeps the full text
- Read-only members run the tests of a product, and try it, only when none of its flows writes or sends something outside; the check holds however the address is written. The fields of a simulation come from files and calls of its own project only, and a query typed there needs an editor
- A Kafka connection is found in the trigger's own project only. One that is missing, has no brokers or cannot be read says so instead of "Internal server error"
- A test case says when a split is pinned to something that is none of its arms; it still passes or fails on its expected values
- `GET /flows/{id}/versions` lists the published versions of a flow
- A rule or flow of another organization answers 404 instead of 403, and `/{tenant}/v{n}/decisions/{name}` asks for the key before it says whether the name exists
- Scripts are stopped after 2 minutes in all and 30 seconds of work at most, a formula with a loop after 1 second; a step is tried again 10 times at most; a flow with more than 200 steps in a row is an error instead of a half-made answer
- The Studio's `/execute` takes a rule of a project the person can open, and no longer takes a rule definition from the request's `context`
- `POST /api/v1/rules/{id}/batch-execute`, which the SDKs and the reference name, exists; rules answer by slug too, as documented; a Flow step works in `/api/v1/flows/{slug}/execute`
- **API callers: approved versions only.** With no release live, a call ran the working copy of a product's rules, so an edit nobody had approved answered callers. It now runs the latest published version of each rule and flow; a product with rules that were never published answers `NOT_PUBLISHED` instead of deciding. The same goes for bulk and batch runs, decide-from-database, a rule or flow called by its own name (`/api/v1/rules/{id}/execute`, `/v/{version}/execute`, `/api/v1/flows/{slug}/execute`) and the rules a flow or script calls. Studio test runs keep reading drafts
- **API callers: no decision when a step fails.** A failed step was only noted in the trace and the call still answered 200, often "Approve". It now answers 500 `STEP_FAILED` with the steps in `error.details`, and the execution is recorded as failed. An API flow can answer it with the product step's "If it fails" line
- Upgrading: the migration `20261222090000_served_versions` gives every published rule and flow without an up-to-date version the one it is running today. **Open drafts are not published by it:** a rule with an open draft, and a flow edited after it was published, go back to their last published version, and a product with a rule that was never published answers `NOT_PUBLISHED` until that rule is approved. `docs/api-reference.md` ("Upgrading") has a query that lists them, and the rules whose variables an open draft may have changed; run it first. Installations that use `prisma db push` run that file by hand. Deploy the engine together with the API
- A project release holds the approved version of each rule and flow instead of the working copies, and an API pinned to a release answers only while that release is approved
- A "For each" step in a flow stops a call when one of its items fails; the step has a setting to go on with the others. Before, the call answered 200 with an empty place for that item
- A call with a list of inputs (`/api/v1/rules/{id}/execute`, scorecards) answers per item: one that failed is `{ error, code, details }`
- An approval of a rule covers its variables and its input and output schemas as well as its content; an approval of an API covers the environment and release it is pinned to
- Errors sent to callers no longer name addresses, hosts or users; the recorded trace keeps them
- When the rules engine cannot be reached a call is refused. Studio test runs keep the simple comparison in the API as a stand-in
- A library step changed for one product (a line switched off, "Extend" to "Use") becomes a draft of that product and goes live with its own approval; an approved library version still goes live in every step that follows it. A decision moved to the library is approved there only when it was live where it came from
- **More changes wait where an organization needs approval.** A step that takes another version of a shared rule or a scorecard becomes a draft of its product; a change of an offer set, or of the names a model reads its input by, waits as a request of its own (`model_change`) once callers use it. An approved version of a shared rule still goes live at once in the steps that follow the latest
- What a scorecard version gives back, and the version each of its segments runs, belong to that version and are approved with it
- A model version goes live through a request wherever approval is needed. A request ends with the version it is about: a decision on the page of the version closes it, deleting the model withdraws it, and a refused or withdrawn one takes its sign-off along
- Who asked and who signed off is kept as the person, not as the e-mail address (migration `20261223100000_review_people`)
- A promotion path from before the setting "Checks" is read as it was: its last stage asks for all checks only where Approval was ticked, and where the organization needs no approval that tick asks for no second person
- Running test cases, a comparison or an impact sends nothing outside for a person who may not edit what is run; the result names what was not performed. Deciding with a product or an offer set in the Studio needs an editor when it sends
- Comparing and exporting releases needs the View right on releases
- The go-live check stops a step and stands in for models, tables and scripts whatever the type of the rule. Before, only calculations were replaced, so "Integration with mocks" could pass without a stand-in and "Resilience" could fail for a product whose first step is a table: run the check again
- The Studio says Live only for the version callers get: an approved rule reads "Approved v2, live v1", and "Approved v2" where that is not known
- A challenger that answers live calls cannot be edited, and an approval covers the challenger as it was when the split was asked for
- **What answers callers cannot be changed or deleted around its approval.** `PUT /models/:id` no longer writes offers, predictors, starting propensity or input names that callers get: the change waits in Approvals and the answer says so in `waiting`. A model or offer set that answers callers, runs as a challenger, or is part of something that waits for approval cannot be deleted, and the message says what uses it
- A model version can be sent for approval from its page, so Model Validation finds it in Approvals, My work and the bell. The page names who it waits for, or why it cannot be sent yet, and offers Sign off and Publish only to people the server lets do it
- A product that waits for approval says so once, names who has to act, and offers no edits; its request can be withdrawn there. Whoever changes a shared reason, data field or list is told first which waiting products have to be sent again. Rules, flows and library items cannot be added to it (409 `LOCKED_PENDING_APPROVAL`)
- Go-live thresholds can be changed on "Ready to go live?" by the team that owns the check. The API always asks for that team and for write access to the project, refuses an unknown threshold or a value out of range (400), and a load test needs its p95. A changed threshold is checked again before a stage lets the product through
- The audit trail also shows go-live sign-offs, load tests, drills and thresholds with the person's team, and webhooks, data sets, projects and project roles being made, changed and removed
- A data flow writes only to data sets of its own project. Before, a name that another project used replaced that project's rows. **Upgrading:** a flow that did this on purpose now makes a data set of its own; let the owning project run it instead
- Help in the user menu shows the user guide, with contents and search. "help" can no longer be an organization code. **Upgrading:** an image of the Studio needs `docs/user-guide.md` when it is built
- One word for one thing on every page and in messages: data field, outcome, live settings, product. Release units and model versions show state words instead of codes
- `setup.sh`, `dev.sh` and `stop.sh` set up, start and stop the whole system on a developer's machine; the backend looks for the database on port 5461 by default
- **Every live decision leaves one record.** A product decided by its id left one only when it was refused; now each answer is kept too, with its trace, versions, release and side of an experiment, and the caller gets the id (`execution_id`, `X-Execution-Id`; `executionIds` in `/batch`). **Upgrading:** the table of executions grows by one row for each such call and each item of a list, and nothing is removed until the organization sets how long decisions are kept; the migration `20261223110000_decision_record` adds a column and an index
- A flow called by its own name leaves one record, of the flow. Before there was a second one on a rule of the project. `/bi/audit/v2` lists flows and products beside rules, only of projects the person can open, and hides the input from those who may not see it
- API traffic shows what is called without a published API (products, rules and flows), and Overview counts those calls. A list of inputs is one call
- A rule or a flow edited after its approval reads as a draft, no longer as "Approved" or "Ready". The Go live tab names a change that waits before it offers a release, and the Approval tab says when systems call the product directly
- All calls and Executions across projects say where each run came from (published API, direct call, event, bulk run, test) and All calls filters by it
- A request about a rule is not in the approval queue of the person who made the rule, whom the approval would refuse; failed test cases are no longer listed as failed calls in My work
- An unknown page says "Page not found" in the look of the Studio, with a way back. A long formula wraps instead of being cut, and a rule with nothing to submit shows no Submit button
- **Connections** moved into the unified Integrations section (Outbound subtree)
- "Engine" terminology replaced by "Solver" everywhere
- Rule list now folder-aware with breadcrumb

### Fixed

Answers that looked right and were not come first; the rest follows.

- **"contains" on a text with a comma or a colon** looked for a whole item, so an address, a link or a sentence never matched a part of itself. A text is read as a list only when every item of it is a code (`M002:M003`, `TH, SG`); "list has" reads items as before. The same holds for `CONTAINS( )` in formulas
- **A total over a list in a calculation** (`@total debt`) was 0. It is worked out as in a decision table, once per run; one that cannot be worked out is an error of its line, is listed before approval, and stops a next best offer. Test results of such a calculation go out of date when the total changes. The simulation runs such a product in the API instead of the engine
- **A new decision table said "Every line that matches" and stopped at its first line.** New tables are saved with "First line that matches"; an older one without a choice shows what it really does and keeps that with the next edit
- **Import from Excel into a table** kept `18-25`, `18 to 25`, `A, B`, `not A` and `contains x` as plain text that never matched. They become the condition they say, days in Excel cells are read as days, a new column gets the type of what it holds, and conditions nobody can read are listed before the lines come in
- **For each** stopped after 1,000 items and a **database lookup** after 1,000 rows without a word. For each takes 10,000 items and the lookup 1,000 rows, both can be raised in the step, and more than that is an error of the step
- A decision tree deeper than 100 questions gave an empty answer
- "Every line with its result" inside a product also took the values of lines that did not match; its Else line now gives its result when no other line matches
- **A date less a date** in a formula gave no number, or milliseconds with `DATE( )`, and 0 inside ROUND, SUM, MAX or IF. It is the days between them in every form: `(Paid date - Due date) * 10`. A formula that divides by 86400000 must drop that. Run simulations of such products again
- **A data field of type date sent as 20250301 is a day in the formulas of a decision table**, as it already was in calculations. "paid date - due date" was the difference of the two numbers (100 for one month) and is the number of days (28). "is after due date" compares by day when one side is 20250301 and the other 2025-03-01; it never matched before. A result that copies such a field gives the text as it was sent, no longer a number. A date inside a function that is added to a number, such as `1 + IF(late, due, 0)`, is joined as text
- **Two blank dates subtracted give blank** instead of 0, for fields of type date and for `DATE( ) - DATE( )`; `ISBLANK( )` holds for the result in the same calculation and in the condition of a limit. "is empty" in a table or a tree does not hold for it: ask there about the dates themselves
- **The 30 minutes after a go-live** are judged on the calls of published APIs too, not only on runs from the Studio. Automatic roll back, where it is on, reacts to them: a product with slow lookups may need a higher limit for the time a call takes. The approval rate is compared only where enough answers say an outcome
- **An archived rule or flow** cannot be sent for approval, published or called in a test: restore it first. A test case that passed because a rule calls an archived one now fails, as the live call did. A flow that is archived says so on its page and leaves the list at once. Cases of archived items are left out of the test run of a project
- Sending something for approval without saying what is a plain error (400)
- `/metrics` answers inside the cluster only: read it at the Service or the pod, not through the public address
- Failed background jobs are removed after 90 days; the newest failure of each queue stays
- **A run, a simulation or a training whose work was given up** says Failed with the reason, and a failed bulk run can go on. Until now it said Running for ever. A job whose server stops each time is given up after its attempts
- **A long job is worked on once.** One that took more than 10 minutes was started a second time beside the first. Retries wait and scheduled simulations start at their time also where the database is not in UTC
- **A scheduled simulation** goes on the next day or week after a time that could not start; the page says why and Monitor gets a note. A schedule that already stopped has to be turned off and on once
- **Nightly suites** all run, also after a case whose operation or flow was removed: that case fails with its reason. Removed cases are not run any more
- A data sync that a restart cut off is shown as failed, and the address of a trigger is told when it is given up
- A call to `/hooks/{name}` or `/metrics` while the database is away answers 500; it ended the API process before. `/ready` does not show the text of the database any more
- The Helm chart and the engine image ask the engine for its health at the address it has
- A script in a language that does not run here is refused when it is saved, imported or published
- `^` in a formula is a power; it was a bitwise operation. A minus before it needs brackets: `(-a) ^ 2`
- DMN import tells when the hit policies UNIQUE and OUTPUT ORDER change their meaning, and export writes a power as DMN does
- **A planned go-live** went on although a freeze day was set after its approval, its release was rolled back in the stage before, or something it needs was gone from the environment. It stops then, and also when it is found more than an hour late. One that a roll back or another release overtakes is shown as replaced; it was lost without a word
- The watch after a go-live is read and closed also when the API stood still when it ended. Calls made after its end no longer count
- Every copy of the API serves a scorecard release within seconds after it was switched; another copy kept serving the old one
- A roll back, an emergency fix and an emergency revert reach the environment calls are answered from, also when its short name is not that of the installation
- **Approved changes of live settings**: one that cannot be made no longer holds up the others. They are made in the order of their dates, all values of a request together and once, also with several copies of the server. A value saved at the same moment stays, and a deleted setting is listed as skipped. The change and its entry in the change history are written together
- The overview of Beside the old system uses the days of the organization's time zone, else of the server
- **A number of days or a date that cannot be read is refused in the forms**: "90 days" for a new API key made a key without an end, and a wrong "Live from" could be sent as the time before it, or as at once
- Saving a monitoring setting no longer loses where the expected bad rates came from, and no longer rounds them
- A page opened after the session token ran out renews it for every call, so "Invalid or expired token" no longer stays on the page. Older hit policies and the kinds of rules on the dependency map are said in words.
- Changing what Monitor watches for a product deleted its counts of more than 30 days ago. They stay; only the spread of scores and fields of that time is emptied, because the bands may have changed
- Deleting decision records through `DELETE /bi/audit/v2` left nothing in the change history. It now says who, how many and which, and deleting a rule, a flow, an operation or an API says how many decision records went with it. The decisions of an experiment that belonged to those records are no longer shown in Explore and lose the key of the customer
- A simulation on live traffic read a shifted time, and left out decisions between two pages, when the database session was not in UTC. The evidence pack counted a shifted time in the same way. Where the session is not in UTC, start a paused simulation on live traffic anew after upgrading
- `GET /bi/audit/v2/count` gives the number under `data` as well, like every other answer
- **The alerts on error rate and answer time never fired:** their query failed every time. They work, and watch all projects of the organization
- A scorecard inside a decision was counted as a decision of its own in Explore and dashboards, and so was a decision of a running experiment
- A simulation on the rules engine over an ordinary data set failed ("send rows or load a made-up dataset"): only generated data sets and uploaded files worked
- A product with a table whose results are plain text and that also gives reasons or uses "or" groups could not be simulated ("no compiled result for …")
- A product made from a template in a second project of an organization had no sample data
- Charts of a simulation use round bands (20 to < 22.5 instead of 19 to < 21.17), whole steps for counts, and names without underscores
- Approved changes that left no published version: a restored version published again, a promoted or rolled back challenger, an approved split, library steps, imported releases
- Discarding a draft or restoring a version also puts back the rule's variables and how it uses its library item
- A challenger is compared with what is live, not with a draft that is open; "Live" in simulations and in Optimise is what callers get
- A rollback puts back what the release held also when the open draft already looks like it, and never publishes a draft's variables or schemas
- A rule taken out of use (archived) stays out of use when its library item gets a new approved version
- Failed calls that left no record do now: a rule or flow called by its own name, items of `/batch`, decide by product id and from a database
- A flow or API that is deleted and restored comes back with its versions
- A lookup without a matching row, a script without a result and a "unique" table without a matching row give no answer instead of an error; the Else row of a "unique" table is used
- A decision table no longer fails on a missing field when the row accepts any value there (engine)
- Side menu links under a sub-path went to `/xrules/xrules/...` (404); sign-in, toast and platform links that left the sub-path out keep it
- A project's API keys (and webhooks) failed to load when no API runs that project's flows, and the page said "No keys yet"; it now lists the keys that can call the project, says how many organization keys cannot, and shows a failed load as an error
- Models › Train lists the project's own data sets with the shared ones; Data sets names the project of each data set
- Training settings (parameters, values to try, test share) are checked before a version is made, on their own field in the form and as `error.details` in the API
- A prediction with a value of the wrong kind names its row and field; faults of the ML service are no longer shown as input errors
- Addresses shown in the Studio are right when it runs under a sub-path (`/xrules-api/api/{tenant}/v{n}/...`)
- Public execute API (`/api/v1/rules/{id}/execute`, `/v/{version}/execute`) failed with "Unknown hit policy: STANDARD" for decision tables: it now translates Studio hit policies the same way as the Studio test run (STANDARD/ARRAY to COLLECT, FIRST_MATCH to FIRST, EVALUATE_ALL in the API), applies the Else row and reshapes ARRAY output
- A product counts as live only when every one of its parts can answer; one part never approved refuses every call
- `/access/can` without an area or action, a comparison without two versions, and a lookup in a data set without rows answer 400 instead of 500
- A product tested on its own Test tab could be sent for approval but not approved ("no test cases"): its cases now count for the steps that have none of their own. Cases that were never run are said to be not run instead of failing
- Typing a project name on the import page broke the page; Thai names lost their vowels when a DMN file was imported
- **Making up a data set** that fails leaves nothing behind: a new data set goes, one that was there keeps the rows it had. Rows made up from recorded decisions are marked as such together with the rows, before anybody can read them. When a decision behind them is deleted meanwhile, nothing is kept and the answer is 409: make the data set again

### Security

- **Published secrets are told**: with `NODE_ENV=production` the API names in its log every secret that is missing, short, or stands in this repository. An installation that runs keeps running, a new one is not made with a missing or published one, and `XRULES_STRICT_SECRETS=true` refuses the start everywhere
- **Without `JWT_REFRESH_SECRET` the refresh token used a secret published with the source code**, so whoever knew it could sign in as anybody. It is now made from `JWT_SECRET`. People on such an installation sign in once more
- **Copies of recorded decisions keep the rights of the decisions.** A test case or data set made from them is read by who may view the product and see the inputs of its decisions. Others see that a case is there, whether it passes and which value differs, and no value of it. The history of case runs, suites and backtests keeps no request or step values of such cases, and they are not sent to an AI model. The impact of a change on a product or a scorecard says of such a case only whether its answer changes: the figures leave it out, and `hidden` says how many
- Test cases made from decisions stay in the installation: they are left out of project files, git, releases, copies of a product and the schemas of a published API
- Copies of decisions go when the decisions go: with the period set for the organization, counted from the day of the decision, and when an administrator deletes a decision. The change history says how many went. A few copies are not followed: see "Known limits" in `docs/self-hosting.md`
- Preparing a data set asks for View on that data set, as reading it does
- The address of a webhook is no longer in the server log
- The development database answers on its own machine only, and Grafana no longer starts with `admin` / `admin`

### Notes

This `Unreleased` block aggregates the v2 build-out from the initial v1.x scaffolding. The first tagged release of XRules will be `v0.1.0`.

## [0.0.1] — pre-release scaffolding (historical)

- Initial monorepo with Next.js studio, Express backend, Rust engine
- Postgres-backed multi-tenant data model
- Basic CRUD for projects, rules, flows, executions
