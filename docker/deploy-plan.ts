// What `pnpm redeploy` (deploy.ts) will do to the database, worked out
// before anything changes: nothing, a fresh schema, or the migrations from
// the database's version to this one's (ADR 0020). It stops only when no
// migration can start from the database's version, which is older than the
// migrations' baseline, saying how to make the database again.
import {
  migrationPath,
  type Migration,
} from "../packages/db/src/migrations.ts";

export type DeployPlan =
  | { readonly action: "create" | "unchanged"; readonly message: string }
  | {
      readonly action: "migrate";
      /** The migrations' file names, in the order the app will run them. */
      readonly migrations: readonly string[];
      readonly message: string;
    }
  | { readonly action: "stop"; readonly message: string };

/** How to make the database again, which deletes its data. */
const recreate = `back it up if you want it, then:
  docker compose stop app
  docker compose exec -T postgres psql --username=ai_office --dbname=ai_office --command 'DROP SCHEMA public CASCADE; CREATE SCHEMA public'
and run pnpm redeploy again. This is needed once: from then on, every schema change is migrated in place.`;

/**
 * The plan for a database whose recorded schema hash is `current`
 * (undefined when it has no schema), deploying the schema `target` with
 * the chain `migrations`.
 */
export function deployPlan(
  current: string | undefined,
  target: string,
  migrations: readonly Migration[],
): DeployPlan {
  if (current === undefined) {
    return {
      action: "create",
      message: "The database is empty: the app will create the schema.",
    };
  }
  if (current === target) {
    return {
      action: "unchanged",
      message: "The schema is unchanged: nothing to migrate.",
    };
  }
  const path = migrationPath(migrations, current, target);
  if (path !== undefined) {
    const names = path.map(({ name }) => name);
    return {
      action: "migrate",
      migrations: names,
      message: `The app will migrate the database as it starts, keeping its data, with: ${names.join(", ")}.`,
    };
  }
  if (!migrations.some(({ to }) => to === current)) {
    return {
      action: "stop",
      message: `The database's schema (${current}) is older than the migrations' baseline (release 2.0.0), so no migration starts from it and the new app would refuse to start. Nothing was changed. To make the database again, which deletes its data, ${recreate}`,
    };
  }
  return {
    action: "stop",
    message: `No chain of migrations leads from the database's schema (${current}) to this version's (${target}), so the new app would refuse to start. Nothing was changed. Add the missing migration (pnpm db:migration <name>) and try again.`,
  };
}
