# PRD: Staged Rollouts

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Agreed with the Owner, and built with issue #247 (2026-12-27) |
| **Label** | `prd:staged-rollouts` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md), and [Later features](./later-features-waves-2-to-4.md), section 11 |
| **ADR** | [0035](../architectural-decision-record/0035-a-flag-changes-in-production-only-when-the-owner-approves-it.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Staged Rollout |

## 1. Summary

A risky change goes out behind a flag in the Owner's Unleash. AI Office suggests when to widen it or turn it off, with the figures, and changes the flag only when the Owner approves.

## 2. Problem

Every change reaches everybody at once. When one goes wrong, everybody meets it, and the only way back is a rollback of everything deployed with it.

## 3. Settled with the Owner

- **Unleash comes first.** It is open source, can be self-hosted, and has a percentage for each environment. Another service needs its own client, not a new ADR.
- **The figures are Production Watch's errors:** how often they happened since the last widening, against the same length of time before it. AI Office reads no other figure.
- **Too few errors to tell is said as that**, and never read as good news.
- **The Owner approves each change to a production flag.** Nothing widens or turns off by itself.
- **AI Office is not a flag service.** The repository's code asks Unleash, never AI Office.

## 4. Non-goals

- **Turning a flag off by itself**, however bad the figures are.
- **Experiments**, and saying which version people prefer.
- **Flags' targeting rules.** AI Office changes one percentage, and leaves constraints and segments as the Owner made them.

## 5. Key scenarios

1. **The usual path.** The Owner starts a Staged Rollout of `new-checkout` for issue #40, in steps of 5%, 25% and 100%. The coder puts the change behind the flag. After a day at 5% a Notice says "12 errors in the day before, 11 since" and offers **Widen to 25%**.
2. **It goes wrong.** Two hours after 25%, errors go from 12 to 60. A Notice shows both figures and offers **Turn off**.
3. **Too quiet.** One error before and none since. AI Office says that these are too few to tell, and the Owner decides.
4. **Changed by hand.** Somebody sets the flag to 50% in Unleash. The Notice's button changes nothing, and says why.
5. **Finished.** At 100% an issue is filed to take the flag out of the code.

## 6. Functional requirements

### 6.1 Setting up

- **FR-506 (off by default):** the Owner gives a Floor its Unleash address, project, production environment and an Admin API token. **Test** says whether they work. The token is sealed, never shown again and never given to an Agent or a sandbox. The address follows [ADR 0007](../architectural-decision-record/0007-owner-given-addresses-never-reach-internal-hosts.md). Configuration export and import keep everything but the token.
- **FR-507 (starting one):** the Owner names a flag, the steps and how long each lasts, and optionally the issue whose work goes behind it. A flag Unleash does not have is made there, turned off. One flag has one Staged Rollout at a time.
- **FR-508 (the coder):** the work on that issue is told to put the change behind the flag, by name, so that the product works as before with it off. It is given no address and no token.

### 6.2 Suggesting

- **FR-509 (when):** once a step has lasted its time, AI Office suggests the next. It suggests turning off as soon as the figures call for it, whatever time is left.
- **FR-510 (the figures):** errors since the last widening, against the same length of time before it, from Production Watch's own readings. Errors first seen since the widening are counted too. Turning off is suggested when there were at least 10 errors since and at least twice as many as before.
- **FR-511 (too few to tell):** with fewer than 10 errors in the two lengths of time together, or when Production Watch is off, failing or has not read for all of it, AI Office says that it cannot tell, with the figures it has. The Owner may still widen or turn off.
- **FR-512 (never the cause):** a suggestion says what happened after the change, and not that the flag caused it.

### 6.3 Changing

- **FR-513 (approval):** each change to a production flag starts with the signed-in Owner choosing it. No setting, chat message, issue or Model's answer can.
- **FR-514 (what was shown):** the flag changes only from the percentage the Owner was shown to the one they chose. If it is something else in Unleash by then, nothing changes and the Owner is told.
- **FR-515 (once):** choosing twice at once, or a restart part-way, makes one change.
- **FR-516 (finished):** a flag at 100% files one issue to remove it, labelled `flag-removal` and never `ai-office`, so it waits for the Owner. Until its last step is over, turning it off is still suggested when the figures call for it.
- **FR-517 (events):** starting, suggesting, changing and finishing are events in the Activity Feed.

## 7. Verification

- **Contract tests:** the client against a fake Unleash: a missing flag, a refused token, an internal address.
- **Orchestrator scenarios:** 1 to 5 in §5, and a restart part-way through a change and through filing.
- **Pen-test cases:** no sandbox or prompt holds the token; a message, issue or Model's answer changes no flag.
- **Component tests:** setting up, starting one, the figures and too few to tell.

## 8. Split into issues

1. Connect a Floor to Unleash (FR-506).
2. Start a Staged Rollout, and tell the coder (FR-507, FR-508).
3. Work out the figures and suggest (FR-509 to FR-512).
4. Change the flag on the Owner's approval (FR-513 to FR-515, FR-517).
5. File the issue that removes a finished flag (FR-516).

They were built together, under [#247](https://github.com/adrianeyre/ai-office/issues/247).
