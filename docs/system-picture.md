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
| Rule | Table, calculation, script, lookup, scorecard, model call, AI step. Draft plus numbered versions | Product, or shared |
| Shared rule | A rule used by many products: the same rules, a changed copy, or its own | Project |
| Data | Words (a business name for a field), lists of values, reasons, data sets | Project |
| Setting | A number per product (a cut-off). A live setting changes by request, without a release | Project |
| Case | An input with the expected answer. A product cannot be submitted while one fails | The thing it tests |
| Flow / API | Fetch, transform, call products, answer. An API is a set of operations, each a flow | Project |
| Model | Trained or uploaded; versions; one is published | Project |
| Release | A frozen set of approved versions. Whole project, or one unit with its own version | Project |
| Environment | A stage of the promotion path. Holds one release, plus releases of single units | Project |

Words on screen: product (not topic), data (not vocabulary), flow (not decision flow), case (not test). The database keeps
the old table names.

## 3. The guided path

A product page has seven steps. Each shows what is still missing and whose turn it is; none is locked.

| Step | Done when | Whose turn |
|---|---|---|
| 1 Data | The product reads at least one word | Author |
| 2 Outcomes & reasons | Reasons exist | Author |
| 3 Steps | The product has its steps | Author |
| 4 Rules | Every step has a rule, or is marked not used | Author |
| 5 Test | There are cases and all pass | Author |
| 6 Approval | Sent, signed off where a team validates, approved by someone else | Validation, then the approver |
| 7 Go live | In a release, and the release is live in the last environment of the path | Ops / Release |

State in the header, from the same answer (`GET /platform/journey/:topicId`): Draft → Testing → In review → Approved →
Released → Live in *environment*.

## 4. Who may do what

Three questions, in this order. The first "no" ends it.

1. **Project role** (Project settings): can this person open the project, and may they change anything in it?
   A team never widens this.
2. **Team right**: area × action, in the projects and products the team works in (Settings › Teams).
   A person in no team is decided by the project role alone.
3. **Separation of duties**: never your own request, tests green, signed off when a team validates that area, unchanged
   since it was sent.

| Area | Holds | Standard editors | Standard approvers |
|---|---|---|---|
| Products | Products, their steps, rules, flows inside them, settings, cases | Credit Policy | Policy Approver |
| Shared rules | Rules outside a product, links to them | Credit Policy | Policy Approver |
| Models | Models, scorecards, adaptive models | Risk Modeling (Model Validation signs off) | Policy Approver |
| Data | Words, lists of values, reasons, data sets | Credit Policy, Architecture | no approval |
| Integration | Flows, APIs, connections, triggers | Architecture | Architecture, Ops / Release |
| Release | Releases, environments, promote, roll back, import | Ops / Release | Policy Approver (roll back) |
| Live settings | Live values | Credit Policy proposes | Policy Approver |
| Audit | Change history, evidence | | Audit / Management reads |

Custom areas take chosen projects, products, rules, flows or tags out of these areas and give them their own rights.

In code there is one check: `assertEdit` / `assertEditItem` in `services/_access.ts`, over `can()` in
`services/access.service.ts`. The Studio asks the same question with `useCan()` in `lib/perms.ts` to hide what would be
refused. A new write path uses these; `assertProjectAccess(..., 'write')` alone is not enough.

## 5. Eight apps, one project

| App | For | Pages |
|---|---|---|
| Decision | Authors | Products, Rules, Shared rules, Data, Test results, Simulations. More: Compare products, Settings, Data sets, Next best offer, Strategy optimiser, Why this result, Rule templates, Dependency map, Tools, Project settings |
| Model Lab | Modelers, validators | Models, Scorecards, Adaptive, Backtests, Sign-off |
| Approvals | Approvers | Approvals; Test results for a reviewer without Decision |
| Integration | Architects | Decision APIs, Flows, Data sets, Connections, Triggers, API keys, Webhooks. More: Jobs |
| Release Center | Operators | Releases (with the environments), Live settings. More: Ready to go live?, Release units, Export / Import |
| Monitor | Everyone | Overview, Live decisions, Dashboards, Data health, Alerts, API traffic. More: Executions across projects |
| Audit | Auditors | Change history, Decision traces, Evidence pack, All calls |
| Admin | Administrators | Projects, People, Teams, Sign-in, Safety, AI models. More: Organization, Areas and actions, Apps, Deleted items |

My work collects what waits for the person, over all apps. Menus come from `lib/apps.ts`.

## 6. What is real

STATUS-TABLE
