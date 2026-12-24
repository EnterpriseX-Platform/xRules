# XRules in one picture

What the system is, how a change travels from an idea to a live decision, who may do what, and what is real today.
When this page and the code disagree, one of them is wrong: fix it in the same change.

## 1. One picture

```
  WHO        Credit Policy      Validation        Policy Approver        Ops / Release          everyone
             Risk Modeling                                                                       who may look
                  │                  │                   │                     │                      │
  WHAT       ┌────▼─────┐      ┌─────▼────┐        ┌─────▼────┐         ┌──────▼──────┐        ┌──────▼──────┐
  HAPPENS    │  BUILD   │ ───▶ │  CHECK   │ ─────▶ │ APPROVE  │ ──────▶ │   RELEASE   │ ─────▶ │    WATCH    │
             │ a draft  │      │ cases,   │        │ someone  │         │ pin to an   │        │ decisions,  │
             │ version  │      │ sign-off │        │ else     │         │ environment │        │ drift, why  │
             └────▲─────┘      └──────────┘        └────┬─────┘         └──────┬──────┘        └──────┬──────┘
                  │                                     │ publishes a version  │                      │
                  │                                     ▼                      ▼                      │
                  │                            approved versions  ──▶  what the API answers with      │
                  └───────────────────────────── sent back, or the next change ◀──────────────────────┘
```

One rule holds the picture together: **callers get approved versions only; the Studio shows drafts.** An open draft never
answers a call, and a decision with a failed step is an error, not a decision (docs/api-reference.md).

## 2. The things in it

| Thing | What it is | Belongs to |
|---|---|---|
| Organization | One tenant: people, teams, promotion path, keys | |
| Project | A line of business. Its role says who can open it and who may change anything in it | Organization |
| Product | What is decided for one offer: steps, outcomes, cases. The unit of work | Project |
| Step | A place in the product's order; holds rules, a flow, or a link to a shared rule | Product |
| Rule | Decision table, decision tree, calculation, script, lookup, scorecard, model call, AI agent, rule flow, next best offer. Draft plus numbered versions | Product, or shared |
| Shared rule | A rule used by many products: the same rules, a changed copy, or its own | Project |
| Data | Words (a business name for a field), lists of values, reasons, data sets | Project |
| Setting | A number per product (a cut-off). A live setting changes by request, without a release | Project |
| Segment | A name for the requests that meet a few conditions, used again in simulations, data sets and live decisions | Project |
| Freeze | From one day to another the rules stay as they are. One at a time, with the people who may change them all the same | Project |
| Limit | What no decision may do, for one product or for all. Recorded or enforced, approved, in no release | Project, or a product |
| Case | An input with the expected answer, typed, imported or made from a recorded decision. A product cannot be submitted while one fails | The thing it tests |
| Flow / API | Fetch, transform, call products, answer. An API is a set of operations, each a flow | Project |
| Model | Trained or uploaded; versions; one is published | Project |
| Release | A frozen set of approved versions. Whole project, or one unit with its own version | Project |
| Environment | A stage of the promotion path. Holds one release, plus releases of single units | Project |

Words on screen: product (not topic), data (not vocabulary), flow (not decision flow), case (not test). The database keeps
the old table names.

### The day of a decision

Every case is decided for one day, and `platform/decision-day.ts` finds it for every way in: products, rules, flows, simulations
and running beside the old system. The order is in docs/api-reference.md, "The decision date". Lines and rules with dates
(`services/effective.ts`) hold or do not hold on that day, so a case of last year is decided with the lines of last year.

### Limits

A limit has a draft and a live content; only the live content is applied, to the answer of a product after its last step
(`platform/limits-run.ts`). No step can clear it, and every caller of the product gets it: by id, published API, flow, list, event,
experiment, older release, draft and test case. A flow, or a rule of the gateway, that changes the answer afterwards is not held
against the limits again.

- The condition knows only the words approved with it, with their types and totals. A later change of a data field changes no limit,
  and a field of a request cannot stand in for the condition.
- An enforced limit only makes a decision stricter. One that cannot be worked out gives no decision; a recorded one gives a warning.
- A limit is not looked at when a result it reads was not worked out. A number that did not come in reads as 0, as in a rule.
- The record of a call keeps the ids of the broken limits and of the one that changed the decision (`lineage.limits`,
  `lineage.turnedBy`). Monitoring counts them per hour.
- A simulation, a run over many rows and an optimiser search keep the limits they began with.

### Segments

One condition is worked out in two places, the API (`platform/segment-match.ts`) and the rules engine (`src/sim/segments.rs`), and both are held to one list of
cases (`apps/xrules-engine/tests/fixtures/segments.json`). Change them together.

- A simulation keeps the conditions as they were at its start. They reach the engine as a step of a kind of its own, `segments`, which an engine from before
  them refuses instead of leaving their figures out.
- Live decisions are counted by the hour under the id of the segment and a mark of its conditions (`decision_rollups.segments`). A changed segment starts with
  nothing. `of` in those figures is the number of decisions the segment was asked about, in it or not.
- A segment that reads personal data gives no figures below 20 inside or outside it to people who may not see inputs (`platform/segments.ts`).

### Why a test case fails

A result keeps two things about what it ran on: the marks, which say whether it still counts for an approval (`platform/ran-on.ts`), and the parts, which say
what it was (`platform/case-parts.ts`). The parts never change a mark. `TestCase.lastPass` holds the last pass with its parts, the mark of its input, its
expected values and the version of the program.

- `platform/case-cause.ts` compares the last pass with the last result, without a database. `platform/case-changes.ts` adds names, rights and the entries of the
  change history.
- The parts always hold one mark for the names of each project that is read, so a new data field beside an edit is noticed. Before the word certain is used, the
  change history is asked whether anything was edited between reading the content and the result.
- Parts hold ids, names and marks, no content, and leave the server only as the answer of `GET /platform/tests/:id/cause`.

### Copies of decisions

A test case or a data set made from recorded decisions carries a mark of where it comes from. Reading one asks for View on the product
and the right to see the inputs of its decisions, at every read. Marked cases stay out of bundles, git, releases and copies of a
product, and the copies go when the decisions go (`platform/decision-cases.ts`, `platform/decision-cleanup.ts`). The mark follows an exact
copy of the request only: a case somebody changes and saves as a new one is an ordinary case.

### Beside the system it replaces

`platform/answer-key.ts` gives one mark for everything that decides what a product answers now: approved steps, settings, enforced limits,
live settings, what the steps call, models and data. A match with the old system counts only when it was given under the mark of
today, so after an approval the requests have to be run again. What services and databases outside answer is not in the mark.

### A frozen project

`services/freeze.ts` answers whether a project is frozen for a person on a day. The writes that change what decides ask it by name (`assertNotFrozen`), after their
own check of rights. The general check of rights does not, so test cases, data sets, simulations and monitoring go on. **A new write that changes what a project
decides needs this call.**

- Named people and a fix session pass. An approval passes when the approver, or whoever asked for it, is named.
- Going back always works: a release that ran in that environment before, a model version that was live before, a unit.
- Planned go-lives (`platform/units.ts`) and approved live settings (`platform/ops.ts`, `platform/due-changes.ts`) wait, and are made after the last day.
- Steps that follow a shared rule of another project keep their version (`platform/library.ts`).

## 3. The guided path

A new product is set up in seven steps, shown only while it has no rules. After that the page has four tabs, the way to
live: **Rules**, **Test**, **Approval**, **Go live**. A finished tab carries a tick. **Set up**, in the "…" menu, opens what is set
once: Data, Outcomes & reasons, Steps, Product details.

The backend answers the same seven steps before and after. Each says what is still missing and whose turn it is; none is
locked.

| Step | Done when | Whose turn |
|---|---|---|
| 1 Data | The product reads some data, and nothing it asked for is still missing | Author; Integration for data that was asked for |
| 2 Outcomes & reasons | Reasons exist | Author |
| 3 Steps | The product has its steps | Author |
| 4 Rules | Every step has a rule, and no rule is empty | Author |
| 5 Test | There are cases and all pass | Author |
| 6 Approval | Sent, signed off where a team validates, approved by someone else | Validation, then the approver |
| 7 Go live | Something is approved. Where a release is live: a release holds all that is approved, and it is live in the last environment of the path | Ops / Release |

Beside the name stand the state, whose turn it is and what callers get, from the same answer (`GET /platform/journey/:topicId`):
Draft → Testing → In review → Approved → Released → Live ("Live in *environment*" when a release answers). Without a live
release, Approved goes straight to Live.

A waiting product is locked: steps, rules, settings, name, retire. Shared reasons, data fields and lists stay editable; whoever
changes one is told first which waiting products have to be sent again.

## 4. Who may do what

Three questions, in this order. The first "no" ends it.

1. **Project role** (Project settings): can this person open the project, and may they change anything in it?
   A team never widens this.
2. **Team right**: area × action, in the projects and products the team works in (Admin › Teams).
   For a person in no team, the project role decides edits; approving, signing off and proposing live values need the mark an
   administrator sets on the person.
3. **Separation of duties**: never your own request, tests green, signed off when a team validates that area, unchanged
   since it was sent.

| Area | Holds | Standard editors | Standard approvers |
|---|---|---|---|
| Products | Products, their steps, rules, flows inside them, links to shared rules, settings, limits, cases. A limit for all products needs the right on every product | Credit Policy | Policy Approver |
| Shared rules | Rules outside a product | Credit Policy | Policy Approver |
| Models | Models, scorecards, adaptive models | Risk Modeling (Model Validation signs off) | Policy Approver |
| Data | Words, lists of values, reasons, segments, data sets | Credit Policy, Architecture | none of its own; a changed list or reason is approved with the products that read it |
| Integration | Flows, APIs, connections, triggers | Architecture | Architecture, Ops / Release |
| Release | Releases, environments, promote, roll back, import | Ops / Release | Policy Approver (roll back, and promotion to a stage that asks for approval) |
| Live settings | Live values | Credit Policy proposes | Policy Approver |
| Audit | Change history, evidence | | Audit / Management reads |

Custom areas take chosen projects, products, rules, flows or tags out of these areas and give them their own rights.

### What the right View decides

A team sees the rules, flows, products, data sets and connections of the areas it has any right in: editing, sending,
approving and releasing all include View. For an item outside them:

- Lists, searches and pages that add things up leave it out. "Used by" says how many more there are, without naming them.
- Opening it, its versions, its runs or its results answers "Your team cannot view this ...".
- A rule or a flow inside a product belongs to the product, so it follows the right on Products. A scorecard always follows
  Models. Data sets are for Data and for Models, data flows for Integration and for Data.
- Someone who builds a step still picks from everything in the project: what they may not view is there by name only.
- People who release follow the go-live checks and the path of every product by name, without opening it.
- A call belongs to what answered it and to the product it decided for. View on either shows it, in lists and in figures, so
  the people of a product see the calls that a shared or gateway flow answered for it. Such an answer holds the call and the
  name of the flow or rule, never its steps or lines. The same goes for a scorecard inside a product: in a challenger and in
  the numbers of the optimiser it is there by name, or not at all.
- What runs is not limited: a flow may use a data set that the person who starts it cannot see. Tests and approvals stay
  open to those who work on them.
- Starting a run on recorded calls, a data set, a query on a connection or the versions of a rule needs View on them, because
  the result gives them back: bulk runs, backtests, simulations, the optimiser and test suites.
- Reading a run somebody else started needs View on what it ran; that gives its figures: totals, outcomes, rates. Its rows
  (the list, the CSV, a comparison row by row, the samples of a simulation or of a try on a data set) also need View on where
  they came from: the data set, the flow whose calls were taken, or the connection that was asked. Rows that were typed in or
  uploaded belong to the run. Who started a run reads all of it.
- An export of a project or a folder is complete or is not made. Who may not view everything in it is told what is missing
  and can ask for the right, or export a release or one product. The file of one product may lack shared rules the person
  cannot view, and the test cases of those rules: its name, the file and the import say so. An import never removes a value
  that the file does not have: where it holds the product, the preview says that the value here stays.
- The inbox shows a note to whoever may open the page it leads to. The figures in a dashboard report are what its owner sees:
  the owner reads them in the note, and so do people from whom nothing in the project is hidden. Others open the dashboard.

People in no team, organizations without teams and API keys are not limited by View. A team whose Data right was never
set has View on data through its other rights, as before; an area set to nothing gives nothing.

In code reads use `services/view.ts`: `onlySeen` or `hiddenIn` for a list, `assertViewItem` for one item, `namesOnly` for a
picker (`?names=1`), and for recorded calls `runsSeen`, `SEEN_RUN` in SQL and `assertViewRun`
(with `BY_NAME` for the flow and rule behind a call), and for the rows of a run `assertViewRows`. `src/__tests__/view-right.test.ts`
calls every GET address of the Studio as a member of a team without View, so a new address that forgets the check fails there.

In code there is one check for changes: `assertEdit` / `assertEditItem` in `services/_access.ts`, over `can()` in
`services/access.service.ts`. The Studio asks the same question with `useCan()` in `lib/perms.ts` to hide what would be
refused. A new write path uses these; `assertProjectAccess(..., 'write')` alone is not enough.

## 5. Eight apps, one project

| App | For | Pages |
|---|---|---|
| Decision | Authors | Products, Rules, Shared rules, Data, Test results, Simulations. More: Compare products, Settings (with the limits), Data sets, Next best offer, Strategy optimiser, Why this result, Rule templates, Dependency map, Tools, Project settings |
| Model Lab | Modelers, validators | Models, Scorecards, Adaptive models, Backtests, Sign-off |
| Approvals | Approvers | Approvals; Test results for a reviewer without Decision |
| Integration | Architects | Decision APIs, Flows, Data sets, Data flows, Connections, Triggers, API keys, Webhooks. More: Jobs |
| Release Center | Operators | Releases (with the environments), Live settings. More: Ready to go live?, Release units, Export / Import |
| Monitor | Everyone | Overview, Live decisions, Dashboards, Data health, Alerts, API traffic. More: Executions across projects |
| Audit | Auditors | Change history, Decision traces, Evidence pack, All calls |
| Admin | Administrators | Projects, People, Teams, Sign-in, Safety, AI models. More: Organization, Areas and actions, Apps, Deleted items |

My work collects what waits for the person, over all apps. Help, in the user menu, shows `docs/user-guide.md`, built into the
Studio. Menus come from `lib/apps.ts`.

## 6. What is real

Read from the code, item by item, against three plans: easier to use, the features studied in other decision platforms, and
roles inside one project. *Real* means it works through to the end and the server enforces it.

| Part | Real | Partly: what is missing | Not there |
|---|---|---|---|
| Build | Products, all rule kinds, formula suggestions, shared rules, comparing products, a product from another, Excel in and out, start and end dates on rules and lines, a decision date from a data field, segments used in simulations, samples of data sets and live decisions | A product from a description only picks a template by its words. The tree is a list, not a drawing. Scorecards have no automatic bins. The AI helper reads text, not Word or PDF | |
| Check | Cases, case import, from a failing case to its line and to the change that made it fail, simulation on the engine and for a chosen day, versions side by side, swap set, champion and challenger, optimiser, limits, manual review against the daily capacity, live decisions saved as cases or as a data set | Money figures come from typed percentages, not from tables of assumptions | |
| Approve | Own work is never approved by its maker, for rules, products, models, scorecards, offers, live settings and promotions; sign-off; locking; comments | Models: a request is made by a person, not when training ends | |
| Release | Releases, single units, promotion path, go-live checks, planned go-live, roll back, notes on each move, freeze days of a stage, a freeze of the rules of a project, export and import | An import shows the values per environment and does not write them | Lookup tables per environment |
| Connect | Decision APIs, bodies flat or nested, flows, data flows, Oracle, PostgreSQL, REST, Kafka, client certificates for REST and PostgreSQL, webhooks with a log and later tries, replacing an API key, import from Excel workbooks, DMN and strategy XML, a report of an import that is signed off, running beside an old system, PMML and scikit-learn models | Each product has its own field names under the common envelope. Names are paired on the page for strategy XML only, values still need a prepared file. Data kept in the memory of one server | Freezing the answers of the old system. Ready connectors to a bureau or core banking. Calls answered later. ONNX |
| Watch | One record for every live decision with the version of the program that made it, why this result, dashboards, data health, alerts, broken limits, change history by person and by item, evidence pack | A live decision's trace does not link to its rule line | An alert by segment. Running one step again. A letter for the customer |
| People | Teams, area × action, custom areas, act as another person, time-limited fixes, sign-in per organization | Tests and approvals are read by everyone in the project. Tabs are the same for every team | Two-step sign-in for an organization's own people. Tasks handed to a case system |

Not proven by code alone: sign-in against a real directory, and the pages and alerts of Monitor on a real database under real traffic.
