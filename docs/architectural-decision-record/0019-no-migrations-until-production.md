# No migrations until AI Office is in production

**Supersedes [ADR 0017](0017-schema-changes-ship-with-a-migration-checked-against-schema-sql.md). Superseded by [ADR 0020](0020-migrations-are-back-now-ai-office-is-in-production.md).**

ADR 0017 had each change to `packages/db/schema.sql` ship with a hand-written SQL migration in `packages/db/migrations`, run as the app starts and checked against a fresh build of `schema.sql`. AI Office is not in production yet, and the Owner wants the schema in one place while it still changes from release to release. So **the migrations are removed, and `schema.sql` (generated from `src/schema.ts` and `src/schema-extras.sql`) is the whole schema** again: it is applied to an empty database, a database that already has it is left alone, and a database made from any other version is refused with a `SchemaMismatchError`, to be made again.

## Considered Options

- **Keep the migrations** (ADR 0017): every schema change needs a migration written, kept in a chain and never edited once released, for databases whose data nobody needs to keep yet.
- **Squash the migrations into a new baseline**: still leaves the machinery, and the next change needs a migration again.
- **Remove the migrations; recreate the database after a schema change** (chosen).

## Consequences

- `packages/db/migrations`, `pnpm db:migration` and the comparison of a migrated database with `schema.sql` are gone. A schema change is a change to `src/schema.ts` (or `src/schema-extras.sql`) and `pnpm --filter @ai-office/db db:generate`.
- A database made from a different `schema.sql`, including one whose only change is a comment, must be made again, which deletes its data: `pnpm db:reset` for the development Postgres. `pnpm redeploy` stops before changing anything when the schema differs, and says how.
- When AI Office goes into production, migrations come back, with today's `schema.sql` as their baseline.
