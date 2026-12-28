import { z } from "zod";

// Brief Output (its PRD, FR-786; ADR 0045): what it saved a Floor, about.
// Every figure is counted from what the Floor's Agents ran and read.

/** `GET /api/floors/:floorId/brief-output`. */
export const briefOutputTotalsSchema = z.object({
  /** How many long outputs were shortened. */
  shortened: z.number().int().min(0),
  /** About how many tokens Agents were not given, each counted once. */
  tokensSaved: z.number().int().min(0),
  /** How often an Agent opened the file with the whole output. */
  opened: z.number().int().min(0),
  /** How often one ran the Floor's command again without `brief`. */
  runAgain: z.number().int().min(0),
  /** When the first was counted; null before any. */
  since: z.string().nullable(),
});
export type BriefOutputTotals = z.infer<typeof briefOutputTotalsSchema>;

export const noBriefOutputTotals: BriefOutputTotals = {
  shortened: 0,
  tokensSaved: 0,
  opened: 0,
  runAgain: 0,
  since: null,
};
