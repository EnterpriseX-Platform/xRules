# User guide

For the people who write, approve, release and explain decisions. One page for each task. Names in **bold** are the words on the screen. What you see depends on your rights: a button you may not use is not shown.

- [Change a cut-off and send it for approval](#change-a-cut-off-and-send-it-for-approval) (author)
- [Decide on a change](#decide-on-a-change) (approver)
- [Put a release live](#put-a-release-live) (release manager)
- [Find why a decision was made](#find-why-a-decision-was-made) (reader)

The number beside **Approvals** in the side menu and the number on the bell are the same: the changes that wait for you.

---

## Change a cut-off and send it for approval

Example: the lowest income for a product goes from 15,000 to 18,000.

1. Open the app **Decision**, then **Products**, and choose the product.
2. On the tab **Rules**, open the rule that holds the cut-off.
3. On the tab **Edit** of the rule, change the value. It is saved as a draft: callers still get the live version.
4. Go back to the product and open the tab **Test**. Press **Run all**. Switch on **Failing only** to see what is left.
   - Choose a case to see the value it expected, the value it got, and the step that set it.
   - Grey text on a case is a note, for example that no value came in for a word. It is not a failure.
   - **Try your own input** runs the product on data you type.
5. Open the tab **Approval**. **What you send** lists every changed line, the old one beside the new one.
6. In the panel **Before you submit**, write the reason under **Why**.
7. Press **Submit for approval**. If something is missing, the line **Cannot be submitted yet** says what.

What happens next: the product waits for an approver. You cannot approve your own change. If it is sent back, the reason is on the request and you change the draft and submit it again.

**The cut-off is not in a rule.** It may be a value per product, on **More**, **Settings**, or a live setting, in the app **Release Center** under **Live settings**. A live setting has its own approval.

**Changes not approved yet.** Reasons, lists, words and settings are shared. When you change one of them, a live product keeps the content that was approved. The head of the product then says **Changes not approved yet** and what changed. Press it to open the tab **Approval** and send the product.

**It cannot be deleted.** A rule that a live product or a live release uses cannot be deleted. The page names the product or the release: take the rule out of it, have that approved, then delete the rule.

---

## Decide on a change

1. Open the app **Approvals**. **For me** holds what waits for you, the oldest first. **All waiting** and **Decided** hold the rest.
2. Open a request. **What changes** shows what is live beside what it becomes, line by line.
   - A new release may also show **Changes callers do not get yet**: changes to a product that nobody approved so far. Approving the release does not approve them.
   - A roll back names both releases over the two columns.
3. In the panel **Checks and discussion**, read **Why**, the test cases and any simulation. A red line **Cannot be approved yet** says what is missing.
4. Decide with the buttons at the top right:
   - **Approve**. The button says when approving does more, for example **Approve and put live**.
   - **Send back**. Write the reason first, in **Reason or comment**.
   - **Sign off**, for the validation team, where a sign-off comes before the approval.
   - **Comment**, under the text box, asks a question without deciding.

What happens next: the next request that waits for you opens. An approved rule or product is the approved version from now on. Callers get it when a release that holds it is put live.

The person who asked can take a request back with **Withdraw**.

---

## Put a release live

1. Open the app **Release Center**, then **Releases**.
2. **Ready to release** lists what is approved and in no release yet. Press **Create release from … approved changes**, check the name, and press **Make release**.
3. In the table of stages, find the stage to fill, for example UAT. Press **See move** in its row.
4. Read what changes there and the **Checks**. A check marked **Blocks** has to be solved first. A link on a check opens the product.
5. Press **Promote to …**.
6. Do the same for the next stage, up to production. Production asks you to confirm.

The state **Up to date** says that a stage has the newest release of the stage before it, **Behind** that a newer one can move there.

To see one product only, open it and choose the tab **Go live**: **Approved, not in a release**, **Release that holds it**, **Next**, and the release in each environment.

**Going back.** On **Releases**, open the menu **…** in the row of the environment, choose **Roll back to …**, write **Why**, and press **Submit for approval**. An approver decides. The older release answers callers after that.

**From another server.** Open **More**, **Export / Import**. Before you import, the page lists what is new, what changes, and under **Stays as it is** what the import leaves alone, such as live settings.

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
