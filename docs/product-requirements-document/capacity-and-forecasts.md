# PRD: Capacity and forecasts

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: all four releases, issues #120 to #127 (2026-12-26) |
| **Label** | `prd:capacity` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Headroom Check, Work Hours, Forecast, Spend Cap |

## 1. Summary

Four additions about when work starts and what it will use:

1. **Headroom Check.** An issue starts only when the Token Caps can probably finish it.
2. **Work Hours.** The hours in which a Floor's Agents may start work.
3. **Forecast.** How long a Plan will probably take, and how many tokens it will use, before it is approved and as it runs.
4. **Spend Caps.** Limits in money on AI Accounts billed by use.

## 2. Problem

- **Work stops half done.** A Token Cap acts only when it is reached, often with a large issue nearly finished.
- **Agents compete with the Owner** for the same subscriptions during the day.
- **A Plan is approved blind.** It shows its issues, but not how long they take or what they use.
- **Cost has no limit.** Estimated cost is information only (FR-31), so an API key can run up a bill within its Token Caps.

## 3. Goals

1. An issue that starts can normally finish.
2. The Owner decides when Agents may use shared accounts.
3. The Owner sees time and tokens before approving a Plan.
4. API-key spending cannot pass a limit the Owner sets, beyond requests already running.

## 4. Non-goals

- **Asking a Model for estimates.** Every estimate is worked out from past work.
- **Turning tokens into a share of a subscription's window.** Subscriptions report only a percentage used.
- **Stopping work halfway** for headroom or Work Hours.
- **An exact bill.** Costs are estimates from known prices.
- **Spend Caps per Agent, issue or Gateway Key.**

## 5. Key scenarios

1. **No room today.** `web-shop` has 300,000 tokens left today. A large issue there usually needs up to 900,000. It waits, a small issue goes ahead of it, and it starts by itself after the reset.
2. **Never enough.** The daily cap is 500,000 and the issue needs about 900,000. The Owner gets an action Notice with **Raise cap** and **Start anyway**.
3. **Overnight only.** The Owner sets Work Hours of 19:00 to 07:00. At 07:00 a coder finishes its work Stage; its review waits until 19:00. The Manager still answers in the chat.
4. **Before approving.** A Plan of five issues shows "3 to 5 hours of work, 2M to 4M tokens". Two hours in, with three issues done, it shows "about 1 hour left".
5. **A monthly limit.** The Office's monthly Spend Cap is £100. At £80 the Owner is warned. At £100, requests to API-key accounts are refused, while subscriptions carry on.

## 6. Functional requirements

### 6.1 Estimates

- **FR-230 (tokens by Size):** the estimate for an issue is the number of tokens that 80% of finished issues of its Size stayed within, over the last 90 days: the Floor's when it has at least 10, otherwise the Office's when it has at least 10, otherwise none.

### 6.2 Headroom Check

- **FR-231 (when):** made only before an issue's first work starts, never on one already under way.
- **FR-232 (against what):** the estimate must fit what is left of every Token Cap that applies, after setting aside what issues already under way may still need: their estimates, less what they have used. The caps are those of its work Agent, and, for their usual part in an issue, of the Agents every issue on the Floor goes through: its required reviewers, and the QA or docs Agent when there is only one. At least one AI Account that can serve the Agent's Model must also be available now. With no estimate, only the account is checked.
- **FR-233 (waiting):** an issue without room waits in the queue, and later issues that fit may start. It is checked again when a cap resets or changes, when work finishes, and when an account becomes available.
- **FR-234 (told):** an info Notice gives the estimate, what is left and when it resets, with **Start anyway**. When the estimate is more than a whole cap, waiting cannot help, so it is an action Notice offering **Raise cap** and **Start anyway**.
- **FR-235 (setting):** one office-wide switch, on by default.

### 6.3 Work Hours

- **FR-236 (what they are):** optional hours per Floor, by day of the week, in the Office's time zone, and they may run past midnight. Off by default. Included in configuration export.
- **FR-237 (outside them):** no Stage's work starts, reviews, QA and fixes included, and scheduled runs wait for the next opening. A Stage already running finishes. Chats with the Manager and Agents, triage and Merge Watch carry on.
- **FR-238 (override):** **Start anyway** lets one issue or Batch run through to its end regardless.
- **FR-239 (visible):** the wall board and work queue show "Waiting for Work Hours: opens 19:00". Agents waiting are shown as off shift, not blocked, and the watchdog does not count the wait as a stall.

### 6.4 Forecast

- **FR-240 (on a Plan):** the whiteboard shows a range of working time and tokens, from the middle to the 80% level of past issues of each Size, chosen as in FR-230.
- **FR-241 (what it allows for):** the Plan's dependencies, the Agents and sandboxes it can use at once, Work Hours and Token Caps. Time waiting for the Owner is left out, and shown separately once the Batch runs.
- **FR-242 (as it runs):** updated as each issue changes Stage. The Wrap-up compares the first Forecast with what happened.
- **FR-243 (too little history):** with fewer than 10 finished issues of a Size it needs, it says "Not enough history yet" and gives no numbers. An issue without a Size yet counts as medium, and is named.

### 6.5 Spend Caps

- **FR-244 (levels):** daily and monthly, for the Office and optionally per Floor. Both apply. A Floor's covers its own work; the Office's covers everything, the Owner's tools included.
- **FR-245 (what counts):** the estimated cost of requests served by AI Accounts billed by use. Subscriptions never count, and are never refused by a Spend Cap.
- **FR-246 (reaching one):** a warning Notice at 80%. At 100% the AI Gateway serves the request from a subscription where one can, and otherwise refuses it as a Token Cap does; the Agent pauses at a safe point, and an action Notice offers **Raise cap** and **Resume tomorrow** (or next month). Requests already running finish, so spending may end slightly over.
- **FR-247 (no known price):** while a Spend Cap applies, a use-billed request for a Model with no price is refused, saying to add one. The Owner may allow such Models, and then their use is shown as uncounted.
- **FR-248 (currency):** set in the Office's currency and kept in US dollars at that day's rate, so later rates do not move the limit. The setting shows both.
- **FR-249 (shown):** Analytics and the caps' settings show spending against each Spend Cap. Changes are `config.changed` events. FR-31 stands for Token Caps, which still count tokens only.

## 7. Verification

- **Unit tests:** estimates and their fallbacks; room with several issues under way; hours past midnight and across clock changes; Forecasts with dependencies, few Agents and little history; Spend Caps across accounts, currencies and unknown prices.
- **Orchestrator scenarios:** scenarios 1 to 5 in §5.
- **Gateway tests:** a refusal at 100% in each API format, and several requests at once near the cap.
- **Component tests:** the Notices, the Work Hours editor, the whiteboard's Forecast and the Spend Cap settings.

## 8. Rollout

Four releases, in the order of §6: estimates with the Headroom Check, Work Hours, the Forecast, then Spend Caps, which depend on none of the others. With Work Hours and Spend Caps unset, and too little history for estimates, a Floor behaves as before.
