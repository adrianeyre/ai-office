# Long output is shortened in the sandbox, and kept whole beside it

A test run can print thousands of lines that an Agent then carries through its session. Shortening them saves tokens, but may hide the one line that matters. So, if measuring shows that it is worth doing, **a command in the sandbox runs the Floor's own checks, prints the errors, the start and the end by fixed rules, and leaves the whole output in a file the Agent can search.** ([PRD](../product-requirements-document/brief-output.md), FR-776 to FR-787.)

## Considered Options

- **Shorten tool results in the AI Gateway**: one place for every agent tool, but the Gateway forwards requests unchanged, could not put the whole output where the Agent can read it, and would leave the Owner's record unlike what the Agent saw.
- **A hook in the agent tool**: needs nothing from the Agent, but Claude Code's documentation lets a hook replace a tool's output only when the call succeeds. Failed runs are the ones that matter. Each agent tool would also need its own.
- **Have a Model summarise it**: reads best, but costs tokens and time on every run, and can leave out or invent a failure.
- **Tell Agents to use `tail`**: nothing to build, but it hides errors in the middle and can hide the exit code.
- **A command in the sandbox, with fixed rules** (chosen).

## Consequences

- It works alike for every agent tool, for runs that pass and runs that fail.
- An Agent can choose not to use it. That costs a saving, never correctness.
- Only the commands the Owner gave the Floor are shortened, so output from anything else is never changed behind an Agent's back.
- An unusual failure that looks like no error may be left out. The count of lines left out and the file are the safeguard, and a Coder Trial shows whether it does harm.
- The Agent's live view shows what the Agent saw.
