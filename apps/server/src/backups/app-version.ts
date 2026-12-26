import { readFile } from "node:fs/promises";

import { z } from "zod";

const packageFile = new URL("../../../../package.json", import.meta.url);

/** The version of AI Office: the root package.json's, as the footer shows. */
export const appVersion = async (): Promise<string> =>
  z
    .object({ version: z.string() })
    .parse(JSON.parse(await readFile(packageFile, "utf8"))).version;
