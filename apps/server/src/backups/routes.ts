import { BackupError, type Backups } from "@ai-office/orchestrator";
import {
  backupErrorCodes,
  backupSettingsUpdateSchema,
  type ApiError,
} from "@ai-office/shared";
import type { FastifyInstance, FastifyReply } from "fastify";

import type { ProveOwner } from "../auth/owner-proof.ts";
import { sendInvalidRequest } from "../auth/responses.ts";

// Backups (Backups PRD, FR-267 to FR-276; ADR 0026): their settings, the
// storage's test, Back up now, and the Overview page's reminder. A Backup
// holds the whole database, so changing where they go or what encrypts them
// needs a fresh proof of the Owner: a stolen session cannot send itself one.
//
// No route restores a Backup, on purpose (ADR 0026): `pnpm restore` does,
// at the server's own command line.

const send = (reply: FastifyReply, error: unknown): FastifyReply => {
  if (!(error instanceof BackupError)) {
    throw error;
  }
  return reply
    .code(error.code === backupErrorCodes.running ? 409 : 422)
    .send({ error: error.code, message: error.message } satisfies ApiError);
};

export function registerBackupRoutes(
  app: FastifyInstance,
  options: { readonly backups: Backups; readonly proveOwner: ProveOwner },
): void {
  const { backups, proveOwner } = options;

  app.get("/api/office/backups", { config: { access: "owner" } }, () =>
    backups.overview(),
  );

  app.put(
    "/api/office/backups/settings",
    { config: { access: "owner" } },
    async (request, reply) => {
      const parsed = backupSettingsUpdateSchema.safeParse(request.body);
      if (!parsed.success) {
        return sendInvalidRequest(reply, parsed.error);
      }
      const { currentPassword, code, ...update } = parsed.data;
      const proved = await proveOwner(
        request,
        reply,
        { currentPassword, code },
        { does: "decides where a copy of everything in this Office goes" },
      );
      if (!proved) {
        return reply;
      }
      try {
        return await backups.update(update);
      } catch (error) {
        return send(reply, error);
      }
    },
  );

  app.post(
    "/api/office/backups/test",
    { config: { access: "owner" } },
    async (_request, reply) => {
      try {
        return await backups.testStorage();
      } catch (error) {
        return send(reply, error);
      }
    },
  );

  // Back up now: answered as it starts; the Activity Feed says how it ended.
  app.post(
    "/api/office/backups",
    { config: { access: "owner" } },
    async (_request, reply) => {
      try {
        await backups.backUp();
      } catch (error) {
        return send(reply, error);
      }
      return reply.code(202).send(await backups.overview());
    },
  );

  app.get("/api/office/backups/reminder", { config: { access: "owner" } }, () =>
    backups.reminder(),
  );

  app.post(
    "/api/office/backups/reminder/dismiss",
    { config: { access: "owner" } },
    async () => {
      await backups.dismissReminder();
      return backups.reminder();
    },
  );
}
