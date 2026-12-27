# The Code Map is parsed in AI Office and kept per commit

Finding what uses a symbol needs more than matching text. Full answers come from a type checker or a language server, but both load a repository's own configuration, plugins and dependencies, and so run what an untrusted repository names. So **AI Office parses each file on its own with the TypeScript parser, never its type checker, and follows imports itself. What it finds is kept in the database by file content, with the files of each commit mapped.** ([PRD](../product-requirements-document/code-map.md), FR-627 to FR-636.)

## Considered Options

- **A language server or type checker**: finds uses through types, but needs dependencies installed and may run plugins the repository names. That belongs in a sandbox, which would hold reviews up.
- **An outside code search service**: no work here, but sends the Owner's code away.
- **Files beside the clone**: simple, but AI Office's clones are temporary and history would be lost.
- **Parse here, keep in the database** (chosen).

## Consequences

- A method called on a value is matched by name, as its type is not known. Such uses are marked and shown after the certain ones.
- A file that has not changed is parsed once, whatever the number of commits it is in.
- Files are parsed in a worker that can be stopped, as a hostile file could otherwise hold AI Office up.
- Text matching stays, for other languages and whenever the map fails.
