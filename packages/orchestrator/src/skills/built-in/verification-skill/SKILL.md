---
name: verification-skill
description: "Have a coder write the repository's own Verification Skill, .agents/skills/verify/SKILL.md, which says how to set up, seed, start, sign in to and drive the app, and what shows each flow worked. Run it as /verification-skill; the Manager files one issue and works it as a Batch, and QA Agents follow the Skill once the Owner merges it."
---

# Verification Skill

AI Office's own Skill. Running it files one issue, "Add a Verification Skill", and works it as a Batch with a coder Agent. The coder writes the repository's own `verify` Skill, which QA Agents follow in place of their general steps for starting and driving the app. Its pull request changes `.agents/skills/`, so it always goes to the Owner to merge, whatever the Merge Policy.

When the repository already has a `verify` Skill, running it again updates that Skill to match the app as it is now, rather than adding a second one.

## What the coder writes

`.agents/skills/verify/SKILL.md`, a Skill with front matter (`name: verify` and a one-line `description`), and any scripts it needs beside it in `.agents/skills/verify/`. It covers:

1. **Set-up**: how to install the app's dependencies, set it up and seed it with data to test against, as commands.
2. **Start and stop**: how to start the app (and anything it needs, such as a database), how to tell it is ready, and how to stop it.
3. **Signing in**: how to sign in as a test user, naming the environment variables that hold the test credentials (such as `E2E_USER` and `E2E_PASSWORD`). Never a credential's value: not in the Skill, not in a script, not in an example.
4. **The main flows**: the few things a user does most, each as steps to drive it (in a browser, with the app's CLI, or with requests to its API).
5. **What shows it worked**: for each flow, what to look at to tell it worked: the text on the page, the output, the response, the row in the database.

## How the coder checks it

The coder runs each step it writes in its sandbox. A step that doesn't work there (it needs a service the sandbox can't reach, say) stays in the Skill, marked as not working in the sandbox, with what happened.

## The rules

- Commands only from the repository: its scripts, its README, its CI. Nothing guessed.
- Environment variables named, never filled in. AI Office refuses a Skill that holds a value that looks like a credential.
- Plain steps a QA Agent can follow without reading anything else.
