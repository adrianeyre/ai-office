// `pnpm measure:output`: how much of what coders are sent is what commands
// printed (Brief Output PRD, FR-776), for the Owner to decide on (FR-777).
// It only reads the database, calls no Model, keeps nothing, and prints
// figures alone. Under docker compose: `docker compose run --rm app pnpm
// measure:output`.
import { connect } from "@ai-office/db";
import { createEncryptor } from "@ai-office/shared/crypto";

import { loadConfig } from "../config.ts";
import { measureCommandOutput, report } from "./measure.ts";

if (process.argv.length > 2) {
  console.error("Usage: pnpm measure:output");
  process.exit(2);
}
const config = loadConfig(process.env);
const database = connect(config.databaseUrl);
try {
  console.log(
    report(
      await measureCommandOutput(
        database.db,
        createEncryptor(config.encryptionKeyring),
      ),
    ),
  );
} catch (error) {
  // A database's own words may hold its address or a query's values.
  const code = (error as { cause?: { code?: unknown } }).cause?.code;
  console.error(
    `It could not be measured${typeof code === "string" ? ` (${code})` : ""}. Check that the database runs and that ENCRYPTION_KEY is the one AI Office runs with.`,
  );
  process.exitCode = 1;
} finally {
  await database.close();
}
