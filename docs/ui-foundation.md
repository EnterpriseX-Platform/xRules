# Studio UI foundation (Carbon g10)

Shared building blocks so every screen looks and behaves the same. Use these; do not hand-roll headers, status colours or stage lines.

## Page frame — `FrameHead` (`@/components/ui/frame`)
`PageHead` (pipeline/ui) and `PageHeader` (layout/AppShell) both render `FrameHead`, so existing screens already get it.

```tsx
<PageHead title="Credit limit" status={<StatusPill status={rule.status} />}
  actions={<Btn kind="ghost">Run tests</Btn>}               // secondary: tertiary or ghost
  more={[{ label: 'Export', onClick }, { label: 'Delete', danger: true, onClick }]}  // rare: "…" menu
  primary={<Btn>Submit for approval</Btn>}                   // exactly one filled blue button, top-right
  lifecycle={<LifecycleBar stage="Testing" waitingOn="you" />} />
```
- The header is sticky inside `<main>`; it must sit directly in `PageContent` / `.page-pad`.
- Only one filled blue button: any extra `Btn kind="primary"` in the header is drawn as tertiary.
- `WorkArea` gives the main work area + optional right panel (`aside`, sticky) + a bottom history drawer (`history`).
- No explanation lines under titles, no tiles, greeting cards, spinners (use plain text or skeletons) or native select/checkbox/file inputs.

## Colour meanings
Tokens are in `globals.css` (`--cds-*` Carbon g10, `--st-*` text colours). Use `<Status tone>` or `StatusPill` / `Tag` / `Pill` (mapped):

| tone | meaning | Carbon token |
|---|---|---|
| `action` | primary action, links | interactive / link-primary `#0f62fe` |
| `pass` | pass, live, ready | support-success |
| `attn` | needs attention, waiting | support-warning (text `#8a3800`) |
| `fail` | fail, blocked | support-error |
| `draft` | draft, inactive | text-secondary / text-disabled |

Colour is never the only signal: the word is always shown, and each tone has its own mark shape (dot, triangle, square, ring). `toneOf(status)` maps a stored status word. No other colours for status; no rounded coloured number badges.

## Lifecycle bar — `LifecycleBar` (`@/components/ui/Lifecycle`)
Every work item (rule, product/topic, scorecard, flow, API) shows Draft → Testing → Waiting approval → Ready → Live.
`stageOf({ status, pendingReview, approved, testsRun })` picks the stage. Pass `waitingOn` (team or "you") and `next` (one button) only for the actor who should act.

## Roles
Menus come from `TEAM_MENU` in `lib/modules.ts`, filtered by `perms.rights` (team × area × action). Items a user cannot use are hidden, not disabled; people in several teams get the union. Admins see every page by their rights; to preview a team, use "View as team…" (Act as) in the profile menu. Add new areas/actions to the `need` list of a menu item — do not add new permission checks.

## Conveniences (built once, on every page)
- Toast with Undo: `toastRemoved(message, undo)` (`lib/listRemove`). Every removal says what changed and offers Undo; rule editors do it for rows, columns, bands, conditions. Deletes are stamped soft deletes (projects: admins restore on Projects).
- Tables: sticky headers everywhere; `Table` (pipeline/ui) adds a search box when it has more than 8 rows (`search` to force).
- "Jump to" in every page header: the page's `h2` sections and "Next failing" (anything marked `.st-fail` or `data-status="fail"`).
- ⌘K palette: go to, Run tests, Submit for approval / Sign off, Next failing case, Next in inbox. It presses the page's own button by label, so name buttons with the glossary words.
- Scroll position is remembered per page; the last project is remembered (`useProject`).
- Split view: `WorkArea aside=` keeps a results panel sticky beside the work.

## Approval steps
Draft → Testing → Waiting approval → Ready → Live. Where a team holds `validate` in an area (default: Model Validation on models), Validation signs off on the evidence first (`POST /platform/reviews/:id/signoff`), then the approver approves. Separate people; the submitter can do neither.

## Glossary (`lib/glossary.ts`)
Test (not Try / Try once) · Test case · Run tests · Simulation · Submit for approval · Approve · Release · Go live · Live · Draft · Product (API: topic) · Decision flow · Scorecard · Live setting. URLs keep their old words.

## Lists: grouping, tags, collections, views (`GroupedList`, `@/components/ui/GroupedList`)
Every list page (rules, flows, APIs, scorecards, products, test results, approvals, release history) uses one Carbon data table (`GroupedList`): one toolbar row (search; Filter side panel; View menu; the page's one create button via `primary`), active-filter tags with Clear all and "N of M", batch-action bar replacing the toolbar when rows are selected (`bulkActions`), row actions only in the trailing … menu (`rowActions`), "No items match these filters · Clear filters"; plus: search, Group by (Product, Project, Tag, Status, Owner, Last changed by week or month, none) with collapsible counted groups, tag filter, collection filter, sort, bulk select (Add to collection, Add tag).
- Structure is fixed: tenant › project › product › items; items with no product group under "Shared" (always last).
- Tags: many per item, made on the fly (`PUT /platform/tags/:kind/:id`). Folders are gone; their paths were migrated into tags.
- Collections: hand-picked, display-only, private or shared with the team. Views: filters + group-by + sort, private or shared, can be pinned under the app's side menu (`/platform/list-views`). Neither changes ownership or rights.
- The last group-by, filters and sort per list are remembered in the browser.

## Apps
Eight apps (Decision, Model Lab, Approvals, Integration, Release Center, Monitor, Audit, Admin) defined in `lib/apps.ts`: URL, rights that open it, its 4–6 side-menu pages. Organization settings › Apps overrides the rights per tenant. Add a page to an app by adding a `nav` item there; `appOfPath` maps old URLs to their app.
