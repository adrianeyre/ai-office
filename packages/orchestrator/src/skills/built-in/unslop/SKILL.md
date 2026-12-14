---
name: unslop
description: "Rewrite prose so it no longer reads as machine-written: cut filler, inflated words, needless hedging, reflexive lists of three, em-dash chains and restated questions, keeping every fact and the author's meaning. Run it as /unslop on a draft, or after writing docs, a pull request body or a changelog."
---

# Unslop

AI Office's own Skill. Use it as the last pass over anything a reader will see: docs, a README, a pull request body, a commit message, a changelog entry, a reply. Follow `/technical-writing` first when the text is documentation; then check it with this.

The aim is text a careful person would have written. Keep every fact, figure, name, command, link and code sample exactly as it is, and keep the author's meaning. Change only how it is said.

## What to cut

Read the text once for each of these, and fix every one you find.

1. **Filler openings.** Start with the point. Cut "Great question", "Certainly", "In today's fast-paced world", "It's worth noting that", "Let's dive in", "This document aims to".
2. **Filler closings.** End when the content ends. Cut "I hope this helps", "Feel free to reach out", "In conclusion", "Happy coding", and a last paragraph that only repeats what came before.
3. **Restating the question.** Answer it. Never open by saying what you were asked.
4. **Inflated and promotional words.** Use the plain word: "use", not "leverage" or "utilise"; "help", not "empower"; "important", not "crucial", "vital" or "paramount". Cut "seamless", "robust", "powerful", "cutting-edge", "game-changing", "delve", "tapestry", "landscape", "realm", "elevate", "unlock", "streamline", "comprehensive", "holistic", unless the word is the exact technical term.
5. **Needless hedging.** Say what is true plainly: cut "arguably", "it could be said that", "generally speaking", "in many cases", "may potentially". Keep a hedge only where the doubt is real, and then say what the doubt is.
6. **Reflexive lists of three.** Give as many items as there are. Two reasons are two reasons; do not invent a third for rhythm. Watch for triplets of adjectives ("fast, simple and reliable") that say nothing each one alone does not.
7. **Em-dash chains.** Use a full stop, a comma, a colon or brackets. Allow at most one dash pair in a paragraph, and none where a full stop would do.
8. **Signposting.** Cut "Here's the thing", "The key takeaway is", "Let's break it down", "Now, let's look at". Headings and paragraphs already signpost.
9. **Empty emphasis.** Cut "truly", "really", "very", "incredibly", "absolutely", and bold that marks nothing a reader must not miss.
10. **Not X, but Y.** Say what it is. "It isn't just a cache, it's a…" becomes a sentence saying what it does.
11. **Over-formatting.** Turn a list of one-line bullets back into a sentence when the items are a sentence's parts. Use a heading only where a reader would look for one. No emoji unless the text already uses them.
12. **Sameness.** Vary sentence length. Five sentences in a row of the same shape read as generated.

## How to check

- Read it aloud in your head. Anything you would not say to a colleague goes.
- For each sentence, ask what a reader loses if it is cut. When the answer is nothing, cut it.
- Check the facts are unchanged: every number, name, path, flag, version and link is as it was.

## What you give back

The rewritten text, whole, and nothing else unless asked. Never add claims, examples or sections the original did not have, and never drop a fact it had.
