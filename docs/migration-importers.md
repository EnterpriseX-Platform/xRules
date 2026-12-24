# Migration importers and reference templates

Studio: **Projects › Import rules** (`/projects/import`) and **Projects › Start from a template** (`/projects/templates`).
API (tenant-scoped, signed in): `/migrate/...`.

| Call | What it does |
|---|---|
| `GET /migrate/importers` | Importers, whether each is built, and its format assumptions |
| `POST /migrate/preview` `{ base64 \| text, fileName, importer?, fieldMap? }` | Reads the file; returns the mapping report and what would be made. For a strategy XML also `fields: [{ path, type }]`, at most 2,000, and `fieldsLeft`, how many more names the file has. Creates nothing. Not for viewers; a person may have one file read and three waiting, the next answers 429 |
| `POST /migrate/import` (same body, `name?`) | Creates a project: words, reason codes, a steps topic, reference tables. The report is kept on the topic. A file without a decision table makes no project |
| `POST /migrate/topics/:id/compare` `{ cases: [{ name, input, expected, at? }] }` | Runs every case through the topic, compares with the expected values, saves the cases as topic test cases, returns the match rate by case group and field. A case with `at` is decided on that day, unless its input names a decision date |
| `POST /migrate/pairs` `{ projectId, fields }` | The words of the project and suggested pairs: `{ words, pairs: [{ word, legacy, score }] }`. By name only, no AI model. Needs the right to edit products |
| `GET /migrate/projects/:projectId` | The imported products of a project; per product also `signoff` (the last one; `current` is false when the results changed since) and `canSign` |
| `POST /migrate/topics/:id/signoff` `{ decision: "accepted" \| "returned", note? }` | Accepts the import or returns it; `returned` needs a note. Needs the right to approve products, and somebody other than the person who imported it. Written to the audit log as `migration.signoff` |
| `GET /migrate/topics/:id/report.xlsx` | The conversion report as a workbook. Needs the right to export data |
| `GET /migrate/topics/:id/dmn` | The topic's decision tables and calculations as DMN 1.3 (download). Refused for a product with dates on lines or rules, and the message names them: DMN has no place for dates |
| `GET /migrate/ai` · `POST /migrate/ai/suggest` | AI-assisted field mapping through the workspace's configured model only. Hosted cloud models are refused; with no in-house model the answer is "No AI model connected" |
| `GET /migrate/templates` · `POST /migrate/templates/:key/create` | Template gallery; creates a project from a template, runs its tests and adds its decision API |

## Excel workbook of decision tables (built)

- `.xlsx`, `.xlsm` and `.csv`. `excel.ts` turns the file into a list of sheets first, so `parse` reads text like every other importer.
- One table for each block of rows, also side by side with an empty column between them, or under each other without an empty row. Two rows of names are read as one. IF / THEN (or Condition / Action, Input / Output) above the columns say which are asked and which are given, else it is guessed and marked `partial`.
- The preview has `tables`, one entry for each table with its columns. Send `fieldMap: { "tables": { "<key>": { "roles": ["if", "then", "note", "skip", …], "hitPolicy": "FIRST" | "COLLECT" } } }` to put a guess right. `null` in `roles` means that the person did not choose: the guess stays, and stays marked as one.
- A column under IF asks, whatever its name. "No." is a note where it numbers the lines, "Line", "Rule", "Row" and "ID" only as the first column, and a remark is a note; what is not plain is marked as a guess. The report names every column under IF or THEN that is no condition or result.
- What a cell may say is listed in the [user guide](user-guide.md#bring-in-rules-from-excel). A cell that cannot be read is `unmapped` with its address in the sheet; a date among numbers is reported, because Excel makes one of "1-5".
- Notes of one kind in a column are one row of the report: the first cell, how many more lines say the same, and where the first of them stand. A cell that cannot be read has a row of its own. What is said of the workbook and of whole tables comes before the rows for single cells.
- Each text is tried on the table engine while the file is read, so "A+" or "Owner/Partner" is asked for as it is written. A text that could mean something else (a grid, a blank under a value, a name that is not a column) is `partial` with the reason.
- What no pattern reads is looked at once more, as part of its column. A condition kept as a text that holds a word or sign of a comparison, a range, a list or a negation ("Gold only", "Gold - Platinum", "5pts" among numbers) is `partial`: a guess, "read as the text …". So is a result text that looks like a calculation ("twice the salary"). Each such text is named at its first cell, with the number of the others. Quotes around a text say that it is one, and end the note. Several names of one kind in a column ("Above average", "Below average") are names.
- A formula typed as text is worked out for each request: `Income * 5`, `MIN(Income * 5, 50000)`, `IF(Grade = "A", 5, 1)`, also after a comparison (`<= ROUND(Income * 0.4, 0)`). It may use the columns of the workbook and the functions listed on the import page. Write numbers in it without a comma for the thousands, and texts in quotes. A formula that cannot be worked out is `unmapped` and is not a silent text. `DAYS`, `MONTHS` and `YEARS` count from the first day to the second, and a column they are asked of holds days, unless its cells are numbers.
- A cell with a formula of Excel gives its last value, also 0 and FALSE. An error, or a formula without a kept value, is `unmapped`, also when the other formulas of the file have theirs; one that gives an empty text is an empty cell. A number counts as Excel shows it to 15 digits; a number format that adds zeros or a sign in front (`00000`, `">="0`) is read with the number.
- A range of days may be written `2025-01-01 to 2025-12-31`, `01/01/2025 - 31/12/2025` or with the name of the month. A year in a column of days is its days: "before 2024" is before 2024-01-01, and it is `partial`. Any other number there, a month alone, a year of two digits and a time of day are reported.
- Whether a column holds days is decided from its cells, in every table that has it and in the test cases; then from its formulas (a column that is multiplied or divided holds numbers, one that `YEARS` is asked of holds days); then from the columns it is compared with. Only then does a title count, and only one that starts or ends with the word ("Due date", "วันที่เปิดบัญชี", "วันครบกำหนด") and speaks of no amount, score or count ("Balance on due date", "Days past due date").
- A comparison of columns whose cells and formulas say nothing is `partial`: "compared as days because of the title …", or "compared as numbers, since no cell says …". One value in a cell of either column, or in a test case, settles it. A calculation that is refused because of such a title names the title, and a comparison of a column of days with a column of numbers is `unmapped`.
- A year of the Buddhist era (2401 to 2699) is read as such in a text and in a date cell: 1/1/2567 is 2024-01-01. Years such as 9999 stay.
- Reported as `partial`, because the file may mean something else: "n/a" as any value, "*" in a text, "A and B", "A to C", plain numbers above 1 beside percentages (written with the sign, or number cells that Excel shows as a percentage), "101,102" as one number, a cell merged over several columns, crossed-out cells, and lines below "Else".
- "Under 18" among names ("Adult", "Senior") is read as a comparison with a number and named; where most lines are numbers it is the name that is reported.
- "Default" as the last line answers every other request, and the report says so. It is a value where the title speaks of the status of a loan, an account or a payment, where the column holds a word such as "Overdue" or "NPL", or two such as "Current" and "Closed" (one of these is enough under a title such as "Account" or "Payment"), or where another line says "Else"; that is reported too.
- The name of a column goes before a word that compares: "Max loan" is not "at most Loan" where a column has that name.
- A column has one data path in the whole workbook, in capitals or not. A path given as `Income [applicant.income]` wins.
- Titles that differ by a sign, such as "Down payment" and "Down payment (%)", get paths of their own (`Down_payment`, `Down_payment_pct`) when they stand in one table, or when two tables ask for both or give both. Where one is only given and the other only asked for elsewhere they stay one value. Both cases are `partial`, and so is every path that two different titles share.
- A table runs after the tables whose results it asks for, compares with or works out from.
- Columns named "Expected …" make a sheet of test cases. They are run at import, and `/migrate/topics/:id/compare` takes such a file as `{ base64, fileName }`.
  A column named "Decided", "Decided at" or "Decision time" says when a case was decided (`at`) and is no input. A case whose name is only its row number carries `counted: true`.
  In a file of old decisions a cell that cannot be read stops the file, and the message names the cell. So do two columns with one name that hold different values.
- A file of old decisions, for a comparison or for a run beside the old system, is read with the words of the project (`casesIn`). A title that is a word of the project (capitals, spaces and the way its sign is written aside) takes the path of that word, and no other title gets it.
  Where it cannot be told which column a word is, such as "Income (%)" in the file and only "Income" in the project, the file is stopped and the columns are named. A path behind the title, `Income (%) [Income]`, settles it. An answer keeps the name it has in the file.
- Limits: 60 sheets, 20,000 rows in a sheet, 120 columns, 250,000 cells (merged ones count), 20 MB unpacked. They are checked before the workbook is opened.
- `.csv` may use a comma, a semicolon or a tab, in UTF-8, UTF-16 or the Thai code page of Excel.

## Adding an importer

An importer is a plug-in in `apps/xrules-backend/src/platform/migrate/`: an object with `key`, `name`, `formats`,
`detect(text, fileName)`, `assumptions` and `parse(text, opts) → ImportPlan` (`types.ts`). Add it to `IMPORTERS` in
`index.ts`. An import plan is plain data — topics with steps, rules (decision tables, calculations, scripts), words,
reason codes, reference tables and the mapping report (one row per source element: kind, target, mapped / partial / unmapped, note).
Importers never write to the database; `applyPlan` does.

## DMN 1.3 (built)

- A `<definitions>` document in the DMN 1.1–1.3 namespace; decisions are `<decision>` elements with a `<decisionTable>` or `<literalExpression>`.
- A decision's output name is its variable name (or the decision name); table input columns read the word named by their `inputExpression` text. Names with spaces become data paths with underscores.
- Hit policies: FIRST and ANY map as they are; UNIQUE maps to FIRST (partial: where two rows match, the first one answers); PRIORITY maps to FIRST in row order (partial); COLLECT and RULE ORDER map to COLLECT; OUTPUT ORDER maps to COLLECT in row order (partial); aggregations (SUM, COUNT, …) are reported as partial.
- The DRD (`informationRequirement` / `requiredDecision`) gives the step order: a decision runs after the decisions it requires.
- FEEL read: numbers, strings, true/false/null, names, `+ - * / **`, comparisons, and/or/not(), if-then-else, and min max sum mean count floor ceiling decimal round exp log.
  Unary tests: `-`, literals, lists, `< <= > >=`, ranges `[a..b]` `(a..b]` `[a..b)`, `not(…)`, `null`.
- Not read (reported unmapped): boxed contexts, invocations, relations, lists as values, function definitions, business knowledge models, decision services, for/some/every, filters, date/time/duration values and other FEEL functions.
- Export writes `inputData` for every word no decision produces, one `decision` per decision table (input/output columns and rules) and one per calculation line (`literalExpression`), linked by `informationRequirement`. Script rules are skipped and listed.

## Strategy design export, `<client_system>` XML (built)

- Root `<client_system>` with a `<data_universe>` of `<data_source>/<characteristic>` (data_type 1 = number, 2 = text).
- Logic in `<component_lib>`: `user_script_func`, `derived_data`, `sub_pop`, `class_set` (`base_class_set/interval/range`), `strategy_table` (`table/row/col` and `execution_script`), `policy_rule`, `policy_rule_set`, `score_card`, `process_flow`, `subroutine_flow` (`flow_ref`), `tree`, `action_setter`, `business_objective`.
- The first process flow under `<business_objective_flow>` is the entry. A class-set split at its first level is read as the call split; one topic step is made per call.
- In a process flow the `<outcome_flow>` is the editor's leaf template and does not run; a process object runs its own step, then nested objects, then the chosen branch (sub-population True/False, class-set band, tree outcome).
- A user function's parameters are the unqualified names (no dot) its script reads, in order of first use.
- Class-set ranges: quoted lists (`"A","B"`), single numbers, or bands like `15000-29999.99`, `lo-1.99`, `30000-high`.
- Dates compare as day numbers; `SYSTEMDATE` is the case's `decisionDate` (or today).
- Policy rule sets: rules fire per category; the decision category is the first category in the category sequence with a fired rule, else the last one; reason codes are listed by category order, then rule priority.
- Each step is a Script rule that carries the strategy model and the runtime (`strategy-runtime.ts`); the strategy runs as written, with no hand translation. Strategy tables and class sets are also created as decision tables beside the steps for reading.
- **Field map** (optional JSON): `{ inputs: [{ from: "<your word>", to: "<legacy path>", values?: { "Female": "F" }, code?: true }], outputs: [{ to: "<your word>", from: "<legacy path>", values?, join?: ":" }], stopWhen?: { path, in: [...] } }`.
  It pairs the calling system's names and codes with the legacy data dictionary; `code: true` keeps the code before ":"; `stopWhen` stops the call sequence when a call answers with a final outcome. Without a map the steps read and write the legacy paths themselves.
- Not read (reported): component types not listed above, and any script the parser cannot read.

## Blaze Advisor SRL / XML (planned)

- SRL text: rules as `rule <name> is if <condition> then <actions>.`; rulesets become rule lines in a step; `NdDecisionTable` XML becomes decision tables.
- Ruleflows (`NdRuleflow`) give the step order; BOM classes (`NdBomClass`) give the words with dotted paths.
- Out of scope: Java/SRL functions with side effects and pattern-matching rules over collections (reported unmapped).

## Pega decision rules (planned)

- An exported archive or XML with `Rule-Declare-DecisionTable`, `Rule-Declare-DecisionTree`, `Rule-Obj-When`, `Rule-Decision-Scorecard` (`pxObjClass`).
- Decision table: `pyColumns` inputs (`.Prop`), `pyRows` conditions, `pyReturn` results; "Evaluate all rows" → COLLECT, else FIRST. Trees flatten to ordered tables; when rules become rule lines; scorecards keep their cut-offs.
- Out of scope: strategies (Next-Best-Action canvases), data pages and activities.

## Pair the names of a strategy file

A strategy XML added to a project that has words shows a **Fields** table on the import page (`pairing.ts`; in the Studio `projects/import/Pairing.tsx`).

- Names written alike are suggested: `monthly_income` with `App.MonthlyIncome`. A pair of a number with a text is weaker, and two names that are equally near get no suggestion.
- A person chooses the legacy name, and **Input** for what is sent or **Answer** for what comes back. Every suggestion starts as Input, because the file does not say reliably which names it sets. **Use these pairs** reads the file again with that field map, and the import sends the same one.
- Once inputs are paired only those are read, so pair every input the strategy needs, or none; an input left out is blank. The same goes for answers.
- To translate values (`existing` to `E`), join a list or stop early, drop a JSON field map. What it says stays with the pairs that keep both names.
- Importing with pairs needs the right to edit data as well as products.
- While the rules of a project are [frozen](user-guide.md#freeze-the-rules-of-a-project), an import into it is refused with 409 `PROJECT_FROZEN`. An import that makes a new project is not.
- A new project has no words to pair yet. DMN and Excel files give no list of names.

## Report and sign-off

**Download report** gives a workbook with the sheets Summary, Elements, Skipped, By result, By rule, By reason, Differences, Beside the old system (when there is one) and Sign-off. Before the first comparison only Summary, Elements, Sign-off and Beside the old system are there, and Skipped and By reason only when they have rows. Differences holds at most the 500 cases that are stored; the summary says so when there are more.

An approver who did not import the file accepts the import, or returns it with a reason. The sign-off belongs to the results at that moment: after another comparison the page says that the results changed since. It covers the mapping and the last comparison only. A rule changed afterwards does not make it out of date, and it can be given before anything was compared. For a product imported before this version, who imported it is looked up in the audit log; where nobody is found, any approver can sign.

## Reference templates

Credit card origination, Credit line increase, Portfolio management / B-score and Payment holiday (skip / defer) are built;
Personal loan and Collections are listed as coming. Every built template ships its words, a steps topic (tables and
calculations), reason codes, test cases and a decision API. All names, cut-offs and cases are made up.
`src/__tests__/migrate.test.ts` checks that every template test case passes and that each built template has steps, reasons and cases.

## Compare with old results, and the sample files

- `docs/samples/` holds a made-up strategy (`unsecured-strategy.xml`), its field map and 48 old results with a few deliberate differences.
- A strategy file imports without a field map: the answer then holds the values the strategy set, under their own names. In a field map an output named `reasons` stays a list and raises the reason codes of the product.
- The report says `partial` or `unmapped` for a part of a strategy the runtime does not support or cannot find; after a comparison the parts that did not run are listed.
- A comparison counts matches by field, by case group, by rule and by reason. The cases are kept as test cases only when asked (`keep`). It runs the first 2,000 cases and gives the number left out.
