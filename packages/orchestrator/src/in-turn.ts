/**
 * Does each piece of work with the same key once the one before it has
 * ended, however it ended, so that two never act on the same Floor at once.
 */
export function createTurns(): <Result>(
  key: string,
  work: () => Promise<Result>,
) => Promise<Result> {
  const turns = new Map<string, Promise<unknown>>();
  return (key, work) => {
    const done = (turns.get(key) ?? Promise.resolve()).then(work);
    const settled = done.catch(() => undefined);
    turns.set(key, settled);
    void settled.then(() => {
      if (turns.get(key) === settled) {
        turns.delete(key);
      }
    });
    return done;
  };
}
