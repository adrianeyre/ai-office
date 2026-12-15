import { randomUUID } from "node:crypto";

import { hiddenChange, settingChange, type EventBus } from "@ai-office/events";
import {
  floorErrorCodes,
  floorSecretErrorCodes,
  floorSecretStages,
  floorSecretValueContext,
  type FloorSecret,
  type FloorSecretCreate,
  type FloorSecretErrorCode,
  type FloorSecretStage,
  type FloorSecretUpdate,
} from "@ai-office/shared";
import type { Encryptor } from "@ai-office/shared/crypto";

import { FloorError } from "../floors/errors.ts";
import type { FloorRecord, FloorStore } from "../floors/store.ts";
import {
  isReservedEnvironmentName,
  looksLikeAiProviderCredential,
  type FloorSecretValue,
} from "../sandbox/environment.ts";
import type { FloorSecretRecord, FloorSecretStore } from "./store.ts";

// Floor Secrets (Steering work in flight PRD, FR-190 to FR-192, FR-195;
// ADR 0023): named values the Owner gives a Floor, added, changed and
// deleted only by the Owner in Floor settings and their API. Each value is
// sealed with ENCRYPTION_KEY for its own row and never given back: the
// Owner sees names and Stages only. Sandboxes at a ticked Stage get the
// values (`values`, `floorSecretEnvironment`), as AI Office's own code
// reads them, never through a route. Each change is a `config.changed`
// event with the secret's name and Stages, never its value.

export class FloorSecretError extends Error {
  readonly code: FloorSecretErrorCode;

  constructor(code: FloorSecretErrorCode, message: string) {
    super(message);
    this.name = "FloorSecretError";
    this.code = code;
  }
}

/** A Floor Secret, opened, and the Floor it belongs to. */
export interface FloorSecretValueOnFloor extends FloorSecretValue {
  readonly floorId: string;
}

export interface FloorSecrets {
  /** A Floor's secrets, by name: their names and Stages, never values. */
  list(floorId: string): Promise<FloorSecret[]>;
  /**
   * Adds a secret to a Floor. Refused for a name AI Office sets in
   * sandboxes itself, a name the Floor has already, or a value shaped like
   * an AI Provider's credential.
   */
  add(floorId: string, request: FloorSecretCreate): Promise<FloorSecret>;
  /** Gives a secret a new value, new Stages, or both. */
  update(
    floorId: string,
    name: string,
    update: FloorSecretUpdate,
  ): Promise<FloorSecret>;
  /** Deletes a secret for good. */
  remove(floorId: string, name: string): Promise<void>;
  /**
   * A Floor's secrets, opened: for AI Office's own use only (its
   * sandboxes, and keeping the values out of what it pushes and shows),
   * never for a route. One no configured key opens is left out.
   */
  values(floorId: string): Promise<FloorSecretValue[]>;
  /** Every Floor's secrets, opened, as `values` gives each Floor's. */
  allValues(): Promise<FloorSecretValueOnFloor[]>;
}

export interface FloorSecretsOptions {
  readonly store: FloorSecretStore;
  /** The Floors, so a secret is only ever added to one that exists. */
  readonly floors: FloorStore;
  readonly encryptor: Encryptor;
  readonly events: EventBus;
  /** Each value added or opened, for the redactor. */
  readonly onSecret?: (value: string) => void;
  /** A secret whose value no configured key opens: it is not used. */
  readonly onUnreadable?: (
    secret: { readonly floorId: string; readonly name: string },
    error: unknown,
  ) => void;
  readonly now?: () => Date;
  readonly newId?: () => string;
}

const view = (record: FloorSecretRecord): FloorSecret => ({
  name: record.name,
  stages: [...record.stages],
  createdAt: record.createdAt.toISOString(),
  updatedAt: record.updatedAt.toISOString(),
});

/** Each Stage once, in order. */
const inOrder = (stages: readonly FloorSecretStage[]): FloorSecretStage[] =>
  floorSecretStages.filter((stage) => stages.includes(stage));

const sameStages = (
  a: readonly FloorSecretStage[],
  b: readonly FloorSecretStage[],
): boolean => a.length === b.length && a.every((stage) => b.includes(stage));

const notFound = (name: string) =>
  new FloorSecretError(
    floorSecretErrorCodes.notFound,
    `The Floor has no secret named ${name}.`,
  );

/** Refuses a value no sandbox may hold. */
const checkValue = (value: string): void => {
  if (looksLikeAiProviderCredential(value)) {
    throw new FloorSecretError(
      floorSecretErrorCodes.valueRefused,
      "That value looks like an AI Provider's key or token, which a sandbox never holds: Agents reach Models through the AI Gateway.",
    );
  }
};

export function createFloorSecrets(options: FloorSecretsOptions): FloorSecrets {
  const { store, encryptor, events } = options;
  const now = options.now ?? (() => new Date());
  const newId = options.newId ?? randomUUID;
  const seal = (id: string, value: string): string =>
    encryptor.encrypt(value, floorSecretValueContext(id));

  const requireFloor = async (floorId: string): Promise<FloorRecord> => {
    const floor = await options.floors.get(floorId);
    if (floor === undefined) {
      throw new FloorError(
        floorErrorCodes.floorNotFound,
        `There is no Floor "${floorId}".`,
      );
    }
    return floor;
  };

  /** A Floor in use: an archived one's secrets can only be deleted. */
  const changeable = async (floorId: string): Promise<void> => {
    const floor = await requireFloor(floorId);
    if (floor.archivedAt !== null) {
      throw new FloorError(
        floorErrorCodes.floorArchived,
        `${floor.name} is archived, so its secrets are not added or changed; they can still be deleted.`,
      );
    }
  };

  /** Which settings changed, with the secret's name and Stages. */
  const changed = (
    floorId: string,
    keys: readonly string[],
    floorSecret: {
      readonly name: string;
      readonly stages: readonly FloorSecretStage[];
      readonly change: "added" | "changed" | "deleted";
    },
    stagesBefore?: readonly FloorSecretStage[],
  ) =>
    events.publish({
      type: "config.changed",
      version: 1,
      scope: "floor",
      floorId,
      keys: [...keys],
      // Each key's change (FR-178, FR-195): the value always hidden, the
      // Stages from before to after.
      changes: keys.map((key) =>
        key.endsWith(".stages")
          ? settingChange(key, stagesBefore ?? null, floorSecret.stages)
          : hiddenChange(key),
      ),
      floorSecret: { ...floorSecret, stages: [...floorSecret.stages] },
    });

  const opened = (record: FloorSecretRecord): FloorSecretValue | undefined => {
    try {
      const value = encryptor.decrypt(
        record.value,
        floorSecretValueContext(record.id),
      );
      options.onSecret?.(value);
      return { name: record.name, value, stages: [...record.stages] };
    } catch (error) {
      options.onUnreadable?.(
        { floorId: record.floorId, name: record.name },
        error,
      );
      return undefined;
    }
  };

  return {
    async list(floorId) {
      await requireFloor(floorId);
      return (await store.list(floorId)).map(view);
    },

    async add(floorId, request) {
      await changeable(floorId);
      if (isReservedEnvironmentName(request.name)) {
        throw new FloorSecretError(
          floorSecretErrorCodes.nameReserved,
          `AI Office sets ${request.name} in sandboxes itself: give the secret another name.`,
        );
      }
      checkValue(request.value);
      options.onSecret?.(request.value);
      const id = newId();
      const at = now();
      const record: FloorSecretRecord = {
        id,
        floorId,
        name: request.name,
        value: seal(id, request.value),
        stages: inOrder(request.stages),
        createdAt: at,
        updatedAt: at,
      };
      if ((await store.add(record)) === "name_taken") {
        throw new FloorSecretError(
          floorSecretErrorCodes.nameTaken,
          `The Floor has a secret named ${request.name} already.`,
        );
      }
      await changed(floorId, [`secrets.${record.name}`], {
        name: record.name,
        stages: record.stages,
        change: "added",
      });
      return view(record);
    },

    async update(floorId, name, update) {
      await changeable(floorId);
      const kept = (await store.list(floorId)).find(
        (record) => record.name === name,
      );
      if (kept === undefined) {
        throw notFound(name);
      }
      if (update.value !== undefined) {
        checkValue(update.value);
        options.onSecret?.(update.value);
      }
      const stages =
        update.stages === undefined || sameStages(update.stages, kept.stages)
          ? undefined
          : inOrder(update.stages);
      const restaged = stages !== undefined;
      if (update.value === undefined && !restaged) {
        return view(kept);
      }
      const updated = await store.update(floorId, name, {
        ...(update.value === undefined
          ? {}
          : { value: seal(kept.id, update.value) }),
        ...(stages === undefined ? {} : { stages }),
        updatedAt: now(),
      });
      if (updated === undefined) {
        throw notFound(name);
      }
      await changed(
        floorId,
        [
          ...(update.value === undefined ? [] : [`secrets.${name}.value`]),
          ...(restaged ? [`secrets.${name}.stages`] : []),
        ],
        { name, stages: updated.stages, change: "changed" },
        kept.stages,
      );
      return view(updated);
    },

    async remove(floorId, name) {
      await requireFloor(floorId);
      const removed = await store.remove(floorId, name);
      if (removed === undefined) {
        throw notFound(name);
      }
      await changed(floorId, [`secrets.${name}`], {
        name,
        stages: removed.stages,
        change: "deleted",
      });
    },

    async values(floorId) {
      return (await store.list(floorId)).flatMap((record) => {
        const value = opened(record);
        return value === undefined ? [] : [value];
      });
    },

    async allValues() {
      return (await store.listAll()).flatMap((record) => {
        const value = opened(record);
        return value === undefined
          ? []
          : [{ ...value, floorId: record.floorId }];
      });
    },
  };
}
