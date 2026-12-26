import { randomUUID } from "node:crypto";

import {
  visualEvidence,
  visualEvidenceImages,
  type Database,
} from "@ai-office/db";
import {
  evidenceMediaTypes,
  evidenceOutcomes,
  evidenceSides,
  evidenceTakers,
  evidenceWidths,
  maxEvidenceImages,
  type EvidenceImage,
  type EvidenceMediaType,
  type EvidenceProblem,
  type VisualEvidence,
} from "@ai-office/shared";
import { and, asc, eq, inArray, lt } from "drizzle-orm";

// Where Visual Evidence lives (Seeing the change PRD, FR-254): the
// `visual_evidence` and `visual_evidence_images` tables, or memory for
// tests. An issue has one set, its latest round of QA's: the next replaces
// it whole, images and all, and a designer's screenshots join it.

/** A screenshot with its bytes. */
export interface StoredEvidenceImage extends EvidenceImage {
  readonly mediaType: EvidenceMediaType;
  readonly content: Buffer;
}

export type NewEvidenceImage = Omit<StoredEvidenceImage, "id">;

/** A round's evidence, to keep. */
export interface NewVisualEvidence extends Omit<
  VisualEvidence,
  "images" | "createdAt"
> {
  readonly floorId: string;
  readonly images: readonly NewEvidenceImage[];
  readonly createdAt: Date;
}

export interface VisualEvidenceStore {
  /** Keeps a round's evidence, in place of any the issue had. */
  replace(evidence: NewVisualEvidence): Promise<void>;
  /**
   * Adds to the issue's evidence what a designer took: each image in place
   * of the one of the same screen, side and width. With none to add to, it
   * is kept as the issue's own.
   */
  add(evidence: NewVisualEvidence): Promise<void>;
  /** The evidence of each of a pull request's issues, by issue. */
  ofPullRequest(
    floorId: string,
    pullRequest: number,
  ): Promise<VisualEvidence[]>;
  /** An issue's screenshots with their bytes, in order. */
  images(floorId: string, issue: number): Promise<StoredEvidenceImage[]>;
  /** One of the Floor's screenshots. */
  image(
    floorId: string,
    id: string,
  ): Promise<Pick<StoredEvidenceImage, "mediaType" | "content"> | undefined>;
  /** Deletes the evidence taken before `before`, with its images. */
  deleteBefore(before: Date): Promise<number>;
}

const sameShot = (
  a: Pick<EvidenceImage, "screen" | "side" | "width">,
  b: Pick<EvidenceImage, "screen" | "side" | "width">,
): boolean => a.screen === b.screen && a.side === b.side && a.width === b.width;

/** `earlier` with `added`, each in place of the shot it retakes. */
const joined = <
  Earlier extends NewEvidenceImage,
  Added extends NewEvidenceImage,
>(
  earlier: readonly Earlier[],
  added: readonly Added[],
): (Earlier | Added)[] =>
  [
    ...earlier.map(
      (image) => added.find((other) => sameShot(image, other)) ?? image,
    ),
    ...added.filter(
      (image) => !earlier.some((other) => sameShot(image, other)),
    ),
  ].slice(0, maxEvidenceImages);

/** A screen a designer has now captured is no longer a problem. */
const stillMissing = (
  earlier: readonly EvidenceProblem[],
  added: NewVisualEvidence,
): EvidenceProblem[] => [
  ...earlier.filter(
    ({ screen }) => !added.images.some((image) => image.screen === screen),
  ),
  ...added.problems,
];

interface Kept extends Omit<NewVisualEvidence, "images"> {
  readonly images: readonly StoredEvidenceImage[];
}

const withoutBytes = (image: StoredEvidenceImage): EvidenceImage => ({
  id: image.id,
  screen: image.screen,
  side: image.side,
  width: image.width,
  sha: image.sha,
  headSha: image.headSha,
  takenBy: image.takenBy,
});

/** Keeps the evidence in memory: for tests. */
export function memoryVisualEvidenceStore(): VisualEvidenceStore {
  let kept: Kept[] = [];
  const of = (floorId: string, issue: number) =>
    kept.find((each) => each.floorId === floorId && each.issue === issue);
  const replace = (evidence: NewVisualEvidence): void => {
    kept = [
      ...kept.filter(
        (each) =>
          each.floorId !== evidence.floorId || each.issue !== evidence.issue,
      ),
      {
        ...evidence,
        images: evidence.images.map((image) => ({
          ...image,
          id: randomUUID(),
        })),
      },
    ];
  };
  return {
    replace(evidence) {
      replace(evidence);
      return Promise.resolve();
    },
    add(evidence) {
      const earlier = of(evidence.floorId, evidence.issue);
      if (earlier === undefined) {
        replace(evidence);
      } else if (evidence.images.length > 0) {
        replace({
          ...earlier,
          outcome: "captured",
          reason: "",
          problems: stillMissing(earlier.problems, evidence),
          images: joined(earlier.images, evidence.images),
        });
      }
      return Promise.resolve();
    },
    ofPullRequest: (floorId, pullRequest) =>
      Promise.resolve(
        kept
          .filter(
            (each) =>
              each.floorId === floorId && each.pullRequest === pullRequest,
          )
          .sort((a, b) => a.issue - b.issue)
          .map((each) => ({
            issue: each.issue,
            pullRequest: each.pullRequest,
            outcome: each.outcome,
            reason: each.reason,
            headSha: each.headSha,
            problems: [...each.problems],
            images: each.images.map(withoutBytes),
            createdAt: each.createdAt.toISOString(),
          })),
      ),
    images: (floorId, issue) =>
      Promise.resolve([...(of(floorId, issue)?.images ?? [])]),
    image: (floorId, id) =>
      Promise.resolve(
        kept
          .filter((each) => each.floorId === floorId)
          .flatMap(({ images }) => images)
          .find((image) => image.id === id),
      ),
    deleteBefore(before) {
      const left = kept.filter(({ createdAt }) => createdAt >= before);
      const deleted = kept.length - left.length;
      kept = left;
      return Promise.resolve(deleted);
    },
  };
}

type ImageRow = Omit<typeof visualEvidenceImages.$inferSelect, "content">;

const oneOf = <Value>(
  values: readonly Value[],
  value: unknown,
  otherwise: Value,
): Value => values.find((each) => each === value) ?? otherwise;

const toImage = (row: ImageRow): EvidenceImage => ({
  id: row.id,
  screen: row.screen,
  side: oneOf(evidenceSides, row.side, "after"),
  width: oneOf(evidenceWidths, row.width, evidenceWidths[0]),
  sha: row.sha,
  headSha: row.headSha,
  takenBy: oneOf(evidenceTakers, row.takenBy, "qa"),
});

/** Every column but the bytes, which listing evidence does not read. */
const imageColumns = {
  id: visualEvidenceImages.id,
  evidenceId: visualEvidenceImages.evidenceId,
  position: visualEvidenceImages.position,
  screen: visualEvidenceImages.screen,
  side: visualEvidenceImages.side,
  width: visualEvidenceImages.width,
  sha: visualEvidenceImages.sha,
  headSha: visualEvidenceImages.headSha,
  takenBy: visualEvidenceImages.takenBy,
  mediaType: visualEvidenceImages.mediaType,
};

/** Keeps the evidence in `visual_evidence` and `visual_evidence_images`. */
export function databaseVisualEvidenceStore(db: Database): VisualEvidenceStore {
  type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
  const theIssue = (floorId: string, issue: number) =>
    and(eq(visualEvidence.floorId, floorId), eq(visualEvidence.issue, issue));
  const insertImages = async (
    tx: Transaction,
    evidenceId: number,
    images: readonly NewEvidenceImage[],
    from = 0,
  ): Promise<void> => {
    // One at a time: a round's images together are tens of megabytes.
    for (const [index, image] of images.entries()) {
      await tx.insert(visualEvidenceImages).values({
        id: randomUUID(),
        evidenceId,
        position: from + index,
        screen: image.screen,
        side: image.side,
        width: image.width,
        sha: image.sha,
        headSha: image.headSha,
        takenBy: image.takenBy,
        mediaType: image.mediaType,
        content: image.content,
      });
    }
  };
  const insert = async (
    tx: Transaction,
    evidence: NewVisualEvidence,
  ): Promise<void> => {
    const { floorId, issue, pullRequest, outcome, reason, headSha } = evidence;
    await tx.delete(visualEvidence).where(theIssue(floorId, issue));
    const [row] = await tx
      .insert(visualEvidence)
      .values({
        floorId,
        issue,
        pullRequest,
        outcome,
        reason,
        headSha,
        problems: evidence.problems,
        createdAt: evidence.createdAt,
      })
      .returning({ id: visualEvidence.id });
    if (row !== undefined) {
      await insertImages(tx, row.id, evidence.images);
    }
  };
  return {
    replace: (evidence) => db.transaction((tx) => insert(tx, evidence)),

    add: (evidence) =>
      db.transaction(async (tx) => {
        const [earlier] = await tx
          .select()
          .from(visualEvidence)
          .where(theIssue(evidence.floorId, evidence.issue))
          .for("update");
        if (earlier === undefined) {
          await insert(tx, evidence);
          return;
        }
        if (evidence.images.length === 0) {
          return;
        }
        const images = await tx
          .select(imageColumns)
          .from(visualEvidenceImages)
          .where(eq(visualEvidenceImages.evidenceId, earlier.id))
          .orderBy(asc(visualEvidenceImages.position));
        const retaken = images.filter((image) =>
          evidence.images.some((other) => sameShot(toImage(image), other)),
        );
        // A retaken shot keeps its place.
        const placed = evidence.images.map((image) => ({
          image,
          at: retaken.find((other) => sameShot(toImage(other), image))
            ?.position,
        }));
        if (retaken.length > 0) {
          await tx.delete(visualEvidenceImages).where(
            inArray(
              visualEvidenceImages.id,
              retaken.map(({ id }) => id),
            ),
          );
        }
        let next = (images.at(-1)?.position ?? -1) + 1;
        let room = maxEvidenceImages - images.length;
        for (const { image, at } of placed) {
          if (at === undefined && room-- <= 0) {
            continue;
          }
          await insertImages(tx, earlier.id, [image], at ?? next++);
        }
        await tx
          .update(visualEvidence)
          .set({
            outcome: "captured",
            reason: "",
            problems: stillMissing(
              earlier.problems as EvidenceProblem[],
              evidence,
            ),
          })
          .where(eq(visualEvidence.id, earlier.id));
      }),

    async ofPullRequest(floorId, pullRequest) {
      const rows = await db
        .select()
        .from(visualEvidence)
        .where(
          and(
            eq(visualEvidence.floorId, floorId),
            eq(visualEvidence.pullRequest, pullRequest),
          ),
        )
        .orderBy(asc(visualEvidence.issue));
      if (rows.length === 0) {
        return [];
      }
      const images = await db
        .select(imageColumns)
        .from(visualEvidenceImages)
        .where(
          inArray(
            visualEvidenceImages.evidenceId,
            rows.map(({ id }) => id),
          ),
        )
        .orderBy(asc(visualEvidenceImages.position));
      return rows.map((row) => ({
        issue: row.issue,
        pullRequest: row.pullRequest,
        outcome: oneOf(evidenceOutcomes, row.outcome, "failed"),
        reason: row.reason,
        headSha: row.headSha,
        problems: row.problems as EvidenceProblem[],
        images: images
          .filter(({ evidenceId }) => evidenceId === row.id)
          .map(toImage),
        createdAt: row.createdAt.toISOString(),
      }));
    },

    async images(floorId, issue) {
      const rows = await db
        .select({ image: visualEvidenceImages })
        .from(visualEvidenceImages)
        .innerJoin(
          visualEvidence,
          eq(visualEvidence.id, visualEvidenceImages.evidenceId),
        )
        .where(theIssue(floorId, issue))
        .orderBy(asc(visualEvidenceImages.position));
      return rows.map(({ image }) => ({
        ...toImage(image),
        mediaType: oneOf(evidenceMediaTypes, image.mediaType, "image/png"),
        content: image.content,
      }));
    },

    async image(floorId, id) {
      const [row] = await db
        .select({
          mediaType: visualEvidenceImages.mediaType,
          content: visualEvidenceImages.content,
        })
        .from(visualEvidenceImages)
        .innerJoin(
          visualEvidence,
          eq(visualEvidence.id, visualEvidenceImages.evidenceId),
        )
        .where(
          and(
            eq(visualEvidence.floorId, floorId),
            eq(visualEvidenceImages.id, id),
          ),
        );
      return row === undefined
        ? undefined
        : {
            mediaType: oneOf(evidenceMediaTypes, row.mediaType, "image/png"),
            content: row.content,
          };
    },

    async deleteBefore(before) {
      const deleted = await db
        .delete(visualEvidence)
        .where(lt(visualEvidence.createdAt, before));
      return deleted.rowCount ?? 0;
    },
  };
}
