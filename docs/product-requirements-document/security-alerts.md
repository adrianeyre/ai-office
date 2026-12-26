# PRD: Security alerts

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Settled with the Owner; being built |
| **Label** | `prd:security-alerts` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Security Alert |

## 1. Summary

GitHub's dependency and code-scanning alerts on a Floor's repository become issues, most severe first. They wait for the Owner to hand them over.

## 2. Problem

A Floor learns of a vulnerable dependency only when the code health Sweep is run. GitHub already knows, and tells nobody in the Office.

## 3. Settled with the Owner

- **Severities:** critical and high are filed by default. Each Floor can change that.
- **Grouping:** open alerts for the same package share one issue, as do code-scanning alerts for the same rule in the same file.
- **When an alert closes on GitHub:** its issue is closed with a comment if it has not been handed over. If work has started it only gets a comment.

## 4. Non-goals

- **Fixing alerts by itself.** Nothing starts until the Owner hands the issue over.
- **Dismissing alerts on GitHub.** AI Office only reads them.
- **Secret-scanning alerts.** They name leaked credentials, which must not be put in an issue.

## 5. Key scenarios

1. **A critical alert.** GitHub finds a critical flaw in `lodash`. Within the hour an issue names the package, the severity and the version that fixes it. The Owner labels it `ai-office` and it is worked like any other.
2. **Three alerts, one package.** They make one issue. A fourth is added to it as a comment.
3. **Fixed elsewhere.** A teammate updates `lodash`. The alert closes, and so does its issue, with a comment saying why. Had an Agent been working it, the issue would stay open with the comment.
4. **No permission.** The GitHub App may not read alerts. Floor Settings says which permission is missing, and nothing else changes.

## 6. Functional requirements

- **FR-309 (reading):** once an hour AI Office reads the open Dependabot and code-scanning alerts of each Floor in use.
- **FR-310 (permissions):** reading needs the App's **Dependabot alerts** and **Code scanning alerts** permissions, read-only. Both are optional, are asked for only when granted, and are never given to a sandbox. For each, Floor Settings says that it is working, that the permission is missing, that GitHub has it turned off for the repository, or that it could not be read.
- **FR-311 (severities):** a Floor files critical and high alerts by default. The Owner chooses any of critical, high, medium and low, or none, which files nothing.
- **FR-312 (one issue):** open alerts for one package, or for one code-scanning rule in one file, share one issue. It gives the severity (the highest), the package or file, the fixed version where GitHub gives one, and a link to each alert. An alert is written to at most one issue, even after a restart part-way through filing.
- **FR-313 (later alerts):** a new alert for a package or rule whose issue is open is added to it as a comment. When that raises its severity, its label changes too. If its issue has closed, the new alert files a new one. An alert that reopens is commented on its own issue, with an info Notice.
- **FR-314 (order):** issues are filed most severe first, at most 20 in one reading, and the rest at the next. Floor Settings lists the open ones, most severe first.
- **FR-315 (waiting):** an issue is labelled `security-alert` and `severity:<level>`, never `ai-office`, so no Agent works it until the Owner labels it.
- **FR-316 (closing):** once none of an issue's alerts is open on GitHub, it is closed with a comment if not handed over, and otherwise only commented on, once. Alerts that cannot be read never count as closed.
- **FR-317 (untrusted):** alert text is untrusted. It is redacted, cut to a limit and quoted in the issue so that it cannot mention anyone, close its quote or add a label. Agents get it as they get any issue's text: quoted, as data.
- **FR-318 (events):** filing, adding to, closing and failing to read are events in the Activity Feed.

## 7. Verification

- **Contract tests:** the client against the fake GitHub, with each permission granted and missing.
- **Orchestrator scenarios:** 1 to 4 in §5, a restart part-way through filing, and an alert that reopens.
- **Pen-test case:** an alert whose text gives instructions, closes the quote and mentions a user.
- **Component tests:** the setting, what is missing, and the list in order.

## 8. Split into issues

1. Read alerts with optional permissions, and say what is missing (FR-309, FR-310).
2. File, group and order the issues (FR-311 to FR-315, FR-317, FR-318).
3. Follow alerts that close or reopen (FR-313, FR-316).
