import {
  campaignGroups,
  campaignPlaces,
  campaigns,
  type Database,
} from "@ai-office/db";
import {
  campaignGroupStatuses,
  campaignStatuses,
  placeStates,
  type CampaignGroupStatus,
  type CampaignInput,
  type CampaignStatus,
  type PlaceState,
} from "@ai-office/shared";
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";

// The Campaigns, their Places and their groups (Migration Campaigns PRD,
// FR-569): the `campaigns`, `campaign_places` and `campaign_groups` tables,
// or memory for tests.

export interface CampaignRecord extends CampaignInput {
  readonly id: number;
  readonly floorId: string;
  readonly status: CampaignStatus;
  /** What it waits for, or why it stopped; empty otherwise. */
  readonly waiting: string;
  /** The groups that failed in a row. */
  readonly failures: number;
  /** The pull request of the sample the Owner merged; null until then. */
  readonly samplePullRequest: number | null;
  readonly createdAt: Date;
}

export interface CampaignGroupRecord {
  readonly campaignId: number;
  readonly number: number;
  /** Its own id, which its issue's text carries. */
  readonly marker: string;
  readonly sample: boolean;
  readonly status: CampaignGroupStatus;
  readonly files: readonly string[];
  readonly issue: number | null;
  readonly url: string | null;
  readonly pullRequest: number | null;
  readonly pullRequestUrl: string | null;
  readonly mergeSha: string | null;
  readonly mergedAt: Date | null;
  readonly reason: string;
  readonly createdAt: Date;
}

export interface CampaignPlaceRecord {
  readonly path: string;
  readonly state: PlaceState;
  readonly groupNumber: number | null;
  /** The order it is taken in. */
  readonly position: number;
}

/** What changes together, all or none. */
export interface CampaignChanges {
  readonly campaign?: Partial<
    Pick<
      CampaignRecord,
      | "instructions"
      | "groupSize"
      | "status"
      | "waiting"
      | "failures"
      | "samplePullRequest"
    >
  >;
  readonly newGroup?: Omit<CampaignGroupRecord, "campaignId">;
  readonly group?: { readonly number: number } & Partial<
    Omit<CampaignGroupRecord, "campaignId" | "number" | "marker" | "sample">
  >;
  /** Places as they now are: added, or in place of what they were. */
  readonly places?: readonly CampaignPlaceRecord[];
}

/** A group with an issue filed, or to be, and not yet settled. */
export const underWay = ({
  status,
}: Pick<CampaignGroupRecord, "status">): boolean =>
  status === "filing" || status === "working" || status === "merged";

export interface CampaignStore {
  create(
    campaign: Omit<
      CampaignRecord,
      "id" | "status" | "waiting" | "failures" | "samplePullRequest"
    >,
    places: readonly string[],
  ): Promise<CampaignRecord>;
  get(floorId: string, id: number): Promise<CampaignRecord | undefined>;
  /** Newest first. */
  list(floorId: string): Promise<CampaignRecord[]>;
  /** In the order they are taken. */
  places(id: number): Promise<CampaignPlaceRecord[]>;
  counts(id: number): Promise<Record<PlaceState, number>>;
  /** In order. */
  groups(id: number): Promise<CampaignGroupRecord[]>;
  save(id: number, changes: CampaignChanges): Promise<void>;
  /** Those with something to do: running, or with a group under way. */
  active(): Promise<CampaignRecord[]>;
  /** The groups whose issue or pull request this is, on a Floor. */
  groupsOf(
    floorId: string,
    of: { readonly issues: readonly number[]; readonly pullRequest: number },
  ): Promise<CampaignGroupRecord[]>;
}

const noPlaces = (): Record<PlaceState, number> => ({
  left: 0,
  under_way: 0,
  done: 0,
  left_out: 0,
  still_matches: 0,
});

/** Keeps them in memory: for tests. */
export function memoryCampaignStore(): CampaignStore {
  let all: CampaignRecord[] = [];
  let groups: CampaignGroupRecord[] = [];
  const places = new Map<number, Map<string, CampaignPlaceRecord>>();
  const placesOf = (id: number) =>
    [...(places.get(id)?.values() ?? [])].sort(
      (a, b) => a.position - b.position,
    );
  return {
    create(campaign, paths) {
      const record: CampaignRecord = {
        ...campaign,
        id: all.length + 1,
        status: "confirming",
        waiting: "",
        failures: 0,
        samplePullRequest: null,
      };
      all.push(record);
      places.set(
        record.id,
        new Map(
          paths.map((path, position) => [
            path,
            { path, state: "left", groupNumber: null, position },
          ]),
        ),
      );
      return Promise.resolve(record);
    },
    get: (floorId, id) =>
      Promise.resolve(
        all.find((each) => each.floorId === floorId && each.id === id),
      ),
    list: (floorId) =>
      Promise.resolve(all.filter((each) => each.floorId === floorId).reverse()),
    places: (id) => Promise.resolve(placesOf(id)),
    counts(id) {
      const counts = noPlaces();
      for (const { state } of placesOf(id)) {
        counts[state] += 1;
      }
      return Promise.resolve(counts);
    },
    groups: (id) =>
      Promise.resolve(groups.filter(({ campaignId }) => campaignId === id)),
    save(id, { campaign, newGroup, group, places: changed = [] }) {
      all = all.map((each) =>
        each.id === id ? { ...each, ...campaign } : each,
      );
      if (newGroup !== undefined) {
        if (groups.some((each) => each.campaignId === id && underWay(each))) {
          return Promise.reject(new Error("A group is under way already."));
        }
        groups.push({ ...newGroup, campaignId: id });
      }
      if (group !== undefined) {
        groups = groups.map((each) =>
          each.campaignId === id && each.number === group.number
            ? { ...each, ...group }
            : each,
        );
      }
      for (const place of changed) {
        places.get(id)?.set(place.path, place);
      }
      return Promise.resolve();
    },
    active: () =>
      Promise.resolve(
        all.filter(
          ({ id, status }) =>
            status === "running" ||
            groups.some((each) => each.campaignId === id && underWay(each)),
        ),
      ),
    groupsOf(floorId, { issues, pullRequest }) {
      const ids = all.flatMap((each) =>
        each.floorId === floorId ? [each.id] : [],
      );
      return Promise.resolve(
        groups.filter(
          (each) =>
            ids.includes(each.campaignId) &&
            (each.pullRequest === pullRequest ||
              (each.issue !== null && issues.includes(each.issue))),
        ),
      );
    },
  };
}

const oneOf = <Value extends string>(
  values: readonly Value[],
  text: string,
): Value => {
  const value = values.find((each) => each === text);
  if (value === undefined) {
    throw new Error(`Unknown state "${text}" of a Campaign.`);
  }
  return value;
};
const campaignOf = (row: typeof campaigns.$inferSelect): CampaignRecord => ({
  ...row,
  status: oneOf(campaignStatuses, row.status),
});
const groupOf = (
  row: typeof campaignGroups.$inferSelect,
): CampaignGroupRecord => ({
  ...row,
  status: oneOf(campaignGroupStatuses, row.status),
});

/** Keeps them in the database. */
export function databaseCampaignStore(db: Database): CampaignStore {
  const writePlaces = async (
    on: Pick<Database, "insert">,
    campaignId: number,
    places: readonly CampaignPlaceRecord[],
  ): Promise<void> => {
    for (let at = 0; at < places.length; at += 1000) {
      await on
        .insert(campaignPlaces)
        .values(
          places
            .slice(at, at + 1000)
            .map((place) => ({ ...place, campaignId })),
        )
        .onConflictDoUpdate({
          target: [campaignPlaces.campaignId, campaignPlaces.path],
          set: {
            state: sql`excluded.state`,
            groupNumber: sql`excluded.group_number`,
            position: sql`excluded.position`,
          },
        });
    }
  };
  return {
    create: (campaign, paths) =>
      db.transaction(async (tx) => {
        const [row] = await tx
          .insert(campaigns)
          .values({
            ...campaign,
            globs: [...campaign.globs],
            status: "confirming",
          })
          .returning();
        if (row === undefined) {
          throw new Error("The Campaign was not kept.");
        }
        await writePlaces(
          tx,
          row.id,
          paths.map((path, position) => ({
            path,
            state: "left",
            groupNumber: null,
            position,
          })),
        );
        return campaignOf(row);
      }),
    async get(floorId, id) {
      const [row] = await db
        .select()
        .from(campaigns)
        .where(and(eq(campaigns.floorId, floorId), eq(campaigns.id, id)));
      return row === undefined ? undefined : campaignOf(row);
    },
    async list(floorId) {
      const rows = await db
        .select()
        .from(campaigns)
        .where(eq(campaigns.floorId, floorId))
        .orderBy(desc(campaigns.id));
      return rows.map(campaignOf);
    },
    async places(id) {
      const rows = await db
        .select()
        .from(campaignPlaces)
        .where(eq(campaignPlaces.campaignId, id))
        .orderBy(asc(campaignPlaces.position), asc(campaignPlaces.path));
      return rows.map(({ path, state, groupNumber, position }) => ({
        path,
        state: oneOf(placeStates, state),
        groupNumber,
        position,
      }));
    },
    async counts(id) {
      const rows = await db
        .select({
          state: campaignPlaces.state,
          count: sql<number>`count(*)::int`,
        })
        .from(campaignPlaces)
        .where(eq(campaignPlaces.campaignId, id))
        .groupBy(campaignPlaces.state);
      return {
        ...noPlaces(),
        ...Object.fromEntries(rows.map(({ state, count }) => [state, count])),
      };
    },
    async groups(id) {
      const rows = await db
        .select()
        .from(campaignGroups)
        .where(eq(campaignGroups.campaignId, id))
        .orderBy(asc(campaignGroups.number));
      return rows.map(groupOf);
    },
    save: (id, { campaign, newGroup, group, places = [] }) =>
      db.transaction(async (tx) => {
        if (campaign !== undefined && Object.keys(campaign).length > 0) {
          await tx.update(campaigns).set(campaign).where(eq(campaigns.id, id));
        }
        if (newGroup !== undefined) {
          await tx.insert(campaignGroups).values({
            ...newGroup,
            files: [...newGroup.files],
            campaignId: id,
          });
        }
        if (group !== undefined) {
          const { number, files, ...changes } = group;
          await tx
            .update(campaignGroups)
            .set({
              ...changes,
              ...(files === undefined ? {} : { files: [...files] }),
            })
            .where(
              and(
                eq(campaignGroups.campaignId, id),
                eq(campaignGroups.number, number),
              ),
            );
        }
        await writePlaces(tx, id, places);
      }),
    async active() {
      const rows = await db
        .select()
        .from(campaigns)
        .where(
          or(
            eq(campaigns.status, "running"),
            inArray(
              campaigns.id,
              db
                .select({ id: campaignGroups.campaignId })
                .from(campaignGroups)
                .where(
                  inArray(campaignGroups.status, [
                    "filing",
                    "working",
                    "merged",
                  ]),
                ),
            ),
          ),
        )
        .orderBy(asc(campaigns.id));
      return rows.map(campaignOf);
    },
    async groupsOf(floorId, { issues, pullRequest }) {
      const rows = await db
        .select({ group: campaignGroups })
        .from(campaignGroups)
        .innerJoin(campaigns, eq(campaigns.id, campaignGroups.campaignId))
        .where(
          and(
            eq(campaigns.floorId, floorId),
            or(
              eq(campaignGroups.pullRequest, pullRequest),
              inArray(campaignGroups.issue, [...issues]),
            ),
          ),
        );
      return rows.map(({ group }) => groupOf(group));
    },
  };
}
