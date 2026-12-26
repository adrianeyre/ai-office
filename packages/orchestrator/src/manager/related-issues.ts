import type { BatchStore } from "../batches/store.ts";
import type { GrillingStore } from "../grilling/store.ts";

// The issues made together with one (Duplicate check PRD, FR-314): split
// from one issue, filed from one Spec or Grilling Session, or worked for
// one chat request, Goal or Recurring Goal. They are parts of one thing the
// Owner asked for, so the duplicate check never compares them.

export interface RelatedIssuesOptions {
  readonly batches: Pick<BatchStore, "list" | "plans">;
  readonly grilling: Pick<GrillingStore, "list">;
  /**
   * Further groups of issues made together on the Floor, such as a Joint
   * Batch's; none without it.
   */
  readonly groups?: (
    floorId: string,
  ) => Promise<readonly (readonly number[])[]>;
}

/** How many of a Floor's Batches are looked through, newest first. */
const maxBatches = 500;

/** The issues made together with `issue`, itself left out. */
export async function relatedIssues(
  options: RelatedIssuesOptions,
  floorId: string,
  issue: number,
): Promise<ReadonlySet<number>> {
  const groups: (readonly number[])[] = [
    ...((await options.groups?.(floorId)) ?? []),
  ];

  // One Spec's issues, whichever session filed them: an amended Spec's
  // sessions share its folder.
  const bySource = new Map<string, number[]>();
  for (const { id, spec, issues } of await options.grilling.list(floorId)) {
    const source =
      spec === null ? `session ${String(id)}` : `spec ${spec.slug}`;
    bySource.set(source, [
      ...(bySource.get(source) ?? []),
      ...(issues?.drafts ?? []).flatMap(({ filed }) =>
        filed === null ? [] : [filed.number],
      ),
    ]);
  }
  groups.push(...bySource.values());

  const itsBatches = (await options.batches.list(floorId, maxBatches)).filter(
    ({ issues }) => issues.includes(issue),
  );
  for (const batch of itsBatches) {
    // A Batch of a chat request, a Goal or a Recurring Goal is one thing
    // asked for; one handed over by command is issues the Owner picked.
    if (batch.chatMessageId !== null || batch.scheduled === true) {
      groups.push(batch.issues);
    }
    const splits = new Map<number, number[]>();
    for (const { filed } of await options.batches.plans(batch.id)) {
      for (const { issue: part, replaces } of filed) {
        if (replaces !== null) {
          splits.set(replaces, [...(splits.get(replaces) ?? [replaces]), part]);
        }
      }
    }
    groups.push(...splits.values());
  }

  const related = new Set(
    groups.filter((group) => group.includes(issue)).flat(),
  );
  related.delete(issue);
  return related;
}
