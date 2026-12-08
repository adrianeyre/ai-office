# Migrations are back, now that AI Office is in production

**Supersedes [ADR 0019](0019-no-migrations-until-production.md).**

ADR 0019 removed the migrations until AI Office went into production: a schema change meant recreating the database, which deletes its data. AI Office is now in production. The Owner's data (AI Accounts, Gateway Keys, Floors, Agents, their history) has to survive a release that changes the schema, so recreating the database is no longer acceptable. **From now on each change to `packages/db/schema.sql` ships with a hand-written SQL migration** in `packages/db/migrations`, as [ADR 0017](0017-schema-changes-ship-with-a-migration-checked-against-schema-sql.md) set out, and the app runs the ones a database needs as it starts. **`schema.sql` stays the one source of truth**: a migrated database is compared with a fresh one built from it.

## Considered Options

- **Keep recreating the database** (ADR 0019): every release that touches the schema loses the Owner's data, and the app refuses to start until someone runs `pnpm db:reset` or alters the database by hand.
- **drizzle-kit migrations**: brings back a second description of the schema (its snapshots) beside `schema.ts`. Rejected for the same reasons as in ADR 0017.
- **Diff the live schema against `schema.sql` and apply the difference automatically**: can't tell a rename from a drop and an add, can't fill a new column for existing rows, and drops what it doesn't recognise. Rejected for the same reasons as in ADR 0017.
- **Restore ADR 0017's hand-written SQL migrations, chained by schema hash, with today's `schema.sql` as a new baseline** (chosen).

## Consequences

- **The machinery comes back.** ADR 0017's machinery is restored, as it was before commit `7f78745` removed it: `packages/db/migrations`, `pnpm db:migration <name>`, the chain test, and the comparison of a migrated database with `schema.sql`.
- **A new baseline.** The chain starts again from a new `0000_baseline`: the `schema.sql` of the latest release at the time migrations are restored. It has a `-- to:` only. The earlier migrations (`0001_guidelines_specs_hooks`, `0002_scorecards_sizes_recurring_goals`) aren't restored, because databases made since ADR 0019 never ran them.
- **Older databases.** A database made from a schema older than the new baseline is still refused with a `SchemaMismatchError`, and has to be recreated. That happens once. After it, every later schema change is migrated in place.
- **Every schema change needs a migration.** A change to `src/schema.ts` or `src/schema-extras.sql` is regenerated with `pnpm --filter @ai-office/db db:generate`, and ships with its migration in the same pull request. The chain test fails a pull request that changes `schema.sql` without one.
- **Data changes.** A migration may move existing rows as well as the schema, e.g. moving Floors from an old default to a new one. Starting rows aren't compared with `schema.sql`, so a migration that changes them must say so itself.
- **Failure is safe.** The migrations, the comparison and the new hash run in one transaction, under the advisory lock. A migration that fails, or leaves the database different from `schema.sql`, rolls back. The container exits, the database is left untouched, and the error names each difference.
- **Released migrations are never edited**, since databases have already run them. A mistake is fixed with the next migration.
- **`pnpm redeploy` migrates.** It runs the migrations a database needs, instead of stopping when the schema differs.
- **Docs describe migrations again.** These were updated with this ADR, along with the README, the website, the web app's version check and code comments:
  - "Changing the schema" in `docs/guide/development.md`;
  - "The database schema" in `docs/guide/running.md`;
  - `docs/processes/deploying-to-ec2.md`;
  - the PRD's technology choices (`docs/product-requirements-document/ai-office.md`);
  - the scorecards PRD's release notes (`docs/product-requirements-document/scorecards.md`).
