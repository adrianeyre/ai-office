---
name: technical-writing
description: "A writing standard for docs, READMEs, pull request bodies and commit messages: choose the kind of document, write short active sentences, one instruction per step, the Floor's glossary terms, and plain English for readers whose first language isn't English. Run it as /technical-writing before writing documentation."
---

# Technical writing

AI Office's own Skill. Follow it whenever you write something a person will read to use the work: docs, a README, a guide, a pull request body, a commit message, a changelog entry. When you have finished, check the text with `/unslop`.

## 1. Choose the kind of document

Decide which of these the reader needs, and write only that one. Mixing them is the commonest reason a page is hard to use.

- **Tutorial**: learning by doing. A beginner follows it start to finish and gets something working. Every step works as written; explain little.
- **How-to guide**: a recipe for one task a reader already knows they want. Numbered steps, starting from what they have, ending when the task is done.
- **Reference**: facts to look up: options, flags, fields, defaults, limits, errors. Complete, accurate and in a predictable order. No instructions, no opinions.
- **Explanation**: why it works this way: background, design, trade-offs. No steps.

A pull request body is a short explanation of the change with how to check it. A commit message is a one-line summary in the imperative ("Add the orders status column"), a blank line, then why, if that isn't obvious.

## 2. Write plainly

- **Short sentences.** Aim for 15 to 20 words. One idea in each.
- **Active voice.** "The Manager files the issue", not "The issue is filed by the Manager".
- **Second person for instructions.** Speak to the reader: "Run", "Open", "Choose".
- **Present tense.** Say what the software does, not what it will do.
- **Plain English.** Many readers' first language isn't English. Prefer the common word, avoid idioms and phrasal verbs that have a plain alternative ("start", not "kick off"), and never use a word only to sound formal.
- **Say it once.** Don't repeat a point in a summary, an introduction and a conclusion.

## 3. One instruction per step

- Number the steps in a procedure. Each step is one action.
- Put the action first and the result after: "Choose **Save**. The Floor's settings close."
- Give the exact text a reader types or clicks, in code or bold as the page does.
- State what the reader needs before the first step, not in the middle.
- Show the expected output where it helps the reader tell the step worked.

## 4. Use the Floor's terms

- Use the repository's glossary (such as `GLOSSARY.md`) where there is one, with its capitalisation, and the same word for the same thing every time.
- Don't use a synonym for variety. If the glossary says "Floor", never write "workspace".
- Define a term the first time you use it if the glossary doesn't.

## 5. Structure for scanning

- Headings say what the section is for, in sentence case.
- Put the most important thing first, in each page and each section.
- Use a list for parallel items and a table for items with the same fields. Use prose for an argument.
- Keep code samples complete and runnable. Never put a credential, a token or a real private address in one: name the environment variable instead.

## 6. Check it

- Every fact matches the code, its tests or the issue. Leave out what you can't confirm, and say so in your Handoff.
- Every link and path exists.
- Every step was followed as written, where you could run it.
- Then check the text with `/unslop`.
