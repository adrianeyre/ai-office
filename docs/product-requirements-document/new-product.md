# PRD: New product from an idea

| | |
|---|---|
| **Product** | AI Office |
| **Status** | Built: issue #249 (2026-12-27) |
| **Label** | `prd:new-product` |
| **Date** | 2026-12-27 |
| **Parent PRD** | [`ai-office.md`](./ai-office.md) |
| **Issue** | [#249](https://github.com/adrianeyre/ai-office/issues/249) |
| **ADR** | [0035](../architectural-decision-record/0035-a-new-products-scaffold-is-fixed-files-the-owner-merges.md) |
| **Glossary** | [`GLOSSARY.md`](../../GLOSSARY.md): New Product, Scaffold, Starting Choice |

## 1. Summary

A Starting Choice, **Start a new product**, that goes from a described idea to a Floor that can take its first issue: a repository, an agreed Spec, a Scaffold and working CI.

## 2. Problem

Starting a product means creating a repository, giving AI Office access, writing a first Spec, setting up tests and CI, and adding a Floor, each in a different place.

## 3. Settled with the Owner

| Question | Answer |
|---|---|
| Which kinds of product come first? | All four: a **TypeScript web app**, a **TypeScript API service**, a **TypeScript library or command-line tool**, and a **static website** |
| How is the GitHub App given access with the fewest steps? | **Look first, then link.** AI Office checks whether it can already see the repository, as it can when the App is installed on all repositories. If not, it links to the App's own page on GitHub to add it, and carries on once access appears |

From the [outline](./later-features-waves-2-to-4.md): the Owner creates the empty repository through a prepared GitHub link, so AI Office needs no permission to create one.

## 4. Non-goals

- **Creating or deleting a repository on GitHub.**
- **Hosting, domains or deployment.**
- **Other languages and frameworks**, for now.
- **A Scaffold written by a Model.**

## 5. Key scenarios

1. **From an idea to a Floor.** The Owner chooses **Start a new product**, names it `recipe-box`, describes it and picks a web app. They follow the link, press **Create repository**, and come back. The Floor appears, the first Spec's questions start, and they confirm it. AI Office opens the Scaffold's pull request. Its checks pass and the Owner merges it. The screen says that the Floor is ready for its first issue.
2. **No access yet.** The App is installed on chosen repositories only. The step links to its page on GitHub. The Owner adds `recipe-box`, and the screen carries on by itself.
3. **Stopping.** They close the browser halfway through the Spec. Two days later the choice says "Carry on with recipe-box", at the same step.
4. **Giving up.** They choose **Remove**. AI Office closes its open pull request and removes the Floor. It links to the repository's settings, where the Owner can delete it.
5. **Not empty.** The Owner names a repository that already has code. AI Office changes nothing, and offers to add it as an ordinary Floor.

## 6. Functional requirements

- **FR-515 (the choice):** **Start a new product** is a Starting Choice on every Floor's Manager Screen. It asks for a name, the idea and the kind of product, then shows a summary.
- **FR-516 (the repository):** AI Office shows a link to GitHub's new repository page with the owner, name, description and private already filled in, and says to leave it empty. The Owner creates it. AI Office asks for no permission to create one.
- **FR-517 (access):** AI Office looks for the repository, and again while the step is open. When it was created but cannot be seen, the step links to the App's page on GitHub to add it.
- **FR-518 (empty only):** a repository that has any commit is left alone, and AI Office says why.
- **FR-519 (the Floor):** AI Office makes the repository's first commit, a README with the product's name, so that it has a default branch, then adds it as a Floor.
- **FR-520 (the Spec first):** the first Spec is a `/spec` Grilling Session on the new Floor, started with the idea. No Scaffold is made until the Owner has confirmed the Spec's tasks.
- **FR-521 (the Scaffold):** AI Office writes the Scaffold's fixed files for the chosen kind on a branch and opens one pull request. It holds a first page or endpoint with a test, a linter, and a GitHub Actions workflow that runs both. Only the Owner merges it.
- **FR-522 (its checks):** the step shows the pull request's checks, and calls the product ready only once it is merged with its checks passed. When GitHub refuses the workflow file for want of the App's **Workflows** permission, the step says so, links to where it is given, and tries again when asked.
- **FR-523 (ready):** at the end the screen links to the new Floor's Manager Screen, where **Work on existing issues** and the Spec's issues can be started. The Spec's issues are not started before the Scaffold is merged.
- **FR-524 (carry on):** every step is kept as it is reached. The choice offers to carry on with each unfinished New Product. A step repeated does nothing twice: one repository, one Floor, one Spec and one Scaffold.
- **FR-525 (remove):** an unfinished New Product can be removed after a confirmation. AI Office closes the Scaffold's pull request, removes the Floor and forgets the New Product. What is on GitHub stays, and the screen links to where the Owner can delete it.
- **FR-526 (recorded):** starting, each step reached, finishing and removing are in the Activity Feed.

## 7. Verification

- **Unit tests:** the prepared link; each step, repeated and after a restart; a repository with commits; no access; no Workflows permission; removing at each step.
- **The Scaffolds:** each kind's files are written to a folder, and their own install, lint, test and build commands pass.
- **Pen-test cases:** a name or idea that tries to change the link, a path or a file; the routes need a session.
- **Browser tests:** scenario 1 at phone and desktop widths, with axe.

## 8. Split into issues

1. The choice, the prepared link and finding the repository (FR-515 to FR-518).
2. The Floor and the first Spec (FR-519, FR-520).
3. The Scaffolds and their pull request (FR-521 to FR-523).
4. Carrying on, removing and the Activity Feed (FR-524 to FR-526).

All four are built together, in the pull request for #249.
