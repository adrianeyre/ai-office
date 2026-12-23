import { githubRepositories, type Database } from "@ai-office/db";
import type { Repository } from "@ai-office/github";
import { sql } from "drizzle-orm";

// Where the repositories GitHub gave when it was last asked for them all
// are saved, so Add a Floor shows them at once: the `github_repositories`
// table, or memory for tests.

/** What is saved of a repository. */
export type SavedRepository = Pick<
  Repository,
  "id" | "fullName" | "defaultBranch" | "private" | "htmlUrl"
>;

export interface RepositoryStore {
  /** Every repository saved, in no order. */
  list(): Promise<SavedRepository[]>;
  /** Saves `repositories`, each id once, in place of those saved before. */
  replace(repositories: readonly SavedRepository[]): Promise<void>;
}

const savedOf = ({
  id,
  fullName,
  defaultBranch,
  private: isPrivate,
  htmlUrl,
}: SavedRepository): SavedRepository => ({
  id,
  fullName,
  defaultBranch,
  private: isPrivate,
  htmlUrl,
});

/** Saves repositories in memory: for tests. */
export function memoryRepositoryStore(): RepositoryStore {
  let saved: SavedRepository[] = [];
  return {
    list: () => Promise.resolve([...saved]),
    replace(repositories) {
      saved = repositories.map(savedOf);
      return Promise.resolve();
    },
  };
}

/** How many rows one INSERT adds: Postgres limits a statement's parameters. */
const rowsPerInsert = 1000;

/** Saves repositories in the `github_repositories` table. */
export function databaseRepositoryStore(db: Database): RepositoryStore {
  return {
    list: () => db.select().from(githubRepositories),

    async replace(repositories) {
      const rows = repositories.map(savedOf);
      await db.transaction(async (tx) => {
        // One replacement at a time; reading goes on meanwhile.
        await tx.execute(
          sql`LOCK TABLE ${githubRepositories} IN SHARE ROW EXCLUSIVE MODE`,
        );
        await tx.delete(githubRepositories);
        for (let start = 0; start < rows.length; start += rowsPerInsert) {
          await tx
            .insert(githubRepositories)
            .values(rows.slice(start, start + rowsPerInsert));
        }
      });
    },
  };
}
