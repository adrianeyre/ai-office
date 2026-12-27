import { serviceTokens, type Database } from "@ai-office/db";
import { hiddenChange, type EventBus } from "@ai-office/events";
import {
  floorErrorCodes,
  serviceTokenErrorCodes,
  type FloorService,
  type ServiceTokenErrorCode,
} from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";
import { and, eq } from "drizzle-orm";

import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";

// The tokens of the services a Floor is connected to: Sentry (Production
// Watch PRD, FR-449) and Unleash (Staged Rollouts PRD, FR-506). Each is
// sealed with ENCRYPTION_KEY for its Floor, service and address. No route
// gives one back, no Agent or sandbox is given one, and it is never sent
// to another address than the one it was given for: with a new address,
// the Owner gives the token again.

/** One token, sealed. */
export interface ServiceTokenRecord {
  /** What it is sealed for (`serviceTokenId`). */
  readonly id: string;
  readonly floorId: string;
  readonly service: FloorService;
  readonly address: string;
  readonly value: string;
  readonly updatedAt: Date;
}

export interface ServiceTokenStore {
  get(
    floorId: string,
    service: FloorService,
  ): Promise<ServiceTokenRecord | undefined>;
  set(record: ServiceTokenRecord): Promise<void>;
  /** Forgets one; false when there was none. */
  remove(floorId: string, service: FloorService): Promise<boolean>;
}

/** Keeps them in memory: for tests. */
export function memoryServiceTokenStore(): ServiceTokenStore {
  const records = new Map<string, ServiceTokenRecord>();
  return {
    get: (floorId, service) =>
      Promise.resolve(records.get(`${floorId}\n${service}`)),
    set(record) {
      records.set(`${record.floorId}\n${record.service}`, record);
      return Promise.resolve();
    },
    remove: (floorId, service) =>
      Promise.resolve(records.delete(`${floorId}\n${service}`)),
  };
}

/** Keeps them in the database. */
export function databaseServiceTokenStore(db: Database): ServiceTokenStore {
  const is = (floorId: string, service: FloorService) =>
    and(eq(serviceTokens.floorId, floorId), eq(serviceTokens.service, service));
  return {
    async get(floorId, service) {
      const [row] = await db
        .select()
        .from(serviceTokens)
        .where(is(floorId, service));
      return row === undefined ? undefined : { ...row, service };
    },
    async set(record) {
      const { id, address, value, updatedAt } = record;
      await db
        .insert(serviceTokens)
        .values(record)
        .onConflictDoUpdate({
          target: [serviceTokens.floorId, serviceTokens.service],
          set: { id, address, value, updatedAt },
        });
    },
    async remove(floorId, service) {
      return (
        (
          await db
            .delete(serviceTokens)
            .where(is(floorId, service))
            .returning({ floorId: serviceTokens.floorId })
        ).length > 0
      );
    },
  };
}

export class ServiceTokenError extends Error {
  readonly code: ServiceTokenErrorCode;

  constructor(code: ServiceTokenErrorCode, message: string) {
    super(message);
    this.name = "ServiceTokenError";
    this.code = code;
  }
}

export interface ServiceTokens {
  /** Whether there is one for the address the Floor has now. */
  has(floorId: string, service: FloorService): Promise<boolean>;
  /** Keeps the Owner's token for the address the Floor has now. */
  set(floorId: string, service: FloorService, token: string): Promise<void>;
  remove(floorId: string, service: FloorService): Promise<void>;
  /**
   * The token, opened, for AI Office's own requests to `address` only:
   * undefined when there is none, or it was given for another address.
   */
  value(
    floorId: string,
    service: FloorService,
    address: string,
  ): Promise<string | undefined>;
}

export interface ServiceTokensOptions {
  readonly store: ServiceTokenStore;
  readonly floors: Pick<FloorStore, "get">;
  readonly encryptor: Encryptor;
  readonly events: EventBus;
  /** Each token given or opened, for the redactor. */
  readonly onSecret?: (value: string) => void;
  /** One no configured key opens: the Owner gives it again. */
  readonly onUnreadable?: (
    token: { readonly floorId: string; readonly service: FloorService },
    error: unknown,
  ) => void;
  readonly now?: () => Date;
}

const names: Readonly<Record<FloorService, string>> = {
  sentry: "Sentry",
  unleash: "Unleash",
};

const addressOf = (
  floor: FloorRecord,
  service: FloorService,
): string | undefined =>
  (service === "sentry" ? floor.productionWatch : floor.stagedRollouts)
    ?.address;

const serviceTokenId = (
  floorId: string,
  service: FloorService,
  address: string,
): string => JSON.stringify([floorId, service, address]);

/** The context one is sealed with: it opens nowhere else. */
export const serviceTokenContext = (id: string): string =>
  `service_tokens.value:${id}`;

export function createServiceTokens(
  options: ServiceTokensOptions,
): ServiceTokens {
  const { store, floors, encryptor, events } = options;
  const now = options.now ?? (() => new Date());

  const floorOf = async (floorId: string): Promise<FloorRecord> => {
    const floor = await floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    return floor;
  };
  const changed = async (floorId: string, service: FloorService) => {
    const key = `serviceTokens.${service}`;
    await events.publish({
      type: "config.changed",
      version: 1,
      scope: "floor",
      floorId,
      keys: [key],
      changes: [hiddenChange(key)],
    });
  };
  const value: ServiceTokens["value"] = async (floorId, service, address) => {
    const record = await store.get(floorId, service);
    if (record?.address !== address) {
      return undefined;
    }
    try {
      const token = encryptor.decrypt(
        record.value,
        serviceTokenContext(serviceTokenId(floorId, service, address)),
      );
      options.onSecret?.(token);
      return token;
    } catch (error) {
      options.onUnreadable?.({ floorId, service }, error);
      return undefined;
    }
  };

  return {
    async has(floorId, service) {
      const address = addressOf(await floorOf(floorId), service);
      return (
        address !== undefined &&
        (await value(floorId, service, address)) !== undefined
      );
    },
    async set(floorId, service, token) {
      const floor = await floorOf(floorId);
      if (floor.archivedAt !== null) {
        throw new FloorError(
          floorErrorCodes.floorArchived,
          `${floor.name} is archived, so it is given no token.`,
        );
      }
      const address = addressOf(floor, service);
      if (address === undefined) {
        throw new ServiceTokenError(
          serviceTokenErrorCodes.notConfigured,
          `Save which ${names[service]} ${floor.name} uses first: its token is kept for that address alone.`,
        );
      }
      options.onSecret?.(token);
      const id = serviceTokenId(floorId, service, address);
      await store.set({
        id,
        floorId,
        service,
        address,
        value: encryptor.encrypt(token, serviceTokenContext(id)),
        updatedAt: now(),
      });
      await changed(floorId, service);
    },
    async remove(floorId, service) {
      await floorOf(floorId);
      if (!(await store.remove(floorId, service))) {
        throw new ServiceTokenError(
          serviceTokenErrorCodes.notFound,
          `The Floor has no token for ${names[service]}.`,
        );
      }
      await changed(floorId, service);
    },
    value,
  };
}
