# User guide

For the people who write, approve, release and explain decisions. One page for each task. Names in **bold** are the words on the screen. What you see depends on your rights: a button you may not use is not shown, and a rule, flow, product, data set or connection your team has no right to view is left out of lists. If a page says **Your team cannot view this product**, ask an administrator for the right View under **Admin**, **Teams**.

- [Change a cut-off and send it for approval](#change-a-cut-off-and-send-it-for-approval) (author)
- [Decide on a change](#decide-on-a-change) (approver)
- [When does a change reach callers?](#when-does-a-change-reach-callers) (everybody)
- [Put a release live](#put-a-release-live) (release manager)
- [Find why a decision was made](#find-why-a-decision-was-made) (reader)
- [Bring in rules from Excel](#bring-in-rules-from-excel) (author)
- [Run beside the old system](#run-beside-the-old-system) (author)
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
   - Choose a case to see the value it expected, the value it got, and the step that set it.
   - Grey text on a case is a note, for example that no value came in for a data field. It is not a failure.
   - **Try your own input** runs the product on data you type.
5. Open the tab **Approval**. **What you send** lists every changed line, the old one beside the new one.
6. In the panel **Before you submit**, write the reason under **Why**.
7. Press **Send for approval**. If something is missing, the line **Cannot be sent yet** says what.

What happens next: the product waits for an approver. You cannot approve your own change. If it is sent back, the reason is on the request and you change the draft and submit it again.

**The cut-off is not in a rule.** It may be a value per product, on **More**, **Settings**, or a live setting, in the app **Release Center** under **Live settings**. A live setting has its own approval.

**Changes not approved yet.** Reasons, lists, data and settings are shared. When you change one of them, a live product keeps the content that was approved. The head of the product then says **Changes not approved yet** and what changed. Press it to open the tab **Approval** and send the product.

**It cannot be deleted.** A rule that a live product or a live release uses cannot be deleted. The page names the product or the release: take the rule out of it, have that approved, then delete the rule.

---

## Decide on a change

1. Open the app **Approvals**. **For me** holds what waits for you, the oldest first. **All waiting** and **Decided** hold the rest. If your organization set a time for approvals, the column **Due** says when, and what is overdue.
2. Open a request. **What changes** shows what is live beside what it becomes, line by line.
   - A new release may also show **Changes callers do not get yet**: changes to a product that nobody approved so far. Approving the release does not approve them.
   - **Also taken along** lists shared content, such as a list or a reason, that changed since the last approval and goes with this one.
   - A new version of a model or a scorecard shows its figures or lines beside the live version.
   - **Model change** holds new offers, or new names of the data a model reads. Callers get it when it is approved.
   - A roll back names both releases over the two columns.
3. In the panel **Checks and discussion**, read **Why**, the test cases and any simulation. A red line **Cannot be approved yet** says what is missing.
4. Decide with the buttons at the top right:
   - **Approve**. The button says when approving does more: **Approve and go live** when callers get the change at once, **Approve and put live** for a release.
   - **Send back**. Write the reason first, in **Reason or comment**.
   - **Sign off**, for the validation team, where a sign-off comes before the approval.
   - **Comment**, under the text box, asks a question without deciding.

What happens next: the next request that waits for you opens. With no release live, callers get an approved rule or product at once. With a release live, they get it when a release that holds it goes live. See [When does a change reach callers?](#when-does-a-change-reach-callers)

The person who asked can take a request back with **Withdraw**. A rule or product is a draft again; for a scorecard or a learning model, make a new version to ask again.

---

## Put a release live

1. Open the app **Release Center**, then **Releases**.
2. **Ready to release** lists what is approved and in no release yet. Press **New release**, check the name, and press **Make release**.
3. In the table of stages, find the stage to fill, for example UAT. Press **Promote** in its row (**See move** when somebody else has to promote there).
4. Read what changes there and the **Checks**. A check marked **Blocks** has to be solved first. A link on a check opens the product. **Promotion path** says what each stage checks: **No checks**, **Test cases** or **All checks**.
5. Press **Promote to …**. Where the stage has **Approval** ticked on the promotion path, the button says **Ask to promote to …**: somebody else decides under **Approvals**, and the release goes live there when it is approved.
6. Do the same for the next stage, up to production. Production asks you to confirm.

The state **Up to date** says that a stage has the newest release of the stage before it, **Behind** that a newer one can move there.

To see one product only, open it and choose the tab **Go live**: **What callers get**, **Next**, the release that holds it, and the release in each environment. With a release live it also lists **Approved, not in a release**.

**Going back.** On **Releases**, open the menu **…** in the row of the environment, choose **Roll back to …**, write **Why**, and press **Send for approval**. An approver decides. The older release answers callers after that.

**From another server.** Open **More**, **Export / Import**. Before you import, the page lists what is new, what changes, and under **Stays as it is** what the import leaves alone, such as live settings. Tick **Leave out** on a row you do not want. A red line on a row says why it cannot be imported. Values of products that are not in the file stay. **Export** gives a complete file: when your team cannot view part of the project, it says what is missing, and you export a release or one product instead, or ask an administrator for the right.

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

To see who changed a rule and who approved it, open **Audit**, **Change history**. For an auditor, **Evidence pack** gathers a period in one file: choose the dates, press **Show period**, then **Export PDF** or **Export XLSX**.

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

## Run beside the old system

Before a product takes over from another system, let both decide the same requests. The old system goes on deciding; what XRules answers is only compared, sends nothing and is not counted as a live decision.

1. Have the product approved. Open it, then **…**, **Beside the old system**, and press **Start**. If the old system uses other names or codes, fill them in: "RESULT_CD" is "decision", "A = Approve, D = Decline".
2. Get the requests in. Either the old system sends each decision to the address on the page, or you press **Upload old decisions** and drop an Excel or CSV file. Give the time of each decision in a column named Decided. Each request is answered with the rule lines valid on that day; without a time it counts as decided when you upload it.
3. **What differs** groups the differences. Open a request to see its data and both answers.
4. Say who is right, for one request or for all with the same difference: **XRules is right**, **The old system is right** (it stays under **To fix**) or **Accept the difference**, with the reason.
5. For what has to be fixed, choose **Add to test cases**, change the rule and have it approved. Then press **Run differences again**. A test case made from a request stays when the request is removed, and everybody who can open the project sees it. Personal data that no rule reads is hidden in it, and the page names what stays.

**Download differences** gives the list as a workbook, without the data of the requests. Requests are kept for 90 days after they came in, unless you choose another number under **Names and words**.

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

Copies are not deleted with the decision: the rows of bulk runs and simulations, saved test cases, uploaded files and the requests of [Run beside the old system](#run-beside-the-old-system).

Deleting a rule, a flow, an operation or an API deletes its decisions at once, whatever the number of days. Restoring it does not bring them back. The results of an experiment on a product stay, without the customer key. **Change history** says how many went.
