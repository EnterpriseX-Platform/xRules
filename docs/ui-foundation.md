# Studio UI foundation

Carbon g10 colours on soft shapes. Shared building blocks so every screen looks and behaves the same: use these; do not hand-roll headers, tables, buttons, status colours or stage lines.

## Shapes and sizes
All in the "Shapes" part of `globals.css`; pages get them from the shared parts and write no radius, shadow or field style of their own.

| Part | Rule |
|---|---|
| Top bar | `#161616`, 56px. The app switcher at the far left opens My work, the apps this person has and All apps. The logo stands beside it, over the side menu. Then the project menu (only on pages of a project or of all projects) and the environment, their label over their value, with no frame and no line between the parts (the project menu gets a fill when pointed at or open); the organization's name is in the account menu; the one search box (from 900px, an icon below that); the bell (a dot when something waits), the assistant and the account as 40px buttons. No links to pages in it |
| Side menu | the pages of the app on screen only, white, 252px: My work, the app's name with its icon, its pages, the pages used less under More. Rows 34px with an icon and 6px corners; the open page is solid `#0f62fe` with white words. What waits for the person is a small red number. On a page of no app (My work) it lists the apps. Its last row, Collapse, folds it to 56px with one icon per page; under 1056px it starts folded until the person chooses. The search finds pages of every app |
| Page | one white card on `#f4f4f4` (`.page-pad`): 20px under the top bar, 24px from the menu and the window, 20px inside, 8px corners. A page sets no outer spacing of its own. Titles 20px in `#0043ce`. Only the flow editor fills the whole room |
| Page title | 20px semibold on the grey page |
| Buttons (`Btn`, `.btn-*`) | 36px, 6px corners, 13px words. Filled blue for the one main action; the others white with a line |
| Fields (`.input`, `Dropdown`, `Select`) | white, 36px (`.input-sm` 32px), a line all round, a 3px soft blue ring in use |
| Lists (`.list-box`) | white, 8px corners, a thin line; column names on `#f4f4f4` with a 2px line under them; rows 44px |
| Menus and floating boxes (`.pop`) | white, 8px corners, a line and one shadow |
| Dialogs (`Modal`) | 12px corners, buttons at the bottom right |
| Status (`.st`) | the word in a tinted capsule |

## Page frame — `FrameHead` (`@/components/ui/frame`)
`PageHead` (pipeline/ui) and `PageHeader` (layout/AppShell) both render `FrameHead`, so existing screens already get it.

```tsx
<PageHead title="Credit limit" status={<StatusPill status={rule.status} />}
  actions={<Btn kind="ghost">Run tests</Btn>}               // secondary: tertiary or ghost
  more={[{ label: 'Export', onClick }, { label: 'Delete', danger: true, onClick }]}  // rare: "…" menu
  primary={<Btn>Send for approval</Btn>}                   // exactly one filled blue button, top-right
  lifecycle={<LifecycleBar stage="Testing" waitingOn="you" />} />
```
- The header is sticky inside `<main>`; it must sit directly in `PageContent` / `.page-pad`.
- Only one filled blue button: any extra `Btn kind="primary"` in the header is drawn as tertiary.
- `WorkArea` gives the main work area + optional right panel (`aside`, sticky) + a bottom history drawer (`history`).
- No explanation lines under titles, no tiles, greeting cards, spinners (use plain text or skeletons) or native select/checkbox/file inputs.

## Steps — `Steps` (`@/components/ui/frame`)
A task in numbered steps (a simulation, a new product) uses `Steps`: equal parts in one row that never wraps; in a narrow window only the open step shows its name.

## Colour meanings
Tokens are in `globals.css` (`--cds-*` Carbon g10, `--st-*` text colours). Use `<Status tone>` or `StatusPill` / `Tag` / `Pill` (mapped):

| tone | meaning | Carbon token |
|---|---|---|
| `action` | primary action, links | interactive / link-primary `#0f62fe` |
| `pass` | pass, live, ready | support-success |
| `attn` | needs attention, waiting | support-warning (text `#8a3800`) |
| `fail` | fail, blocked | support-error |
| `draft` | draft, inactive | text-secondary / text-disabled |

Colour is never the only signal: the word is always shown in its capsule. `toneOf(status)` maps a stored status word. No other colours for status; no rounded coloured number badges.

## Lifecycle bar — `LifecycleBar` (`@/components/ui/Lifecycle`)
Every work item (rule, product/topic, scorecard, flow, API) shows Draft → Testing → Waiting approval → Ready → Live.
`stageOf({ status, pendingReview, approved, testsRun })` picks the stage. Pass `waitingOn` (team or "you") and `next` (one button) only for the actor who should act.

## Roles
Menus come from the menus in `lib/apps.ts`, filtered by `perms.rights` (team × area × action). Items a user cannot use are hidden, not disabled; people in several teams get the union. Admins see every page by their rights; to preview a team, use "View as team…" (Act as) in the profile menu. Add new areas/actions to the `need` list of a menu item — do not add new permission checks.

## Conveniences (built once, on every page)
- Toast with Undo: `toastRemoved(message, undo)` (`lib/listRemove`). Every removal says what changed and offers Undo; rule editors do it for rows, columns, bands, conditions. Deletes are stamped soft deletes (projects: admins restore on Projects).
- Tables: sticky headers everywhere; `Table` (pipeline/ui) adds a search box when it has more than 8 rows (`search` to force).
- "Jump to" in every page header: the page's `h2` sections and "Next failing" (anything marked `.st-fail` or `data-status="fail"`).
- ⌘K palette: go to, Run tests, Send for approval / Sign off, Next failing case, Next in inbox. It presses the page's own button by label, so name buttons with the glossary words.
- Scroll position is remembered per page; the last project is remembered (`useProject`).
- Split view: `WorkArea aside=` keeps a results panel sticky beside the work.

## Approval steps
Draft → Testing → Waiting approval → Ready → Live. Where a team holds `validate` in an area (default: Model Validation on models), Validation signs off on the evidence first (`POST /platform/reviews/:id/signoff`), then the approver approves. Separate people; the submitter can do neither.

## Glossary (`lib/glossary.ts`)
Test (not Try / Try once) · Test case · Run tests · Simulation · Send for approval · Approve · Release · Go live · Live · Draft · Product (API: topic) · Decision flow · Scorecard · Live setting. URLs keep their old words.

## Lists: grouping, tags, collections, views (`GroupedList`, `@/components/ui/GroupedList`)
Every list page (rules, flows, APIs, scorecards, products, test results, approvals, release history) uses one data table (`GroupedList`): one toolbar over the table (search on the left; on the right **Filter** and the ⋮ menu for views, collections, columns and export). The page's create button is not in the list: it is the `primary` of its `PageHead`. Filter opens a box with one part per column: up to 8 values stand as buttons, more get a search box and a list to tick, numbers and dates a range; it applies at once and stays open. Then active-filter tags with Clear all and "N of M", batch-action bar replacing the toolbar when rows are selected (`bulkActions`), row actions only in the ⋮ menu at the left end of the row (`rowActions`), numbered pages under the table, "No items match these filters · Clear filters"; plus: search, Group by (Product, Project, Tag, Status, Owner, Last changed by week or month, none) with collapsible counted groups, tag filter, collection filter, sort, bulk select (Add to collection, Add tag).
- Structure is fixed: tenant › project › product › items; items with no product group under "Shared" (always last).
- Tags: many per item, made on the fly (`PUT /platform/tags/:kind/:id`). Folders are gone; their paths were migrated into tags.
- Collections: hand-picked, display-only, private or shared with the team. Views: filters + group-by + sort, private or shared, can be pinned under the app's side menu (`/platform/list-views`). Neither changes ownership or rights.
- The last group-by, filters and sort per list are remembered in the browser.

**Every table** (`GroupedList`, `Table`, `EntityTable`) has numbered pages above 50 rows (`Pager`: 50, 100 or 200 per page) and its search looks through all rows, not only the page on screen. In a box of 640px or less (720px for `Table`, which cannot drop columns) a table that does not fit shows each row as a block: the first column as the title, then one small line with the other cells (`lib/stack-rows`); so the first column is always the name.

## Nothing to show: `Empty` (`@/components/ui/frame`)
An empty list or page shows one short line in the middle and at most one tertiary button (`action`), none when the head already has it. In a `Table` give it as `empty`, alone on a page add `boxed`. `Table` says "Nothing here yet" by itself when `empty` is left out; `empty={null}` says nothing, for a list that is still being read.

## No decoration
No coloured bar at the side of a box, a message or a list entry; no glow, gradient or sparkles. A chosen entry has a light blue fill (`#edf5ff`) and, where it is a name, blue text (`#0043ce`). A message has a light fill and one thin line all round in its own colour. The colour of a line that a case used is its fill too.

## One menu open at a time
Everything that opens from the top bar (app switcher, project, notifications, account, the menu drawer of phones, search, the assistant) calls `useOneOpen(name, open, close)` (`lib/one-open`): opening one closes the others, so none lies over another. A new one there does the same.

## More options and short words
`MoreOptions` (`@/components/pipeline/MoreOptions`) folds the part of a form that has good defaults. `timeAgo` and `endingOf` (`lib/when-words`) say how long ago or how soon in words. `SettingRow` (`@/components/settings/SettingRow`) is one setting: its name, what holds now, its switch.

## Apps
Eight apps (Decision, Model Lab, Approvals, Integration, Release Center, Monitor, Audit, Admin) defined in `lib/apps.ts`: URL, rights that open it, its 4–6 side-menu pages. Organization settings › Apps overrides the rights per tenant. Add a page to an app by adding a `nav` item there; `appOfPath` maps old URLs to their app.
