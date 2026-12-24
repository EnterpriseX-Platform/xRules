# Changelog

All notable changes to XRules will be documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

Answers that looked right and were not. **Before upgrading**, run the test cases of products that use what is named here: an approved rule answers the corrected way at once, without a new approval.

- **"contains" on a text with a comma or a colon** looked for a whole item, so an address, a link or a sentence never matched a part of itself. A text is read as a list only when every item of it is a code (`M002:M003`, `TH, SG`); "list has" reads items as before. The same holds for `CONTAINS( )` in formulas
- **A total over a list in a calculation** (`@total debt`) was 0. It is worked out as in a decision table, once per run; one that cannot be worked out is an error of its line, is listed before approval, and stops a next best offer. Test results of such a calculation go out of date when the total changes. The simulation runs such a product in the API instead of the engine
- **A new decision table said "Every line that matches" and stopped at its first line.** New tables are saved with "First line that matches"; an older one without a choice shows what it really does and keeps that with the next edit
- **Import from Excel into a table** kept `18-25`, `18 to 25`, `A, B`, `not A` and `contains x` as plain text that never matched. They become the condition they say, days in Excel cells are read as days, a new column gets the type of what it holds, and conditions nobody can read are listed before the lines come in
- **For each** stopped after 1,000 items and a **database lookup** after 1,000 rows without a word. For each takes 10,000 items and the lookup 1,000 rows, both can be raised in the step, and more than that is an error of the step
- A decision tree deeper than 100 questions gave an empty answer
- "Every line with its result" inside a product also took the values of lines that did not match; its Else line now gives its result when no other line matches
- **A date less a date** in a formula gave no number, or milliseconds with `DATE( )`, and 0 inside ROUND, SUM, MAX or IF. It is the days between them in every form: `(Paid date - Due date) * 10`. In a decision table, dates of eight digits (20250301) still need `DATE( )` around them. A formula that divides by 86400000 must drop that. Install the engine of the same version, and run simulations of such products again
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

### Changed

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
- **Every live decision leaves one record.** A product decided by its id left one only when it was refused; now each answer is kept too, with its trace, versions, release and side of an experiment, and the caller gets the id (`execution_id`, `X-Execution-Id`; `executionIds` in `/batch`). **Upgrading:** the table of executions grows by one row for each such call and each item of a list, and there is no automatic clean-up; the migration `20261223110000_decision_record` adds a column and an index
- A flow called by its own name leaves one record, of the flow. Before there was a second one on a rule of the project. `/bi/audit/v2` lists flows and products beside rules, only of projects the person can open, and hides the input from those who may not see it
- API traffic shows what is called without a published API (products, rules and flows), and Overview counts those calls. A list of inputs is one call
- A rule or a flow edited after its approval reads as a draft, no longer as "Approved" or "Ready". The Go live tab names a change that waits before it offers a release, and the Approval tab says when systems call the product directly
- All calls and Executions across projects say where each run came from (published API, direct call, event, bulk run, test) and All calls filters by it
- A request about a rule is not in the approval queue of the person who made the rule, whom the approval would refuse; failed test cases are no longer listed as failed calls in My work
- An unknown page says "Page not found" in the look of the Studio, with a way back. A long formula wraps instead of being cut, and a rule with nothing to submit shows no Submit button

### Fixed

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

### Added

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
- Production-ready `Dockerfile` per service and `docker-compose.production.yml`
- Helm chart skeleton under `deploy/helm/xrules`
- One-line install script `install.sh`

- **Sidebar restructure** following user journey: Build / Test / Deploy / Integrate / Monitor
- **Rules unified page** — single `/rules` URL with type filter chips and folder tree drag-drop
- **New Rule modal** — card-style picker over 8 rule types
- **Integrations section** — `/integrations/endpoints` per-rule OpenAPI viewer with curl + TS + Python snippets; API Keys + Webhooks moved here
- **DRD viewer** as the 8th tab on Rule Detail (ReactFlow auto-layout from RuleDependency)
- **Scorecard rule type** + designer (weighted attribute scoring)

- **AI Agent real LLM adapter** — OpenAI and Anthropic providers wired through Connection
- **JS sandbox** for Scripting Rule + Custom Code + Transform via `isolated-vm`
- **Backend Flow runner** evaluating all 22 node types (HTTP, DB, Branch, Switch, Foreach, Try/Catch, Sub-flow, AI Agent, Append, Join, Collect, …)
- **Webhook dispatcher** with HMAC-SHA256 signing and exponential retry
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

- **Connections** moved into the unified Integrations section (Outbound subtree)
- "Engine" terminology replaced by "Solver" everywhere (DR convention)
- Rule list now folder-aware with breadcrumb

### Notes

This `Unreleased` block aggregates the v2 build-out from the initial v1.x scaffolding. The first tagged release of XRules will be `v0.1.0`.

## [0.0.1] — pre-release scaffolding (historical)

- Initial monorepo with Next.js studio, Express backend, Rust engine
- Postgres-backed multi-tenant data model
- Basic CRUD for projects, rules, flows, executions
