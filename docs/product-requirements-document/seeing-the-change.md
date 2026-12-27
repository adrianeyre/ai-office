# PRD: Seeing the change

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: both releases, issues #128 to #133 (2026-12-26) |
| **Label** | `prd:seeing-the-change` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Visual Evidence, Preview |
| **Decisions** | [ADR 0025](../architectural-decision-record/0025-previews-are-served-from-a-domain-of-their-own.md) (Previews) |

## 1. Summary

The Owner approves pull requests from a diff and reports. Two additions let them see the change:

1. **Visual Evidence.** QA captures the screens a pull request changes, before and after, shown beside **Approve and merge**.
2. **Preview.** The Owner runs a pull request's branch and uses it in their own browser.

## 2. Problem

- The designer Agent takes screenshots, but they are thrown away with its sandbox, and most Floors have no designer.
- To try a change, the Owner must check the branch out and run it themselves.
- GitHub gives an App no supported way to attach an image to a comment.

## 3. Goals

1. The Owner can judge a visual change without running anything.
2. The Owner can use a change before merging it, in one click once set up.
3. A Preview can reach neither AI Office nor the Owner's sign-in.

## 4. Non-goals

- **Hosting or deploying apps.** A Preview is short-lived and the Owner's alone.
- **Sharing a Preview** with anyone else.
- **Pixel comparison as a check.** Visual Evidence never blocks a pull request.
- **Production data or credentials in a Preview.**

## 5. Key scenarios

1. **Before and after.** A pull request changes the basket. Its Notice shows the basket before and after, at 1280 px and 390 px. The Owner approves it from there.
2. **It would not start.** The app needs a service the sandbox lacks. The evidence says "No screenshots: the app didn't start", with the reason, and the pull request moves on.
3. **Trying it.** The Owner presses **Open preview**. A minute later the branch opens in a new tab. It stops after 30 minutes idle.
4. **Moved on.** The coder pushes three commits. The Preview says "3 commits behind", with **Restart**. **Approve and merge** warns that the Owner previewed an older commit.
5. **Not set up.** With no preview domain, **Open preview** explains what to configure.

## 6. Functional requirements

### 6.1 Visual Evidence (first release)

- **FR-250 (who takes it):** QA, on any Floor, when a pull request changes what a screen shows. It starts the app as the repository's Verification Skill says, or as the repository documents. A change with no screens needs none.
- **FR-251 (what):** each changed screen at 1280 px and 390 px wide, on the pull request's base and on its head, up to 20 screens. A new screen has no "before".
- **FR-252 (never blocks):** when the app does not start or a screen cannot be reached, the evidence says why and the issue moves on.
- **FR-253 (the designer):** a designer Agent gets QA's screenshots, and adds any it takes. After a later round changes the head, they are marked with the commit they show.
- **FR-254 (kept in AI Office):** stored behind the Owner's sign-in, never committed or public. Only PNG, JPEG and WebP images within a size limit are accepted from a sandbox, checked by content.
- **FR-255 (shown):** on the issue, and in the Notice beside **Approve and merge**, as before and after pairs. The App's pull request comment links to them and says that they need the Owner's sign-in.
- **FR-256 (kept for):** 30 days by default, in the **Retention** and **Storage** cards.

### 6.2 Preview (second release)

- **FR-257 (settings):** each Floor has a **Start command** and **Port**. The Manager may suggest them from the Verification Skill; only the Owner saves them.
- **FR-258 (starting):** only the Owner's **Open preview**, on an open pull request, starts one. It runs the pull request's head at that moment.
- **FR-259 (stopping):** after 30 minutes without a request, when the pull request closes, on **Stop**, or when AI Office restarts. Everything it wrote goes with it.
- **FR-260 (how many):** one at a time by default, set in General Settings, and not counted in the Agents' sandbox limit.
- **FR-261 (its own domain):** served under a preview domain the Owner configures, a different site from AI Office's (ADR 0025). A local install uses `*.localhost`. Without one, Previews are off and the button says how to set one up.
- **FR-262 (the way in):** a link works once and only for that Preview, opening a session there. No AI Office cookie, token or address reaches the Preview, and AI Office refuses requests that come from a Preview's pages.
- **FR-263 (what it reaches):** what a sandbox reaches and no more (ADR 0008), without a Gateway Key or GitHub token. It gets only the Floor Secrets ticked for **Preview**, a new choice that is off for every existing secret.
- **FR-264 (which commit):** it shows its commit, and how many commits it is behind, with **Restart**.
- **FR-265 (at approval):** when the Owner previewed the pull request, but not the commit about to merge, **Approve and merge** says so.
- **FR-266 (visible):** its state and recent output are shown while it starts and when it fails. Starting, stopping and failing are events in the Activity Feed, redacted.

## 7. Verification

- **Unit tests:** image checks, base and head pairing, idle and close handling, links used twice or on another Preview, and the environment a Preview gets.
- **Orchestrator scenarios:** scenarios 1 to 5 in §5 with a fake sandbox, and one real container serving a small app, WebSockets included.
- **Pen-test cases:** a Preview's page calling AI Office's API from the Owner's browser; one Preview reaching another, the Gateway, Postgres or the instance metadata address; a file posing as an image; a guessed or replayed link.
- **Component tests:** the before and after view, **Open preview** in each state, and the approval warning.

## 8. Rollout

Visual Evidence ships first and needs no set-up. Previews ship once ADR 0025's isolation has passed its pen-test cases. The guide's [issue pipeline](../guide/issue-pipeline.md) covers both, and [Deploying to EC2](../processes/deploying-to-ec2.md) covers the preview domain.
