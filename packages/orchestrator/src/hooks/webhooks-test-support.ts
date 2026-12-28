import { createHmac } from "node:crypto";

import {
  createEventBus,
  memoryEventStore,
  type OfficeEvent,
} from "@ai-office/events";
import { createFakeGitHub } from "@ai-office/github/testing";
import {
  createRedactor,
  hookInputSchema,
  type HookInputRequest,
  type SkillFile,
} from "@ai-office/shared";
import { encryptorFromKey } from "@ai-office/shared/crypto";

import { createFloors } from "../floors/floors.ts";
import type { ModelRequest } from "../models/client.ts";
import { createNotices } from "../notices/notices.ts";
import type { PaidFeatureRefusal } from "../paid-features/paid-features.ts";
import { createFloorSkills } from "../skills/floor.ts";
import { skillDigest } from "../skills/skills.ts";
import type { OfficeStores } from "../stores.ts";
import { createHooksAdmin } from "./admin.ts";
import { createHookRunner } from "./runner.ts";
import { createHookWebhooks } from "./webhooks.ts";

// Test-only support for Hooks a webhook starts (Webhook Hooks PRD): the
// Hooks admin, the runner and the webhooks as the server puts them together.

export const floorId = "web-shop";
export const secret = "fake-webhook-hook-secret-0123456789";
const files: SkillFile[] = [
  {
    path: "SKILL.md",
    content:
      "---\nname: explain-failure\ndescription: Explains why a job failed.\n---\n\nSay why the job failed.\n",
  },
];

/** A Floor with one Skill and a Hook runner, whose Model is a stand-in. */
export async function setUp(stores: OfficeStores) {
  const clock = { now: new Date("2026-12-28T10:00:00.000Z") };
  const now = () => clock.now;
  const bus = createEventBus({ store: memoryEventStore(), now });
  const github = createFakeGitHub();
  github.installRepository("adrianeyre/web-shop");
  const floors = createFloors({
    store: stores.floors,
    github,
    events: bus,
    now,
  });
  await floors.add("adrianeyre/web-shop");
  await stores.skills.add({
    id: "skill-1",
    name: "explain-failure",
    description: "Explains why a job failed.",
    source: "editor",
    origin: null,
    files,
    digest: skillDigest(files),
    enabled: true,
    reviewedAt: now(),
    createdAt: now(),
    updatedAt: now(),
  });
  const skills = createFloorSkills({
    floors: stores.floors,
    library: stores.skills,
    roles: stores.roles,
    toggles: stores.floorSkills,
    events: bus,
    reviews: stores.repositorySkillReviews,
    github,
    now,
  });
  const notices = createNotices({ store: stores.notices, events: bus, now });
  const redactor = createRedactor();
  const calls: ModelRequest[] = [];
  const state = {
    on: true,
    refusal: undefined as PaidFeatureRefusal | undefined,
    answer: "The disk was full.",
    fail: false,
    opensAt: undefined as Date | undefined,
  };
  const errors: unknown[] = [];
  const paidFeatures = {
    isOn: () => Promise.resolve(state.on),
    refusal: () =>
      Promise.resolve(
        state.on
          ? state.refusal
          : { reason: "off" as const, message: "Webhook Hooks is off." },
      ),
  };
  const runner = createHookRunner({
    floors: stores.floors,
    agents: stores.agents,
    roles: stores.roles,
    store: stores.hooks,
    events: bus,
    github,
    skills,
    models: {
      complete(request) {
        calls.push(request);
        return state.fail
          ? Promise.reject(new Error("The Model is away."))
          : Promise.resolve({ text: state.answer, stopReason: "end_turn" });
      },
      stream: () => Promise.reject(new Error("Hooks do not stream.")),
    },
    notices,
    redactor,
    paidFeatures,
    publicUrl: "https://office.example",
    heldUntil: () => Promise.resolve(state.opensAt),
    now,
    pushPollMs: 0,
    onError: (error) => errors.push(error),
  });
  const webhooks = createHookWebhooks({
    store: stores.hooks,
    floors: stores.floors,
    encryptor: encryptorFromKey(Buffer.alloc(32, 7)),
    runner,
    paidFeatures,
    redactor,
    publicUrl: "https://office.example/",
    now,
    onError: (error) => errors.push(error),
  });
  const admin = createHooksAdmin({
    floors: stores.floors,
    agents: stores.agents,
    roles: stores.roles,
    store: stores.hooks,
    skills,
    runner,
    webhooks,
    events: bus,
    now,
  });
  const published: OfficeEvent[] = [];
  bus.subscribe(({ event }) => {
    published.push(event);
  });
  const input = (changes: Partial<HookInputRequest> = {}) =>
    hookInputSchema.parse({
      name: "Nightly job",
      trigger: "webhook",
      role: "reviewer",
      skillName: "explain-failure",
      ...changes,
    });
  const addHook = async (changes: Partial<HookInputRequest> = {}) => {
    const hook = (await admin.create(floorId, input(changes))).hooks.at(-1);
    if (hook === undefined) {
      throw new Error("The Hook was not added.");
    }
    const saved = await admin.setWebhook(floorId, hook.id, {
      header: "x-signature-256",
      secret: { from: "owner", value: secret },
    });
    const url =
      saved.hooks.hooks.find(({ id }) => id === hook.id)?.webhook?.url ?? "";
    return { id: hook.id, url, address: url.split("/").at(-1) ?? "" };
  };
  /** Posts `body`, signed unless `signature` says otherwise. */
  const post = async (
    address: string,
    body: string | Buffer,
    signature?: string | null,
  ) => {
    const bytes = Buffer.from(body);
    const given =
      signature === undefined
        ? createHmac("sha256", secret).update(bytes).digest("hex")
        : (signature ?? undefined);
    const outcome = await webhooks.receive({
      address,
      header: (name) => (name === "x-signature-256" ? given : undefined),
      body: bytes,
    });
    await runner.idle();
    return outcome.status;
  };
  return {
    stores,
    clock,
    runner,
    webhooks,
    admin,
    notices,
    calls,
    state,
    errors,
    published,
    redactor,
    input,
    addHook,
    post,
    card: async (id: number) =>
      (await admin.list(floorId)).hooks.find((hook) => hook.id === id),
    advance: (minutes: number): void => {
      clock.now = new Date(clock.now.getTime() + minutes * 60_000);
    },
  };
}

export type Setup = Awaited<ReturnType<typeof setUp>>;
