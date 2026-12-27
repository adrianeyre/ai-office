import type { WorkQueue } from "../work/queue.ts";
import type { WorkQueueStore } from "../work/store.ts";
import type { Lease } from "./runners.ts";

/**
 * Stops the work a lease was for and puts it back in the queue (FR-580), as
 * the watchdog does. Resolves once the work is told to stop, from when it
 * can only end by going back; not once it has, as that waits for its sandbox
 * to end, which waits for this.
 */
export const requeueLeasedWork =
  (options: {
    readonly store: Pick<WorkQueueStore, "active">;
    readonly queue: () => Pick<WorkQueue, "interrupt">;
    readonly onError: (error: unknown) => void;
  }) =>
  async ({ floorId, issue, agentId }: Lease): Promise<void> => {
    const work = (await options.store.active()).find(
      (item) =>
        item.status === "running" &&
        item.floorId === floorId &&
        item.issue === issue &&
        item.agentId === agentId,
    );
    if (work !== undefined) {
      options
        .queue()
        .interrupt(work.id, { requeue: true })
        .catch(options.onError);
    }
  };
