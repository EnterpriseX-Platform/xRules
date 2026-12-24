# User guide

For the people who write, approve, release and explain decisions. One page for each task. Names in **bold** are the words on the screen. What you see depends on your rights: a button you may not use is not shown, and a rule, flow, product, data set or connection your team has no right to view is left out of lists. If a page says **Your team cannot view this product**, ask an administrator for the right View under **Admin**, **Teams**.

- [Change a cut-off and send it for approval](#change-a-cut-off-and-send-it-for-approval) (author)
- [See why a test case fails](#see-why-a-test-case-fails) (author)
- [Decide on a change](#decide-on-a-change) (approver)
- [When does a change reach callers?](#when-does-a-change-reach-callers) (everybody)
- [Choose the day a case is decided for](#choose-the-day-a-case-is-decided-for) (author)
- [Give a line or a rule its dates](#give-a-line-or-a-rule-its-dates) (author)
- [Set limits for decisions](#set-limits-for-decisions) (author)
- [Plan manual reviews](#plan-manual-reviews) (author)
- [Put a release live](#put-a-release-live) (release manager)
- [Put one part live at a planned time](#put-one-part-live-at-a-planned-time) (release manager)
- [Freeze the rules of a project](#freeze-the-rules-of-a-project) (administrator of the project)
- [Find why a decision was made](#find-why-a-decision-was-made) (reader)
- [Work with recorded decisions](#work-with-recorded-decisions) (author)
- [Work with segments](#work-with-segments) (author)
- [Bring in rules from Excel](#bring-in-rules-from-excel) (author)
- [Pair the names of a strategy file and sign off an import](#pair-the-names-of-a-strategy-file-and-sign-off-an-import) (author and approver)
- [Run beside the old system](#run-beside-the-old-system) (author)
- [Replace an API key](#replace-an-api-key) (integration)
- [See what a webhook sent](#see-what-a-webhook-sent) (integration)
- [Choose how long decisions are kept](#choose-how-long-decisions-are-kept) (administrator)

The number beside **Approvals** in the side menu and the number on the bell are the same: the changes that wait for you.

Beside the name of a product stand its stage, who has to act and what callers get. The tabs under the name are its way to live: **Rules**, **Test**, **Approval**, **Go live**. A tab with a tick is finished. The list **Products** shows the same for every product, with its **Next step**.

---

## When does a change reach callers?

There are two ways, and the tab **Go live** of the product says which one you have.

- **No release is live.** Callers get each approval at once. The approver's button says **Approve and go live**.
- **A release is live.** Callers get the versions in that release. A rule approved after it says, for example, **Approved v2, live v1**. Version 2 reaches callers when a release that holds it goes live. A shared rule says only **Approved v2**: each product decides which version it uses.

To choose the moment yourself, [put a release live](#put-a-release-live). From then on callers get what is in the release.

---

## Change a cut-off and send it for approval

Example: the lowest income for a product goes from 15,000 to 18,000.

1. Open the app **Decision**, then **Products**, and choose the product.
2. On the tab **Rules**, open the rule that holds the cut-off. If another tab is open, choose **Rules** first: a product opens on the tab your team works in.
3. On the tab **Edit** of the rule, change the value. It is saved as a draft: callers still get the live version. The list of rules then says, for example, **Draft, live v1**.
4. Go back to the product and open the tab **Test**. Press **Run all cases**. Switch on **Failing only** to see what is left.
   - Choose a case to see the value it expected, the value it got, and the step that set it. A case that passed before also says [why it fails now](#see-why-a-test-case-fails).
   - Grey text on a case is a note, for example that no value came in for a data field. It is not a failure.
   - **Try your own input** runs the product on data you type.
5. Open the tab **Approval**. **What you send** lists every changed line, the old one beside the new one.
6. In the panel **Before you submit**, write the reason under **Why**.
7. Press **Send for approval**. If something is missing, the line **Cannot be sent yet** says what.

What happens next: the product waits for an approver. You cannot approve your own change. If it is sent back, the reason is on the request and you change the draft and submit it again.

**Several steps at once.** A step that calls a rule you sent as well, or reads a value that another of your steps works out in a calculation or a table, waits until that one is approved. The request says which. Steps that need each other can be approved in any order.

**The cut-off is not in a rule.** It may be a value per product, on **More**, **Settings**, or a live setting, in the app **Release Center** under **Live settings**. A live setting has its own approval.

**Changes not approved yet.** Reasons, lists, data and settings are shared. When you change one of them, a live product keeps the content that was approved. The head of the product then says **Changes not approved yet** and what changed. Press it to open the tab **Approval** and send the product.

**It cannot be deleted.** A rule that a live product or a live release uses cannot be deleted. The page names the product or the release: take the rule out of it, have that approved, then delete the rule.

---

## See why a test case fails

A case that passed before and fails now says what is different since then.

1. Open the product, then the tab **Test**, and choose the failed case.
2. Under the values that failed, read the cause. Each line names one thing, for example "Rule Affordability" or "Setting max DSR", with the person who changed it last and the time.
3. Choose the person and time to open that change in **Change history**. "2 earlier changes" beside it says that there were more since the case passed.

The heading says how sure it is:

- **Certain cause**: everything the answer can depend on was compared, only this is different, and the case reads nothing that it did not read when it passed. Or only the expected values of the case were edited, and the old ones would still pass.
- **Likely cause**: anything else. Several things changed, an edit made the case read something new, a step failed, the case ended in an error or took too long, something was edited or a new day began while the cases ran, or another version of XRules ran. It is also the word where something takes part that cannot be compared completely: scripts, flows, models, and plain decision tables without groups, reasons or formulas.
- **Nothing it is compared by changed**: look at the case itself, and at systems outside XRules.

Know this when you read it:

- The first cause appears after the case has passed once with this version of XRules. Until then nothing is said.
- After an update of XRules the cause is a likely one, until the case has passed once more.
- A line without a person means that nobody changed it (a line with dates or a limit started, or it is decided for another day), that no change was found, or that you may not read the change history of that project. **Not recorded** stands for a change without a name.
- The change shown is the last one that fits. It is not always the edit that made the value wrong.
- "Rule you may not open" stands for something in a project or an area that is closed to you.
- When you add an expected value for a result that somebody's edit changed as well, only the expected value is named.
- For a case of an API operation the rules and flows behind it are not compared. Only the input, the expected values and the version of the program are.
- A case made from a recorded decision shows a cause only to people who may read that decision.

---

## Decide on a change

1. Open the app **Approvals**. **For me** holds what waits for you, the oldest first. **All waiting** and **Decided** hold the rest. If your organization set a time for approvals, the column **Due** says when, and what is overdue.
2. Open a request. **What changes** shows what is live beside what it becomes, line by line.
   - A new release may also show **Changes callers do not get yet**: changes to a product that nobody approved so far. Approving the release does not approve them.
   - **Also taken along** lists shared content, such as a list or a reason, that changed since the last approval and goes with this one.
   - A new version of a model or a scorecard shows its figures or lines beside the live version.
   - **Model change** holds new offers, or new names of the data a model reads. Callers get it when it is approved.
   - A roll back names both releases over the two columns.
3. In the panel **Checks and discussion**, read **Why**, the test cases and any simulation. A request to promote a release or to put a unit live also shows the go-live checks as they stood when it was asked for. A red line **Cannot be approved yet** says what is missing.
4. Decide with the buttons at the top right:
   - **Approve**. The button says when approving does more: **Approve and go live** when callers get the change at once, **Approve and put live** for a release.
   - **Send back**. Write the reason first, in **Reason or comment**.
   - **Sign off**, for the validation team, where a sign-off comes before the approval.
   - **Comment**, under the text box, asks a question without deciding.

What happens next: the next request that waits for you opens. With no release live, callers get an approved rule or product at once. With a release live, they get it when a release that holds it goes live. See [When does a change reach callers?](#when-does-a-change-reach-callers)

The person who asked can take a request back with **Withdraw**. A rule or product is a draft again; for a scorecard or a learning model, make a new version to ask again.

---

## Choose the day a case is decided for

Every case is decided for one day, the decision date. "Today", "days since", "within the last ... days" and the dates of lines and rules are read against it. The first of these that is there counts:

1. The day chosen for a simulation.
2. The decision date in the case itself, in a field named "decisionDate", "decision date" or "_decisionDate". A call to a published API has it in its body or in its address.
3. The data field the product names under **Decision date from**.
4. The fixed date of the product, **Decision date (blank = today)**.
5. The day of the run this one is part of, for a product or a rule that a flow calls.
6. Today, in the time zone of the organization.

To read the day from the request, open the product, then **…**, **Set up**, **Product details**, and choose a data field under **Decision date from**. The field has the type date or text, holds one value and is no total. The choice is approved with the product: until then callers get the old one.

- When the field is blank, the fixed date of the product counts. Without a fixed date the request is refused.
- When the field holds something that is no date, the request is always refused.
- A flow that calls such a product has to send the field too, unless the request names its own decision date: that one is handed on.

A case that names a day nobody can read is decided for today, unless the product reads its day from a field: then the field counts.

**A simulation for another day.** In a new simulation, open **More options** on the step **Data** and fill in **Decision date**. Every row is then decided for that day. Left empty, each row has its own.

**Which day is today?** An administrator sets the **Time zone** under **Admin**, **Organization**, for example Europe/London. Left empty, it is the time zone of the server.

---

## Give a line or a rule its dates

Example: a rate changes on 1 April.

1. Open the decision table. In the menu of the line with the old rate choose **Dates**, set **Valid until** to 31 March and save.
2. Choose **Duplicate line** in the same menu, and change the rate in the copy.
3. Choose **Dates** in the menu of the copy, set **Valid from** to 1 April and empty **Valid until**.
4. Run the test cases, with a case for each period, and [send the product for approval](#change-a-cut-off-and-send-it-for-approval).

Both days are included, and either can be left empty. A line outside its days is as if it were not in the table: it does not match, it is not the line for everything else, and it is no second match where only one line may match. Each period can have its own line for everything else. Line numbers always count the lines as they stand in the table.

- **Checks** compare two lines only where their periods meet. Gaps are not reported for a table with dates.
- **Excel and CSV** get the columns "Valid from" and "Valid until" when a line has dates. Columns with these titles are read as the dates of the line, and a cell in them that is no date stops the import and is named.
- **Versions and approvals** say the period in the sentence of the line.
- **Test coverage** asks for no case for a line that is over. For a line that starts later, give the case a decision date in its period.
- **DMN** has no place for dates. An export of a product with dates is refused and names the rules. Use **Export / Import** in the **Release Center** instead.

**A whole rule.** Open the details of the rule, tab **Settings**, fill in **Valid from** and **Valid until** and press **Save dates**. On other days its product goes on without the rule, and the step says "Starts on ..." or "Ended on ...". A rule or a scorecard that is called by itself, by a caller, a flow or a script, is refused outside its days.

**Before a line starts or ends**, run the test cases with a decision date after that day. Results of the go-live checks are not run again only because a day passed.

**Dates in formulas.** Give a data field the type date to work with it as a day. "paid date - due date" is the number of days between the two, however they are sent: 20250301, 2025-03-01 or 1/3/2025. If either is blank the result is blank. Only ISBLANK, in the same calculation or in the condition of a limit, holds for it: "is empty" in a table or a tree does not, so ask there whether the dates themselves are empty. A result that copies such a field gives the text as it was sent. Do not add a number to a date: the result is no later day, and "1 + IF(late, due date, 0)" in a table joins the two as text. A field of another type keeps its value: 20250301 is a number there. A plain table, one without formulas, reasons and "or" groups, does not look at the type.

---

## Set limits for decisions

A limit says what no decision may do, for one product or for all products of the project. It holds for every way a product is decided, also in older releases and in challengers.

1. Open the app **Decision**, then **More**, **Settings**, and choose the tab **Limits**.
2. Press **Add a limit**, give it a name, and choose the product or **All products**.
3. Under **Broken when**, write the condition as in a calculation, with the names of data fields and results: "approved_line > 500000" or "DSR > 0.6".
4. Under **When it is broken**, choose **Record it** or **Change the decision**. For the second, choose the **Reason** the decision gets. It has to be one that declines or sends the case to a person.
5. Press **Try on live decisions** to see how many decisions of the last 30 days would have broken it. If you may not see the inputs of decisions, only a condition on results can be tried, and a request you send for another one goes without these figures.
6. Save, then choose **Send for approval** in the menu of the row. The limit counts once somebody else has approved it, or from the time under **Starts**.

A limit that changes decisions can only make them stricter. An approval can become a review or a decline, a decline never becomes an approval. The caller gets the decision and its reason; that a limit made it is in the record of the decision only.

To change a limit, edit it and send it again: the approved one goes on until the new one is approved. To stop it, choose **End** in the menu of the row; this is approved too. A limit that is live cannot be given a later start, because nothing would count until then. Add a new one that starts on that day, and end the old one after it has started.

**Live decisions**, in **Monitor**, shows how many decisions broke each limit. To be told at once, add an alert there for **Limits broken (decisions)**. A simulation shows for each version how many decisions broke a limit and how many a limit changed.

Know this before you write one:

- A number that did not come in counts as 0, as in a rule. A result that no step worked out means that the limit is not looked at.
- A limit that changes decisions and cannot be worked out for a case means that the case gets no decision. **Try on live decisions** counts those cases. Compare numbers with numbers, and look at the count before you send it.
- A condition cannot read a product setting, nor a total that is worked out from other data. A text or a date has to be compared with a value.
- A limit for all products also holds for products that are added later.
- An outcome that is not known as an approval, a review or a decline can be changed by a limit, also when it means a decline. The page warns about it when you save.
- A run over many rows, a simulation or an optimiser search keeps the limits it began with. When a new limit has to count at once, cancel the run and start it again.
- What a flow or a rule after the product changes in the answer is not held against the limits again.
- After an approved limit that changes decisions, earlier test results of its products count as old: run the cases once more.

---

## Plan manual reviews

Say which outcomes a person looks at and how many are possible a day. **Monitor** and a simulation then show whether that is enough.

1. Open the app **Monitor**, then **Live decisions**, choose the product, and in the menu **…** choose **Monitoring settings**.
2. Under **Outcomes for manual review**, write the outcomes, with a comma between them. Left empty, Refer, Referred, Review, Manual, Manual review and Pending count.
3. Under **Manual reviews possible a day**, write the number, and save.

**Live decisions** shows the share of decisions for manual review and the busiest day. An alert on **Manual reviews today (% of the daily capacity)** tells you when a day fills up. A simulation shows for each version the share, the cases on a usual day and how many are over the capacity. It takes the number set here and the live decisions a day of the product.

A day here is a day on the clock of the installation. When the time you look at starts or ends within a day, only that part of the day is counted.

---

## Put a release live

1. Open the app **Release Center**, then **Releases**.
2. **Ready to release** lists what is approved and in no release yet. Press **New release**, check the name, and press **Make release**.
3. In the table of stages, find the stage to fill, for example UAT. Press **Promote** in its row (**See move** when somebody else has to promote there).
4. Read what changes there and the **Checks**. A check marked **Blocks** has to be solved first. A link on a check opens the product. **Promotion path** says what each stage checks: **No checks**, **Test cases** or **All checks**.
5. Under **Note**, write what others should know about this move. It is kept with the release and in **Change history**, with the checks that were passed, who asked and who approved.
6. Press **Promote to …**. Where the stage has **Approval** ticked on the promotion path, the button says **Ask to promote to …**: somebody else decides under **Approvals**, and the release goes live there when it is approved.
7. Do the same for the next stage, up to production. Production asks you to confirm.

The state **Up to date** says that a stage has the newest release of the stage before it, **Behind** that a newer one can move there.

To see one product only, open it and choose the tab **Go live**: **What callers get**, **Next**, the release that holds it, and the release in each environment. With a release live it also lists **Approved, not in a release**.

**Going back.** On **Releases**, open the menu **…** in the row of the environment, choose **Roll back to …**, write **Why**, and press **Send for approval**. An approver decides. The older release answers callers after that.

**From another server.** Open **More**, **Export / Import**. Before you import, the page lists what is new, what changes, and under **Stays as it is** what the import leaves alone, such as live settings. Tick **Leave out** on a row you do not want. A red line on a row says why it cannot be imported. Values of products that are not in the file stay. **Export** gives a complete file: when your team cannot view part of the project, it says what is missing, and you export a release or one product instead, or ask an administrator for the right.

---

## Put one part live at a planned time

One product, scorecard, model or shared rule can go live by itself, now or at a time you choose.

1. Open the app **Release Center**, then **More**, **Release units**. Choose **New release** in the menu of the row, if there is no approved one yet.
2. Press **Put live**, choose the environment and write a **Note**.
3. Open **More options** and set **Live from**. Left empty, it goes live as soon as it is approved. A time that has passed is refused.
4. Send it. Somebody else approves it, before the time you chose.

When the time comes, XRules looks again: the release is not revoked, the environment is not frozen that day, the release was not rolled back in the stage before, and every value it needs is there. If one of these fails, or if the time was missed by more than an hour, it does not go live. The project gets a note that says why. Test cases and the go-live checks are not run again at that moment. While the [rules of the project are frozen](#freeze-the-rules-of-a-project) it waits, and goes live after the last day.

To stop a planned go-live, choose **Cancel the go-live of …** in the menu of the row. A roll back, another release or a new plan for the same part takes the place of a plan that waits, and the row says so.

After a go-live the calls are watched for 30 minutes. **Roll back by itself on an alert in the first 30 minutes** puts the earlier release back; the project gets a note about that too. Notes about a part are shown only to people who may view it, or who may release.

---

## Freeze the rules of a project

While a project moves from another system, its answers are compared with the old ones. That says something only as long as the rules stay the same. A freeze keeps them as they are for some days. Only administrators of the project set, change and end it.

1. Open the app **Decision**, then **More**, **Project settings**. In the menu **…** choose **Freeze rules**.
2. Fill in **First day**, **Last day** and **Reason**. Both days count, on the clock of the installation. A freeze lasts at most 366 days, and a project has one at a time.
3. Under **Who may change rules all the same**, press **Add person** for everybody who has to go on, and write **Why**. They need the role of an editor in the project. At most 20 people can be named.
4. Press **Freeze**.

**Products** and **Project settings** then say from when to when the rules are frozen, why, who set it and who may change them. To change it, choose **Change the freeze** in the same menu. **End freeze** ends it at once, without asking again; before the first day the button reads **Cancel freeze**. **Change history** keeps every change of it.

**What waits:**

- Changes of rules, decision flows, products, shared rules, scorecards, reasons, lists, data fields that are there, settings, limits and models. Drafts wait too, because they are compared as well. This also holds for an import, for git and for the assistant.
- Another data field for data that already has one. A list of data fields waits as a whole when it holds a name that is taken, or data that has a field already.
- The plain values of an environment. References to secrets can still be changed.
- Approvals that would put a change live. You can still ask, comment, sign off, send back and take a request back.
- Putting a new release live, in every environment. You can make one, and plan its go-live for a day after the freeze.
- A roll back of the whole project to a release that is newer than the one that runs and never ran there.
- A go-live that was planned before. It waits, and **Release units** says until when.
- A partial rollout. It keeps its share of the calls until the freeze is over.
- A change of a live setting that was approved before. When somebody named in the freeze put a newer value there meanwhile, the newer one stays.
- New versions of a shared rule of another project. The steps here keep the version they have.

**What goes on:**

- Decisions on calls, monitoring, alerts, test cases, data sets, segments, simulations and [running beside the old system](#run-beside-the-old-system).
- Rolling back one part or the whole project, the automatic roll back, stopping a challenger, and putting a model version live again that was live before.
- New data fields, one at a time or as a list, also those that a sheet of test cases brings along. Tags, notes and folders, and the flows that bring data in, send it out or answer an address. An import with nothing but such flows, APIs and test cases goes through.

**Who may change rules all the same.** The people you named, and what they ask for can be approved. A person with a fix session, for the time of the session.

**After the last day** the go-lives and the live settings that waited are made by themselves, within a few minutes. Look at **Release units** and **Live settings** before, and cancel a go-live you no longer want. A step takes the new version of a shared rule at the next approval of that rule, or when you set the step to the latest version again.

Know this:

- A rule, a line or a limit with dates of its own still starts and ends on its days.
- An adaptive model goes on learning. A new snapshot of it does not go live.
- When a rule already reads data that has no data field yet, the type you give the new field can change how drafts are worked out.
- The **Freeze dates** of a stage, in the **Promotion path**, are something else. They hold back go-lives to that stage only, and a planned go-live that falls on one does not wait: it does not happen.

---

## Find why a decision was made

For a call that was answered:

1. Open the app **Audit**, then **Decision traces**.
2. Choose the time range. Type an ID, a rule, a reason or an outcome in the search box and press Enter. **Add filter** narrows the list.
3. Choose the decision. The panel **Trace** shows the outcome, the reasons, the rule and line that decided, and the data that came in.
4. **Open the full trace** shows every step.

To repeat a decision with the same data:

1. Open the app **Decision**, then **More**, **Why this result**.
2. Choose the product. Use **Find a case** for a saved case, or **Paste application data** for data you have.
3. **What came in** shows which values were used, **What happened** each step that did something. The names are links to the rule and the line.

This runs the rules as they are in the Studio now. For what a caller really got on that day, use **Decision traces**.

To see who changed a rule and who approved it, open **Audit**, **Change history**. The filter **Who** keeps the changes of one person. Open a change and press **All changes of this item** to see the history of one rule or product; **Show every item**, in the menu, goes back.

The full trace names the **Program**, the version of XRules that made the decision, and the record says when a limit was broken or changed the decision. For an auditor, **Evidence pack** gathers a period in one file: choose the dates, press **Show period**, then **Export PDF** or **Export XLSX**.

---

## Work with recorded decisions

Decisions that were made can be kept as a data set, for a simulation, or as test cases that expect what was answered.

1. Open the app **Audit**, then **Decision traces**, in a project.
2. Choose the time, and filter by outcome or reason.
3. In the menu **…** choose one of these. They are there when the list holds answered calls of a product, and you may edit data or the product.
   - **Save as data set** takes the decisions of one product in the time, with the outcomes and reasons of the filter. Other filters and the search are not used. Choose **Most rows** (5,000 unless you change it, 20,000 at most) and **Latest** or **Random**. When the project has [segments](#work-with-segments), **Segment** takes only the decisions of one.
   - **Save as test cases** lists the decisions of the page. Tick up to 200. Each becomes a case that passes as long as the product answers the same.

The time may be up to 366 days, and the newest 100,000 decisions of it are looked at. The same random pick is taken again for the same time.

Only calls of the product itself can be saved, not those through a flow or a published API. A decision that the challenger of an experiment answered cannot be a test case; a data set can hold such decisions, and the row does not say so. What is left out is named, with the reason. Saving a decision again updates its case, also when the case was renamed. If decisions are deleted while you save them, the page says so: save them again.

**Personal data** is hidden in the copy, unless a rule reads it.

**Who may read the copies.** To save and to read them, a person needs the right View on the product and the right to see the data of its decisions. Others see that a case is there, whether it passes and which value differs, but no value of it. They can still rename the case. Such a data set is not listed for them. After a run of many cases a copied case shows which value differs, not what came out: run that case by itself to see it. Where the effect of a change is shown, they see only whether the answer of such a case changes; the figures leave it out and say how many were left out.

**What leaves the installation.** Test cases made from decisions are not part of an exported file, a release or a copy of a product, so such a file can hold fewer cases than the product has.

**How long they stay.** The copies go when the decisions go: see [Choose how long decisions are kept](#choose-how-long-decisions-are-kept).

A case you change and save as a new one is no longer a copy. It is not hidden, it can be exported, and it stays when the decision is deleted. Do not put real personal data into it.

---

## Work with segments

A segment is a name for the requests that meet a few conditions, such as "New customers" or "Large loans". Give it once, and use it in simulations, in data sets and in the live decisions.

1. Open the app **Decision**, then **Data**, and choose the tab **Segments**.
2. Press **Add segment** and give it a **Name**.
3. Choose a **Field** and a **Condition**, and write the **Value**. **Add condition** adds another one. All of them have to hold.
4. Press **Save**.

A project has up to 20 segments, each with up to 20 conditions. Whoever may change the data of the project may change them. Everybody who may view its data, models or products reads their names, conditions and values, so do not write the name of a person into one.

How a condition is read:

- Numbers are compared as numbers. A day is written as 2026-02-01. Capitals make no difference.
- "from … up to" holds from the first value on. The last one is not in it.
- A request without the field is in the segment only for "is not", "is none of" and "is blank".
- A field is something that comes in with the request, not a result of the product. A name that is typed wrong is not refused: no request has that field.

**In a simulation.** On the step **Measures**, open **More options** and choose the segments under **Break down by**: up to 4, and 8 together with the fields. The results have a table **Segments** with the rows, the approval rate and the average limit of each version, in the segment and not in it. A run keeps the conditions it was started with. A scheduled simulation takes the conditions of the day it runs, and leaves out segments that were deleted.

**In a data set.** **Save as data set**, in [Work with recorded decisions](#work-with-recorded-decisions), has a **Segment** too. To take rows from a data set that is there, open it and choose **Take a sample** in the menu **…**. For a file, press **Take a sample** below it in a new simulation. Choose the segment or all rows, **Most rows** (5,000 unless you change it, 20,000 at most), and **Random** or **First**. The first 1,000,000 rows of the source are looked at, and the same random pick is taken again.

**In the live decisions.** The tab **Compared** of **Live decisions** has a table **Segments** with the share, the approval rate and the average limit of each, now and before. A segment counts from the moment it was added or its conditions were changed:

- **Not counted yet**: no decision came in since then.
- **Since ...**: the figures start at that hour, not at the start of the period.

Older decisions are not counted again when a segment is added or changed. The last 30 days are counted anew, with the segments of now, when you change the score, the limit, the approved outcomes or the watched fields in the **Monitoring settings**, or when **Take from latest backtest** there gives new bands. Beside **Expected (test cases or backtest)** the columns of the time before stay empty.

**Too few to show** stands where a segment reads personal data, fewer than 20 requests are in it or outside it, and you may not see the inputs of decisions. A sample is refused for the same reason. In the live decisions personal data is known by the name of the field only.

Segments stay in their project. They are not part of an exported file.

---

## Bring in rules from Excel

For a workbook in which each table is a block of rows with column names above it.

1. Open **Projects**, then **Import rules**, and drop the workbook. It is read at once and nothing is made yet.
2. Under **Tables**, look at the ones marked **Conditions and results are guessed**. Set each column to **Condition**, **Result**, **Note** or **Left out**. The mark goes away once every guessed column is set, also where the guess was right. To avoid the guess, write IF and THEN above the columns in the workbook.
3. Read the **Mapping report**. **Unmapped** names each cell that could not be read, such as "> 30 days", and why. Correct it in the workbook and drop the file again.
4. Press **Create project**. Every table becomes a step of one product, in the order in which they use each other's results.

A sheet of test cases is run at once when its expected answers stand under names that start with "Expected", such as "Expected limit". The result shows every answer that differs. The product is a draft: [send it for approval](#change-a-cut-off-and-send-it-for-approval) as any change.

What a condition cell may say:

- A range: "18-65", "18 to 65", "[18..65)", ">= 600 and < 700"
- One of several values: "A, B"
- Anything but a value: "not A", "<> A"
- Any value: blank, "-" or "Any"
- The line that answers when no other does: "Else" or "Otherwise" in the first condition
- A percentage: "<= 40%" is at most 0.4

---

## Pair the names of a strategy file and sign off an import

A strategy file in XML uses the names of the system it comes from. When you add it to a project that has data fields, pair the names on the page.

1. Open **Projects**, then **Import rules**, choose the project and drop the file.
2. The table **Fields** shows each **Word** of the project and the **Legacy name** beside it. Names written alike are filled in and marked **Suggested**. Two names that are equally near get no suggestion.
3. Look at every pair. Under **Used as**, choose **Input** for what is sent and **Answer** for what comes back. Every suggestion starts as **Input**.
4. Press **Use these pairs**. The file is read again with them, and the report shows what changed.

Once inputs are paired, only those are read. Pair every input the strategy needs, or none; an input you leave out is blank. The same goes for answers. To translate values, such as "existing" to "E", drop a field map as a JSON file as well.

After the import, drop the old test cases on the page to compare the answers. Then:

- **Download report** gives a workbook: the parts of the file and what became of them, the results by field, rule and reason, the differences, and every sign-off.
- **Sign off** is for somebody who may approve products and did not import the file. Choose **Accepted**, or **Returned** and write what has to change.

A sign-off stands for the comparison it was given for. After another comparison the page says **The results changed since the sign-off**. A change of the rules alone does not say so: compare again after you change them.

---

## Run beside the old system

Before a product takes over from another system, let both decide the same requests. The old system goes on deciding; what XRules answers is only compared, sends nothing and is not counted as a live decision.

1. Have the product approved. Open it, then **…**, **Beside the old system**, and press **Start**. If the old system uses other names or codes, fill them in: "RESULT_CD" is "decision", "A = Approve, D = Decline".
2. Get the requests in. Either the old system sends each decision to the address on the page, or you press **Upload old decisions** and drop an Excel or CSV file. Give the time of each decision in a column named Decided. Each request is answered with the rule lines valid on that day; without a time it counts as decided when you upload it.
3. **What differs** groups the differences. Open a request to see its data and both answers.
4. Say who is right, for one request or for all with the same difference: **XRules is right**, **The old system is right** (it stays under **To fix**) or **Accept the difference**, with the reason.
5. For what has to be fixed, choose **Add to test cases**, change the rule and have it approved. Then press **Run differences again**. A test case made from a request stays when the request is removed, and everybody who can open the project sees it. Personal data that no rule reads is hidden in it, and the page names what stays.

**Where the differences are.** **By result** shows how often each result is the same, **By rule** how often the rule that gave it agrees, the most differences first. Press a result to see its requests. In an open request, **Show steps** runs it once more and shows every step. Nothing of that run is kept, and the page says when XRules gives another answer now than the one that was compared.

**While you compare**, an administrator can [freeze the rules](#freeze-the-rules-of-a-project), so that the answers stay comparable.

**After an approval** the go-live check counts only answers of what is approved now, and the two tables still show the answers that were compared before. Choose **Run every request again** in the menu to bring both up to date. The same brings in requests that were compared before this version of XRules.

**When the old system changes its answer.** Choose **Set baseline** in the menu to keep what it has answered by now. If it later sends another answer for the same request, the request stands under **Old answer changed**, with both values. This needs a number for each request; one that came without a number is never listed there.

**Before you go live**, **Ready to go live?** has the check **Match with the old system**: at least 100 requests, and at least 95% of them the same or accepted by a person. The team that owns the check can change both numbers and decide whether it blocks; at first it does not. It measures what is live now, not a release that still waits, and it cannot see changes in services and databases outside XRules.

**Download differences** gives the list as a workbook, without the data of the requests. After **Set baseline** it has a second sheet with the answers that changed. Requests are kept for 90 days after they came in, unless you choose another number under **Names and words**. Their baseline goes with them.

---

## Replace an API key

Give a caller a new key while the old one still works.

1. Open the app **Integration**, then **API keys**.
2. In the menu of the key choose **Replace**.
3. **Days the old key still works** is 7 unless you change it, from 0 to 30. **New key ends after (days)** says how long the new one lasts.
4. Copy the new key: it is shown once. Give it to the caller before the old one ends.

The new key may do the same as the old one, and reads back the decisions the old one made. An old key that ends sooner by itself keeps its own end. Left empty, **New key ends after (days)** makes a key that does not end, which is refused where the organization has a limit. A key can be replaced once, and again when its new key was deleted. With 0 days the old key can still be taken for a few seconds.

An administrator can set how long a new key may last, under **Admin**, **Safety**, **API keys**. Keys that are there already keep their end. Creating, changing and replacing a key are in **Change history**.

---

## See what a webhook sent

1. Open the app **Integration**, then **Webhooks**. **Last sent** shows how the last message went.
2. Choose **Deliveries** in the menu of the webhook to see what was sent, how it went and when the next try is.
3. **Send a test** sends one message that says it is a test. **Send again** repeats one that was not received, while the webhook is on. For a test, send a new one.

A message that was not received is tried 8 times over about 21 hours. When the other system answers that the message itself is wrong, it is not tried again. Received messages stay in the list for 7 days, others for 30. When a system is away for so long that 10,000 messages wait for it, more of them are sent only once, and those that do not arrive are not in the list.

---

## Choose how long decisions are kept

Every decision is kept with the data that came in, its answer and its steps. Unless you set a number of days, they are kept for good.

1. Open the app **Admin**, then **Safety**. Only owners and administrators can change this.
2. Under **Keeping decisions**, type the number of days, from 30 to 3650, and press **Save**.
3. Read how many decisions are older, type CHANGE and press **Change**.

Nothing is deleted in the first 24 hours after you turn this on or make the period shorter. To undo it in that time, empty the box and press **Save**. Do the same later to stop the deletion, for example when records have to be held for a court case: what is left stays.

After that, older decisions are deleted once a day. **Change history** says **Removed old decisions**, with how many and from before which day.

What you give up for deleted decisions:

- They cannot be opened any more, in the Studio or by the system that asked for them.
- An outcome that comes in later is not stored. If you learn after 18 months whether a loan was repaid, keep decisions for longer than that.
- Replays, simulations on live traffic and validation reports see only the decisions that are left. Export the reports you have to keep first.
- Dashboards over a longer period count only the decisions that are left.
- The comparison of a flow with its challenger covers only the runs that are left.

What stays: the counts per hour in **Monitor**, outcomes that came in before, the results of an experiment on a product, the change history, approvals and every version of rules and flows.

A simulation on live traffic that is running or paused holds the decisions of the time it reads, in every project, until it ends or is cancelled. Older and newer ones are deleted as usual. **Safety** names the simulation, so you can cancel one that was forgotten. One that was cancelled or failed cannot be resumed after decisions it reads were deleted: start a new one.

Test cases and data sets made from decisions, in [Work with recorded decisions](#work-with-recorded-decisions), are deleted with them, counted from the day of the decision and not of the copy. A sample of such a data set is deleted in the same way. A data set that was prepared or made up from decisions, or a sample of one, goes as a whole when its oldest decision is due. One that a run still reads waits until the run has ended. When an administrator deletes single decisions, their copies go at once.

These copies are not deleted with the decision:

- The rows of bulk runs and simulations, and what a model learned from a data set.
- Test cases that somebody changed and saved as new ones, or typed.
- Uploaded files, and the requests of [Run beside the old system](#run-beside-the-old-system).
- The outcome, line, score and reasons in the results of backtests and go-live checks.
- A webhook message that was not received yet. It can still be sent for about 21 hours and is kept for up to 30 days.

Deleting a rule, a flow, an operation or an API deletes its decisions at once, whatever the number of days. Restoring it does not bring them back. The results of an experiment on a product stay, without the customer key. **Change history** says how many went.
