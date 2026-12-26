# Supervisor Dashboard Changes — Spec v1

Status: DRAFT for owner review (24 Dec 2026). The features are not built. Faults found while
writing it are fixed in code and marked **Fixed** below.
Surface: `apps/ops-console` (the supervisor app), with matching changes in the finance,
analytics, manager, HR admin and ops-admin consoles.
Related: `Supervisor-App-Spec-v0.2.md`, `Operator-Earnings-Wallet-Spec.md`,
`Accident-Tracking-Spec.md`.
Not covered: the Maintenance supervisor dashboard and the HR funnel. Each gets its own spec.

## 1. What changes

| # | Area | Change |
| --- | --- | --- |
| A | Closeout | If the last working day was not closed out, the supervisor must close it before using the app. The manager is alerted |
| B | Cockpit | "Closeout ready 6/9" becomes "3 things left before closeout", with the details listed |
| C | Performance | New tab: each rider's earnings and the amoeba's revenue against target |
| D | Pay queries | The supervisor can question a rider's pay figures; HR answers |
| E | Fuel | Supervisor requests, finance approves, the cost is charged to the amoeba |
| F | Accidents | "Accident / crash" becomes the first choice in "Log an incident" |
| G | Profit and loss | Counts every real cost, including rider pay, and flags figures nobody has entered |

## 2. Decisions

Settled by the owner on 24 to 26 Dec 2026:

- **Closeout:** a morning catch-up for closing the last working day. The evening window stays.
- **Which days:** every day except Sundays and public holidays, even if nobody showed up.
- **Cockpit:** the "things left" wording, plus details.
- **Learning riders:** pay uses the reduced target (§5.4).
- **Fuel:** charged to the amoeba when finance approves.
- **Fuel, accidents:** agreed in general. The details below are proposals.
- **Cash bonus (riders):** starts at ₦32,000, or ₦35,000 if accommodated. Nothing else changes it: not
  learning, a personal target or the vehicle.
- **Manager alert time:** configurable. 10:00 is only the starting value.
- **P&L:** must count the costs it leaves out today (§9).
- **Overheads:** users enter them. The system must flag any that are missing.
- **Drivers:** not on the riders' pay plan, and no cash bonus of any kind. They are paid every two weeks:
  ₦35,000 for attendance (₦2,917 a day over 12 working days) plus 21% of the delivery revenue assigned
  to them, at the package rates in the ops panel (§9.2).
- **Rider pay is monthly:** the P&L charges it by month, not spread over days (§9.2).
- **Finance can enter cost data** in the finance console.
- **P&L costs:** rider pay, driver pay and daily overhead are all charged. Finance sees a banner until
  the missing figures are entered, and past profit then recalculates by itself (§9).
- **Top-performer bonuses given to drivers:** cancelled in production on 26 Dec (12 bonuses, ₦24,000,
  none marked paid). Production can create new ones until this release goes live there.

- **Package rates:** ₦1,200 for a Speedaf package given to a driver, ₦1,000 for Jumia, ₦700 for riders.
  There is no split by size: Speedaf does not send one, riders carry only small packages, and drivers
  carry mostly medium and large. The Speedaf rate is "for now". Rates are set in the ops panel by customer and class.
- **Drivers no longer do ride-hailing.** Their revenue is deliveries.

## 3. A — Closing out the last working day

### 3.1 Today

- A supervisor can submit a closeout only between 18:00 and 04:00. The hours are stored in
  `ops_fleet_policy`, but no screen edits them.
- Once the window shuts, a missed day can only be closed by an owner or admin.
- The checklist describes the current state, not a past day.
- Production has no closeouts at all, so every supervisor will meet this page on the first morning.

### 3.2 Behaviour

1. From **07:00 Lagos** (configurable), the app checks whether the last working day is still
   open for any amoeba this person supervises. It checks when the app opens and on its regular refresh,
   because phones stay logged in overnight. It never interrupts an open dialog or half-typed text.
2. If a closeout is missing, a full-screen **"Close out Wednesday 23 December"** page replaces the
   tabs. It has one card per open amoeba showing that day's checklist, the cash position, a note box and the
   submit button.
3. When the last card is submitted, the app opens normally.
4. Submitting is always possible. Critical items require a note, as they do now, so nobody can be
   permanently stuck.
5. **Safety exception:** SOS alerts and the red accident button stay available on this page.
6. If the check itself fails (network or server), the app opens normally.

### 3.3 Rules

- **Who:** the person recorded as supervisor of active operators in the amoeba. Managers, admins
  and owners who open the console are never stopped.
- **Which day:** the last working day before today. On a Monday that is Saturday, unless Saturday
  was a public holiday. Older missed days stay visible to the manager as missed.
- **Working days:** Monday to Saturday, except public holidays. Attendance does not matter: a day
  when nobody showed up must still be closed, and its card says "Nobody checked in" and requires a
  note. A supervisor may close a Sunday or holiday but is never forced to.
- **Public holidays:** the system has no holiday list today. Ops-admin gains one. Adding a date late
  is fine: it immediately stops asking for that day.
- **When the server accepts it:** a supervisor may submit the *last working day* at any time after
  its evening window shuts. *Today* still requires the evening window.
- A catch-up is stored as such (`is_catch_up`), and the manager sees "closed late".
- The manager sees missed days too (§3.7).

### 3.4 Settings

Ops-admin → Fleet policy gains these settings, all editable: closeout opens (18:00), closeout shuts
(04:00), force catch-up from (07:00), alert the manager at (10:00) and the public holiday list.
The existing `POST /ops/v1/fleet-policy` is extended to save them. Ops-console already reads the
opening hours from the server.

### 3.5 Two faults behind this — Fixed

- **A closeout could be saved against the wrong day.** After midnight the app could submit the new,
  unfinished day. The server now refuses a day that has not ended, and the app offers a button to
  the right one.
- **The server did not check that the amoeba belonged to the supervisor.** It now refuses.

### 3.6 One checklist, calculated on the server

New `GET /ops/v1/closeouts/checklist?record_date=&amoeba_id=` returns the checklist for one amoeba
and one day. The cockpit, the Closeout tab and the catch-up page all use it. This also fixes
today's behaviour where most lines count every amoeba together, even on a single amoeba's card.

For a past day, it counts items dated that day (fuel, delivery batches) and items raised on or
before that day that are still open (alerts, incidents, accidents, maintenance).

New `GET /ops/v1/closeouts/pending` returns what the catch-up page needs.

### 3.7 What the manager sees when a supervisor lags

**Today, very little.** The manager console shows a "Missing closeouts" count and one line per
amoeba ("Island closeout missing"). It names the amoeba but not the supervisor, lists it from the
start of the day although it is not yet due, and forgets it at midnight.

**No alert reaches anyone's phone.** The system queues a reminder at 18:30 and escalations at 19:05
and 20:05, but on a channel with nothing connected to it. Production has marked 948 of these notices
"delivered" to 9 people. All of them went only to the server log. The manager console also has no
way to turn on phone alerts.

**Proposed:**

- A **Supervisors** panel in the manager console, one row per supervisor: last working day closed or
  not, days missed and closed late this month, unanswered SOS, alerts not acknowledged, accidents
  waiting for a fault decision, and team revenue against target. Those furthest behind come first.
- A phone alert at the time set in Fleet policy (10:00 to start with) if the last working day is still open: one message per manager naming the
  supervisors, not one per amoeba. This replaces the 19:05 and 20:05 escalations, which fire while
  the supervisor still has until 04:00.
- The supervisor's 18:30 reminder becomes a real phone alert. Neither is sent for Sundays or holidays.
- The manager console gets the same "Turn on alerts" button the supervisor app has.
- A notice that reaches nobody is recorded as not delivered.

## 4. B — "3 things left before closeout"

- The gauge card is replaced by a sentence and a list:

  > **3 things left before closeout**
  > - 2 alerts not resolved — *needs a note* → Review
  > - 1 delivery batch still open → Review
  > - 1 accident waiting for your fault decision → Review

- The number counts lines, not individual items. The list is always visible.
- Each line links to the tab where it is dealt with.
- Nothing left: **"Ready to close out"**, or "Ready — closeout opens at 18:00" before the window.
- Submitted: **"Closed out at 18:42"**.
- With several amoebas, there is one such block per amoeba.
- The current detail list says critical items "block closeout". They do not: the supervisor can
  submit with a note. The wording becomes "needs a note".

## 5. C — Performance tab

### 5.1 Content

Placed directly after Cockpit. The date range does not affect it, so the date bar is hidden here.

**Amoeba summary** (one per amoeba)

| | Revenue | Target to date | Achieved |
| --- | --- | --- | --- |
| This week (from Monday) | ₦ | ₦ | % |
| This month | ₦ | ₦ | % |

**Riders** (one row each, furthest behind target first)

- Name; revenue this week and this month, each against target to date
- Expected pay at month end. **Drivers** show days attended, the 21% share and total
  pay so far, without rider bonuses
- The three ₦20,000 bonuses: secured, still possible, or missed, with the day count
- Cash bonus earned so far (starts at ₦32,000, or ₦35,000 if accommodated)
- **Query this pay** (§6)

Opening a row shows the same breakdown the rider sees in their Wallet. Revenue is net earnings
across rides and deliveries, labelled as such.

### 5.2 Where the numbers come from

- **Revenue and targets:** the existing team-board calculation, run for the week and the month. It
  already combines rides with deliveries and adds up targets day by day.
- **Pay:** the existing Wallet calculation (`EarningsService`). It is reused, not rewritten, so
  supervisor and rider always see the same pay figure.
- New `GET /ops/v1/performance?amoeba_id=` returns both in one response, limited to the
  supervisor's own operators.

### 5.3 Speed

The current amoeba pay endpoint reloads every operator's deliveries for the month once per rider.
The new endpoint loads them once. The stored monthly results table cannot be used as a shortcut:
nothing schedules the job that fills it; only an admin call does.

### 5.4 Revenue targets and pay targets

| | Revenue against target (team board) | Pay (Wallet) |
| --- | --- | --- |
| Learning ramp | Reduced target while learning | The same reduced target — **Fixed** |
| No vehicle registered | Rider/driver default target | The same default — **Fixed** |
| Which ride records count | All | Confirmed records only (`authoritative`) |
| Cash bonus | Not shown | From ₦32,000, or ₦35,000 if accommodated — **Fixed** |
| Drivers | Shown | No pay or bonus figures — **Fixed** |

- A learning day counts towards the ₦20,000 daily-target bonus when it meets *that day's* target.
  Induction day has a target of ₦0 and does not count as a target day.
- The missing-vehicle fault set the pay target to ₦0, so no day could count. In production, 28 of 58
  active riders and drivers have no vehicle registered.
- The cash bonus used to start at "target + ₦7,000", so it moved with personal targets and was ₦67,000
  for car drivers. It now has its own two figures, stored in the earnings settings.
- Drivers used to see the riders' plan in their Wallet (₦80,000 basic and bonuses) and could win the
  ₦2,000 daily top-performer bonus. Both now apply to riders only.
- The remaining difference is labelled on screen as "awaiting confirmed data".

## 6. D — Pay queries

This is **not part of the HR funnel**. The funnel is about recruiting people. A pay query concerns
someone who already works here, so it can be built without waiting for the funnel.

1. The supervisor taps **Query this pay** and chooses what looks wrong: target days, attendance,
   accident bonus, cash bonus, missing revenue, or other. A note is required.
2. The system saves the query with a copy of the figures at that moment.
3. It appears under a new **Pay queries** section in the HR admin console, with a count.
4. HR replies with an outcome, **corrected** or **figures are right**, and an explanation.
5. The supervisor sees the reply on the rider's row.

- A query never changes pay. HR corrects the underlying record using existing tools (absence
  excuse, daily record correction, accident ruling), and the pay figure recalculates.
- One open query per rider, month and topic.
- There is no separate HR role: only owners and admins can open the HR console, so they receive
  these queries. If HR staff need access without full admin rights, that is a separate change.
- Riders do not see queries in v1.
- Storage: `ops_pay_queries`. Endpoints: `GET` and `POST /ops/v1/pay-queries`,
  `POST /ops/v1/pay-queries/:id/resolve` (admin only). All changes are audited.

## 7. E — Fuel requests

### 7.1 Today

- The supervisor "confirms" fuel after the fact. Finance is not involved and sees only fuel and
  mileage exceptions. In practice supervisors and finance settle fuel verbally.
- **Fuel recorded here never reaches the P&L** (§7.6). Production has no fuel records at all.
- The supervisor and manager consoles show a fuel estimate based on mileage. The figure called
  "actual" ignored the amount on the receipt; it now uses it — **Fixed**.

### 7.2 Flow

```
Supervisor requests → Finance approves or declines → Supervisor confirms fuel received + receipt
                             │                                   │
                             └ approved amount charged           └ charge corrected to amount paid
```

**Supervisor (Fuel tab).** A list of riders with vehicles. Tick those who need fuel, then check the
quantity and price, which are pre-filled from the efficiency policy. Send them together. Petrol
(litres) and charging (kWh) both work. Each request shows as waiting, approved, declined with a
reason, or received.

**Finance (new "Fuel requests" section in the finance console).** Waiting requests grouped by
amoeba, with a count. For each: rider, vehicle, quantity, price, total, difference from the policy
price, and what that rider has already had this week. Finance can approve one, approve several,
change the amount, or decline with a reason, and can add a payment reference.

**Supervisor again.** Confirms the fuel was received, enters the amount paid and adds the receipt.

### 7.3 Rules

- Only finance, admin or owner can approve, and nobody can approve their own request.
- A supervisor can cancel a request until it is approved.
- **Already paid:** if fuel was agreed by phone, the supervisor can still log it, marked "already
  paid". Finance confirms it in the same list. This keeps urgent cases moving and shows how often
  the process is bypassed.
- More than one request per rider per day is allowed. Today the database permits only one fuel
  record per rider, vehicle and day, so that limit moves to one record per request, and the mileage
  comparison must add up the day's records.
- The system records approval. It does not send money.
- The closeout line "Fuel not confirmed" currently counts every vehicle without a fuel record. It
  becomes "Approved fuel not confirmed as received".

### 7.4 What the amoeba is charged

- One figure per request: the approved amount, replaced by the amount paid once confirmed.
- Charged to the rider's amoeba **at the time of the request**, on the operating date. A later
  transfer does not move old costs.
- Waiting, declined and cancelled requests cost nothing.
- If the amount paid exceeds the approved amount, finance sees it flagged.

### 7.5 Storage and endpoints

- `ops_fuel_requests`: rider, vehicle, amoeba, date, quantity, unit, price, requested amount,
  approved amount, status, reason, already-paid flag, payment reference, and who did what when.
- `ops_fuel_issues` stays as the record of fuel received and gains a link to its request.
- `GET` and `POST /ops/v1/fuel-requests`, plus `/:id/approve`, `/:id/decline`, `/:id/cancel` and
  `/:id/receive`.
- Notifications: finance on a new request, the supervisor on a decision. The current management
  recipient list leaves finance out, so finance needs its own.

### 7.6 Where the cost then appears

**What the P&L counts today**, per amoeba:

| | Item | Counted when |
| --- | --- | --- |
| + | Net ride earnings | Imported from the platforms |
| + | Delivery revenue, at contract price | Assigned to the amoeba's riders |
| − | Manual expenses: fuel, maintenance, rent, salaries, utilities, overhead, other | Typed in by a manager or finance |
| − | Maintenance | The report is resolved with a cost |
| − | Incidents and accident damage | The case is resolved or closed with a cost |
| − | Share of central costs | Typed in as a central expense, split by active headcount |
| ± | Transfers between amoebas | Recorded |

It leaves out fuel, rider pay and the daily overhead. §9 covers adding them.

**The analytics dashboard will not pick this up by itself.** It does not read the P&L. It works out
contribution in the browser as net earnings less labour and overhead, with no fuel, maintenance or
incident costs. Each console needs its own change:

| Console | Change |
| --- | --- |
| P&L (`GET /ops/v1/pnl`) | New `fuel_costs_ngn` line per amoeba, deducted from gross P&L. This is the single source for the others |
| Analytics | Reads that line, shows fuel, and deducts it from contribution and breakeven |
| Manager | Shows charged fuel as its own P&L line. The mileage estimate stays as a comparison, clearly labelled |
| Finance | Shows charged fuel by amoeba and period |
| Supervisor | Team contribution uses charged fuel instead of the estimate |

**Avoiding double counting**

- From the go-live date, a manual expense in the "fuel" category for a specific amoeba is refused
  with a message pointing to fuel requests. Past entries stay. Central fuel costs are still allowed.
- The mileage estimate is never added to the P&L.
- Daily overhead must not contain fuel. The entry form will say so.

**Expect a visible drop.** Contribution and P&L will fall when fuel is switched on because a real
cost is being counted for the first time. Periods before the go-live date are marked "fuel not
included" so that trends are not misread.

### 7.7 What software cannot fix

Supervisors skip the current flow because a phone call to finance works. This flow will be used
only if finance pays against requests and nothing else. That rule needs to come from management.

## 8. F — Accidents inside "Log an incident"

- "Accident / crash" becomes the first category. Choosing it opens the existing accident form with
  the rider already selected.
- It creates a normal accident record, so the fault decision, manager overrule and accident-free
  bonus work as they do now. There is still only one kind of accident record.
- The red "Report an accident" button stays, for speed in a serious case.
- "Vehicle damage" becomes "Vehicle damage (not from a crash)".
- The server still accepts an *incident* of type `accident`, which would skip the fault decision and
  the bonus. No console sends it today. It will be refused with a pointer to the accident form.
- The rider app does not change.

## 9. G — A P&L that counts every cost

### 9.1 Why costs are missing today

No document or code change gives a reason for leaving them out. What the records show:

- The P&L was built in July 2026 from the Ops spec, which expected people to type costs in each month.
- The rider pay plan came in October and the pay calculation in December. Neither was linked back.
- The daily overhead was added only as an assumption for the analytics breakeven.

The P&L treats a rider's net earnings as company income, so leaving out the rider's pay overstates profit.
For 40 active riders, basic pay alone is ₦3.2 million a month.

### 9.2 What each amoeba is charged

Built, except fuel (§7).

| Cost | Amount | Charged on |
| --- | --- | --- |
| Rider pay | ₦80,000 basic, plus each ₦20,000 bonus not missed | The month, as one amount |
| Driver pay | ₦2,917 attendance, plus 21% of assigned delivery revenue | The day it is earned |
| Rider daily cash bonus | Same rule as the Wallet | The day it is earned |
| Rider daily top-performer bonus | The amount awarded, unless cancelled | The day it is awarded |
| Daily overhead and admin staff cost | The figure in force that day | Every calendar day, split by active headcount |
| Fuel (later step) | Approved amount, then amount paid (§7.4) | The operating date |

- Rider pay comes from the same calculation as the Wallet. The bonuses count as earned until they are
  missed, so a running month shows expected pay.
- **Monthly rider pay appears only when the P&L covers a whole calendar month**, or the current month from
  the 1st to today, where it is the full expected amount. Any other period leaves it out and says so.
- Early in a month, full pay against a few days of income looks like a loss, so the manager console
  says that the month is not finished.
- **Joining and leaving riders** are charged basic pay for the days they were in service. The start
  is the earlier of activation and first recorded work. The Wallet still shows a joiner the full basic,
  so the two differ in that month.
- **Driver attendance** is paid for each day worked, by the same test as riders: at least one delivery or
  trip, or enough hours online. It does not need a check-in. In production only 4 of 300 driver
  working days had one. An excused absence is not paid.
- **No package rate:** a day with deliveries counts as attended even if no rate covers it, but its 21% is
  ₦0 until a rate is set. Finance is told (§9.4). Production has 1,311 Speedaf packages from November
  like this (822 by drivers), because its general rates start on 1 December.
- **Sundays** earn a driver the 21% but no attendance pay, so attendance never passes ₦35,000 in two weeks.
- **The 21%** is on packages delivered, not on packages handed out, and not on ride-hailing income.
- Driver pay is charged by the day, so it needs no payday date and appears in every period, past ones
  included. A back-dated rate change in the ops panel corrects past pay.
- The three driver figures are stored in the earnings settings and have no edit screen yet.
- **How overhead and admin staff cost are shared:** by active headcount, riders and drivers alike. An
  amoeba with 16 of 58 active people carries 16/58. Today's headcount is used for past periods too. People
  with no amoeba carry their share under "Unassigned".
- **Calendar days:** both are charged every day, Sundays and holidays included. The daily figure is a
  normal month's total × 12 ÷ 365.
- Pay follows the amoeba a person is in now, as their revenue does.
- Test operators are excluded.

### 9.3 No cost counted twice

- **Admin staff cost** covers shared office staff. Staff who belong to one amoeba, such as a
  supervisor, are entered as that amoeba's "salaries" expense. Rider and driver pay is never typed in
  as an expense.
- **Daily overhead** covers shared running costs such as rent and utilities. While it is in force, a
  *central* expense for rent, utilities or overhead is refused with a message. The same applies to
  central salaries while an admin staff cost is in force.
- **What the system cannot detect:** admin salaries typed inside the overhead figure, a supervisor's pay
  entered both as admin staff and as an amoeba expense, and a repair entered both on its maintenance
  report and as an expense. The entry forms warn about each.
- Such expenses entered before the daily figure existed stay on record, but the P&L does not charge
  them again on the days the figure covers.
- Analytics takes staff cost, pay and overhead from the P&L. It averages monthly pay over the days
  shown so that breakeven can be judged for a day or a week.

### 9.4 Flagging and entering missing figures

- **Banner:** a red banner stays at the top of the finance console until daily overhead, admin staff
  cost are entered for every day since work began. Both are totals for the whole company for one day. ₦0 counts as not entered.
- **Back-calculation:** the P&L is calculated each time it is opened. The entry form starts on the
  first day with a gap, so saving a figure corrects every past period at once. A figure dated later
  leaves the earlier days flagged.
- **Package rate:** the banner also names days when packages were delivered with no rate in the ops panel.
  Setting a rate dated from the first such day fixes them.
- Figures can be entered one at a time. A blank stays "not entered" and never hides an earlier figure.
- A figure that changes is entered again with the date the new one starts.
- **Fuel, and repairs and other running costs,** are in the same banner for every month with none recorded.
  A repair costed on its maintenance report counts. Each item has a button to the form that clears it.
- The manager P&L and its CSV download name the missing figures. The manager console shows
  "Incomplete" instead of "Profitable". Analytics shows "Breakeven unknown".

**Proposed:** finance can correct or remove an expense. Today a saved expense cannot be changed.

## 10. Build order

Each step goes to QA first, then to production once approved.

1. **Closeout, manager alerts and accidents** (A, B, F).
2. **Performance and pay queries** (C, D).
3. **P&L** (G), with pay, overhead and the consoles that read it. Built, not yet on QA.
4. **Fuel** (E), adding its line to the P&L and every console together so that no two dashboards disagree.

## 11. Acceptance tests

**Closeout**
- Last working day open at 07:00: the catch-up page appears. At 06:59 it does not.
- On Monday it asks for Saturday. A day in the holiday list is never asked for.
- A working day when nobody checked in is still asked for.
- Two open amoebas: the app opens only after both are submitted.
- SOS and accident reporting work from the catch-up page.
- A manager is not stopped.
- At the configured time each manager gets one alert naming the supervisors who have not closed out.
- Submitting at 00:30 closes the day that just ended.
- An older day, and another supervisor's amoeba, are refused.
- Changing the hours in ops-admin changes when the page appears and when the manager is alerted.

**Performance and pay queries**
- A rider's pay matches their own Wallet exactly.
- Changing the date range does not change the tab.
- The amoeba total equals the sum of its riders.
- A supervisor cannot see or query another supervisor's rider.
- Resolving a query does not change pay by itself.

**Profit and loss**
- For a finished month, a rider in service all month costs the same in the P&L as in their Wallet.
- A day or week view leaves rider pay out and says so.
- A driver who works all 12 working days in two weeks costs ₦35,000 plus 21% of assigned revenue.
- Driver pay appears in a day or week view. No cash bonus is charged for a driver.
- The amoebas' shares of overhead add up to the company figure.
- With a cost figure missing, finance, manager and analytics all say so.
- Entering a figure dated in the past changes the past P&L with no further step.
- A central rent expense is refused while a daily overhead is in force.
- The cash bonus is the same for a learner, an experienced rider and one with a personal target.

**Fuel**
- An approved request appears once, with the same amount, in the P&L, analytics, manager, finance
  and supervisor consoles.
- Confirming a different amount paid replaces the charge and does not add to it.
- Declined and cancelled requests cost nothing.
- A supervisor cannot approve, and nobody can approve their own request.
- Two requests for one rider on one day both count, and the rider appears once in the mileage list.
- A manual fuel expense for an amoeba is refused after the go-live date.

**Accidents**
- An accident logged through "Log an incident" reaches the fault decision and affects the
  accident-free bonus.
