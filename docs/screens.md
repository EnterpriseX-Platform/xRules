# Every screen, and what a person comes to do there

A screen is right when the person named here finds what they came for without scrolling or asking, and the one filled button
does the next thing. Change the row when the screen changes. Shapes and parts: [ui-foundation.md](ui-foundation.md).
Who the people are and how work travels between them: [system-picture.md](system-picture.md).

Rules for all of them:
1. **The work comes first.** The first thing under the title is what waits for this person or the list they came for, never numbers about it.
2. **One filled button, named after its result** ("Send for approval", not "Submit"). It is disabled only with the reason beside it.
3. **Every row answers why it is there, what comes next and who has it.** One state per row as a coloured word, the rest plain text.
4. **The name is never the part that is cut.** Ids, hashes and paths are secondary: small, after the name, or left to the detail.
5. **One name per thing**: the menu, the page title and the links to it use the same words.
6. **A form asks in the order a person thinks**, one column of related questions at a time, at most 760px wide; what has a good default is folded under "More options".
7. **What is rare is in the ⋮ menu**, what cannot be undone says what will happen before it does.

## My work and the launcher
| Screen | Who comes | To do what | Sees first | Filled button |
|---|---|---|---|---|
| My work | everyone, first thing in the morning | see what waits for me and start on it | the oldest thing that needs me, with its button; then the rest of the list | on the first item: Review, Fix cases, Release |
| Apps | someone with several jobs | go to an app | the apps, each with its open work | none |

## Decision
| Screen | Who comes | To do what | Sees first | Filled button |
|---|---|---|---|---|
| Products | Credit Policy | carry on with a product, or start one | each product's stage and its next step; above them the freeze, when the rules are frozen | New product |
| Product: Rules | Credit Policy | change a rule in the right step | the steps in order with their rules | Test, then Send for approval |
| Product: Test | Credit Policy | know whether the change is right | failing cases, expected beside given; in a case also why it fails, with who changed it | Run all cases |
| Product: Approval | author and approver | send it, or decide on it | what changed and whether cases pass | Send for approval / Approve |
| Product: Go live | Ops / Release | put what is approved in front of callers | which version answers where | Create release |
| Rules | Credit Policy, Risk Modeling | find a rule and open it | names with type, product and status | New rule |
| A rule | its author | read it, change it, try it, give a line or the whole rule its dates | the rule itself, full width; it saves by itself and says so. Dates are in the menu of a line and in Details, Settings | Test, then Send for approval |
| Shared rules | whoever keeps a common rule | change it once and know who is affected | rules with the number of products using them | Send for approval |
| Data | author; Integration for what was asked for | find a field, add one, see what uses it | names with type, source and uses | Add data |
| Data: Segments | Credit Policy | give a group of requests a name to use again | names with their conditions in words | Add segment |
| Test results | author, Validation | find what is broken | failing first, with how many | none (Fix cases is on the row) |
| Simulations | Credit Policy, Risk Modeling | know the effect of a change before asking for approval, also for a chosen day | earlier runs with their result; in a run also broken limits, manual reviews and segments | New simulation |
| Beside the old system | Credit Policy | find and settle where the product and the system it replaces differ | how much is the same, by result and by rule, most differences first; then the requests that differ | Start, then Upload old decisions |
| Compare products | Credit Policy | see where two products differ | rows that differ | none |
| Settings | Credit Policy | read or change a product's cut-offs | the values, a column per product | Save |
| Settings: Limits | Credit Policy | say what no decision may do, and see which limits hold | each limit with its product, what it does and its state | Add a limit |
| Data sets | author, Risk Modeling | get past applications in for a test or a simulation, take a sample of one | name, rows, how fresh | Upload file |
| Next best offer | marketing, policy | rank offers and test on one customer | the offers in order | Test |
| Strategy optimiser | Risk Modeling | find better cut-offs within limits | the question in three parts: from what, towards what, within which limits | Optimise |
| Why this result | anyone who has to explain a decision | find the case and read why | the search; then the outcome and its reason | Explain |
| Rule templates | a new author | start from something that works | templates by purpose | none (Use is on the card) |
| Dependency map | whoever is about to change something shared | see what will be touched | the map | none |
| Tools | whoever cleans up | find duplicates and unused parts | what can be cleaned, with its button | none |
| Project settings | project admin | say who may do what here, freeze the rules for some days | people with what they may change and approve; above them the freeze, when there is one | Edit project (Freeze rules is in the ⋮ menu) |

## Model Lab
| Screen | Who comes | To do what | Sees first | Filled button |
|---|---|---|---|---|
| Models | Risk Modeling | find a model, register one | name, published version, state, last quality figure | Register model |
| A model | Risk Modeling, Validation | train or import a version, compare, send for sign-off | the versions with their quality; which one is live | Start training / Send for sign-off |
| Scorecards | Risk Modeling | change points and see the effect | attributes and points | Send for approval |
| Adaptive models | Risk Modeling | watch what it learned, stop it when it drifts | each offer's rate and how sure it is | none |
| Backtests | Risk Modeling | run a version over past applications | runs with result and failures | New backtest |
| Sign-off | Validation | decide on a model version | what waits, oldest first | Review |

## Approvals
| Screen | Who comes | To do what | Sees first | Filled button |
|---|---|---|---|---|
| Approvals | approver, Validation | decide, quickly and safely | what waits for me, oldest first, with who asked and whether cases pass | Approve, beside the change |

## Integration
| Screen | Who comes | To do what | Sees first | Filled button |
|---|---|---|---|---|
| Decision APIs | Integration | publish an address, give it to a caller | name, address to copy, state, calls today | New API |
| An API | Integration | add an operation, say how it takes its body, try it, publish | operations with state | Publish |
| Flows | Integration | find a flow, change it | name, state, last run | New flow |
| Data flows | Integration | keep a data set filled | name, schedule, last run and whether it worked | New data flow |
| Connections | Integration | connect a system, see that it answers | name, last test and its answer, and whether the certificate of the server is not checked | New connection |
| Triggers | Integration | run a flow on an event or a time | what starts it, on or off, last run | New trigger |
| API keys | Integration | give a caller access, replace a key before it ends | who uses it, what it may call, when it ends | New key |
| Webhooks | Integration | tell another system what happened, see whether it got the message, send a test | address, events, when the last message was sent and how it went | New webhook |
| Case files | author, Integration | keep files of cases to test with | name, rows, which tests use it | Upload file |
| Jobs | Integration | find out why something in the background failed | failed first, with what went wrong | none |

## Release Center
| Screen | Who comes | To do what | Sees first | Filled button |
|---|---|---|---|---|
| Releases | Ops / Release | move what is approved along the path with a note, roll back | each stage with what is live and what can move; in a release its moves, with who asked, who approved and the note | New release |
| Live settings | Ops, policy | change a value now, with approval | values with who may change them | Ask to change |
| Ready to go live? | Ops / Release | be sure before the date | what stops it, each with who fixes it | Run all checks |
| Release units | Ops / Release | release one part on its own, now or at a time, or cancel a planned go-live | units with their latest and live versions, what is planned, and until when it waits for a freeze | New release |
| Export / Import | Ops / Release | carry a project to another installation | two tasks: Export, Import | Export / Import N as drafts |

## Monitor
| Screen | Who comes | To do what | Sees first | Filled button |
|---|---|---|---|---|
| Overview | Ops / Release | know whether anything is wrong now | what needs attention, worst first | none |
| Live decisions | Credit Policy, Risk Modeling | see whether decisions moved, broke a limit or fill the day of the reviewers | approval rate and score now against before, then what moved most, segments, broken limits and manual reviews | none |
| Dashboards | whoever reports | open or build a view | dashboards | New dashboard |
| Data health | Integration | see whether data is fresh | stale data first | none |
| Alerts | on call | take an alert and close it | what fires, since when, who has it | Add alert |
| API traffic | Integration, Ops | see load, errors and slow answers | calls and errors over time, then per operation | none |

## Audit
| Screen | Who comes | To do what | Sees first | Filled button |
|---|---|---|---|---|
| Change history | auditor | answer "who changed what, when and why", for one person or one item | what changed in words, who, when, reason | none |
| Decision traces | auditor, support; author | find one decision and explain it; keep decisions as a data set or as test cases | the search; then outcome, reason, version | none (Save as data set and Save as test cases are in the ⋮ menu) |
| Evidence pack | auditor | hand over proof for a period | the period; then what the pack holds | Export PDF |
| All calls | support | find one call by time, product or id | when, what was called, outcome, how long | none |

## Admin
| Screen | Who comes | To do what | Sees first | Filled button |
|---|---|---|---|---|
| Projects | organization admin | open a project, start one | projects with their purpose and size | New project |
| Import rules | author; approver for the sign-off | bring in rules of another system, pair the names, compare with old answers, accept or return the import | what could not be read; then the fields, the parts and the differences | Create project |
| People | organization admin | add someone, change what they may do, remove them | name, teams | Add person |
| Teams | organization admin | say what a team may do | the chosen team's rights as a table; the same in words | Save |
| Sign-in | organization admin with IT | connect the company's sign-in | on or off, then the values to exchange | Save |
| Safety | organization admin | decide how strict the rules are, how long an API key may last and how long decisions are kept | the switches with what they mean now | Save |
| AI models | organization admin | connect a model, choose which job uses which | connections and whether they answer | Add connection |
| Organization | organization admin | name, language, currency, time zone | the form | Save |
| Apps | organization admin | decide who sees which app | apps with who sees them | Save |
| Deleted items | organization admin | bring something back | what was deleted, by whom, until when it is kept | none (Restore is on the row) |
