# A Coder Trial is scored by tests its Agent cannot reach

A Coder Trial replays finished issues to compare set-ups. The answer to each already exists: in the merged pull request, in later commits and in memory written since. An ordinary work sandbox has a GitHub token that can read all of it. So **a trial is scored by running the merged pull request's own tests on the attempt, after it ends and in a separate copy. Its Agent runs in a sealed sandbox: the starting commit without later history, no Git remote, no GitHub token, no web search, no MCP Servers and no later memory.** ([PRD](../product-requirements-document/coder-trials.md), FR-463 to FR-476.)

## Considered Options

- **A Model judges each attempt**: works without tests, but is one opinion about another, and may favour its own family's style.
- **Compare with the original change**: simple, but marks a different and equally good answer as wrong.
- **Use an ordinary sandbox and ask the Agent not to look**: least work, but nothing would hold it to that, and one look spoils the comparison unnoticed.
- **Hidden tests and a sealed sandbox** (chosen).

## Consequences

- Only issues whose pull request added or changed tests qualify, so trials say little about work such as styling.
- The tests may expect names the issue never gave. The Owner can mark such a failure as unfair, and results show both figures.
- A trial's sandbox is stricter than a live one, so work that needs web access or an MCP Server does worse in a trial than live. The results page says so.
- A Model may have seen a public repository's fix in its training. Nothing here prevents that.
- Trials of other Roles must keep the same seal.
