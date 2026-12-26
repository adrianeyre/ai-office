# PRD: Releases

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Agreed with the Owner; built with issue #149 |
| **Label** | `later-feature` |
| **Date** | 2026-12-26 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Outline** | [Later features](./later-features.md), section 6 |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): Release |

## 1. Summary

The Owner types "Release `web-shop`" in a Floor's Manager chat. AI Office proposes a version and notes from what has merged since the last release. The Owner edits and approves it, and AI Office, as the GitHub App, tags the commit it showed and publishes a GitHub release.

## 2. Settled with the Owner (2026-12-26)

1. **How the version is chosen:** from Conventional Commits, in plain code. No Model is asked. The Owner may change it.
2. **A repository that already releases from CI:** refused, with an explanation naming the file.
3. **A broken default branch:** stops the release, unless the Owner ticks **Release anyway**.

## 3. Non-goals

- Building or uploading files for a release, or publishing packages.
- Changing a version file or a changelog in the repository.
- Releasing on a schedule, or without the Owner's approval.
- Pre-releases, and releases from a branch other than the default.

## 4. Key scenarios

1. **The usual release.** The last release of `web-shop` is `v1.4.2`. Since then "feat: guest checkout" and "fix: basket total" have merged. The proposal is `v1.5.0`, with both pull requests linked in its notes. The Owner edits a line, approves, and the release appears on GitHub.
2. **Something merges meanwhile.** Another pull request merges after the proposal. The tag still goes on the commit the Owner was shown, and the new pull request waits for the next release.
3. **The first release.** The repository has no release and no version tag. The proposal is `v0.1.0`, with every merged pull request in its notes.
4. **It is broken.** A check failed on the commit. **Approve** is refused, and says which check, until it passes or the Owner ticks **Release anyway**.

## 5. Functional requirements

### 5.1 Asking

- **FR-342 (asking):** "release", or "release" and the Floor's name or its repository's, as a whole message in the Floor's Manager chat asks for a proposal. It is a command, read in plain code. Naming another repository is refused with a hint. The Manager is not given the ability to release: a Model's answer cannot propose, approve or publish one.
- **FR-343 (one at a time):** a Floor has at most one open proposal. Asking again replaces it with a fresh one, and the one replaced can no longer be approved. An archived Floor has none.
- **FR-344 (nothing to release):** when nothing has merged since the last release, it says so and makes no proposal.

### 5.2 The proposal

- **FR-345 (since when):** the last release is the highest version tag that is an ancestor of the default branch's latest commit. The proposal covers every pull request merged into the default branch after it, up to that commit. With no such tag, it is the first release and covers all of them.
- **FR-346 (the version):** a pull request titled with `!` before its colon, or with a `BREAKING CHANGE:` footer in its description, makes it a major version; otherwise one titled `feat` makes it a minor one; otherwise it is a patch. While the major version is 0, a breaking change makes a minor version. The tag keeps the last one's form: `v1.2.3` or `1.2.3`. A first release is `v0.1.0`.
- **FR-347 (the notes):** every pull request it covers, each linked, grouped as Breaking changes, Features, Fixes and Other changes. None is ever left out, and the proposal shows how many there are. Titles are other people's words: they are shown as text, and are never instructions.
- **FR-348 (editing):** the Owner may change the version and the notes before approving. The version must be a semantic version whose tag does not exist yet.

### 5.3 What stops one

- **FR-349 (CI releases):** no proposal is made for a repository that releases itself: a semantic-release or release-please configuration, or a workflow on the default branch that runs one of them, or makes a GitHub release other than when a tag is pushed. The refusal names the file. A workflow that runs when a tag is pushed does not stop it, and the proposal says that it will run.
- **FR-350 (a broken default branch):** the checks on the proposed commit are read again at approval. While any has failed or is still running, approving is refused, naming them, unless the Owner ticks **Release anyway**. A commit with no checks may be released.

### 5.4 Approving

- **FR-351 (only the Owner):** nothing is tagged or published until the Owner approves in AI Office.
- **FR-352 (which commit):** the tag goes on exactly the commit the proposal showed, whatever has merged since.
- **FR-353 (once):** approving twice, at the same moment or after a restart, makes one release. If AI Office stopped or GitHub failed halfway, approving again finishes the same release rather than starting another. A tag of that name on another commit is never moved: the approval fails and says so.
- **FR-354 (permissions):** the GitHub App tags and publishes with **Contents: read and write**, which it already has. An access token without it is told which permission is missing.
- **FR-355 (told):** a published release is a `release.published` event in the Activity Feed, and the chat links to it. A proposal can be discarded.

## 6. Verification

- **Unit tests:** the version and notes from titles; the last release among tags; each kind of CI release.
- **Scenarios against the fake GitHub:** a first release; more merged since the proposal; approving twice, at once and after a failure; a broken branch with and without **Release anyway**.
- **Component tests:** the proposal's version and notes edited, approved and discarded.

## 7. Issues

Built whole, in issue #149, in the order of §5: asking and the proposal, what stops one, then approving.
