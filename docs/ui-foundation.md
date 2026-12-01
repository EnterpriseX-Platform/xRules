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
Menus come from `TEAM_MENU` in `lib/modules.ts`, filtered by `perms.rights` (team × area × action). Items a user cannot use are hidden, not disabled; people in several teams get the union. Admins have a "Show everything" switch in the side menu (`localStorage xrules:showAll`). Add new areas/actions to the `need` list of a menu item — do not add new permission checks.

## Conveniences
- Toast with Undo: `toastRemoved(message, undo)` / `useToasts` (`lib/listRemove`).
- Table headers are sticky everywhere (`main table thead th`).

## Glossary (`lib/glossary.ts`)
Test (not Try / Try once) · Test case · Run tests · Simulation · Submit for approval · Approve · Release · Go live · Live · Draft · Product (API: topic) · Decision flow · Scorecard · Live setting. URLs keep their old words.
