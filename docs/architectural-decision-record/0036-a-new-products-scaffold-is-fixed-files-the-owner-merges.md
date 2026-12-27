# A New Product's Scaffold is fixed files that the Owner merges, on a repository the Owner creates

Starting a product needs a repository, a first commit and CI before any Agent can work there. AI Office could do all of it alone, but that needs permission to create repositories and lets a Model write the CI that later checks its work. So **the Owner creates the empty repository through a prepared link. AI Office makes one first commit, a README, because an empty repository has no branch to open a pull request against. The Scaffold and its CI are fixed files that ship with AI Office, proposed in a pull request that only the Owner merges.** ([PRD](../product-requirements-document/new-product.md), FR-534 to FR-545.)

## Considered Options

- **Let the App create the repository**: one step fewer, but it needs **Administration: write**, which can also delete or open up every repository the App can see.
- **Use the Owner's access token to create it**: no wider App, but a credential with the same reach is then kept for a step taken once.
- **A GitHub template repository**: the prepared link could copy one with the Scaffold inside, but then the Scaffold is there before the Spec, and nobody has reviewed it.
- **Let an Agent write the Scaffold**: it would fit each idea better, but it costs tokens, differs each time, and a Model would write the checks it is judged by.
- **Fixed files, after the Spec, in a pull request** (chosen).

## Consequences

- The first commit goes straight to the default branch. It is the one commit AI Office makes there without a pull request, only in a repository with no commits, and it holds only the README.
- The Scaffold's workflow file needs the App's optional **Workflows** permission. Without it, the step says so and waits.
- The Scaffolds' dependencies are pinned by lockfiles that ship with AI Office. They age, so they are updated with AI Office's own.
- The product's own features are not in the Scaffold. They are the Spec's issues, worked as on any other Floor.
