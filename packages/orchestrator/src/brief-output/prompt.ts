import { command } from "../coder/command-text.ts";

// What a prompt says of Brief Output (its PRD, FR-785; ADR 0045): the
// Floor's own commands are given through `brief`, which every sandbox image
// has (docker/brief), and the Agent is told where the whole output is. On a
// Floor where it is off, each line is as it was before there was any.

/** The Floor's own commands, and whether they are given through `brief`. */
export interface FloorCommands {
  readonly setupCommand: string;
  readonly testCommand?: string;
  readonly briefOutput?: boolean;
}

/** `text` as `brief` runs it: whole, as one argument no shell reads. */
export const throughBrief = (text: string): string =>
  `brief -c '${text.trim().replaceAll("'", String.raw`'\''`)}'`;

/**
 * The commands a prompt gives through `brief`, as the sandbox runner looks
 * for them in what the Agent runs; none where Brief Output is off.
 */
export const briefCommands = (floor: FloorCommands): string[] =>
  floor.briefOutput === true
    ? [floor.setupCommand, floor.testCommand ?? ""]
        .map((each) => each.trim())
        .filter((each) => each !== "")
    : [];

/** The command to run the Floor's tests, as a prompt gives it. */
export const testCommandText = (floor: FloorCommands): string => {
  const test = floor.testCommand ?? "";
  return command(floor.briefOutput === true ? throughBrief(test) : test);
};

/** The prompt's line on the setup command, which has run already. */
export const setupLine = (floor: FloorCommands): string => {
  const setup = floor.setupCommand.trim();
  return setup === ""
    ? "- The repository has no setup command."
    : floor.briefOutput === true
      ? `- The setup command has already run. If you need it again:${command(throughBrief(setup))}`
      : `- The setup command has already run:${command(setup)}`;
};

/** What `brief` is; nothing where no command is given through it. */
export const briefLines = (floor: FloorCommands): string[] =>
  briefCommands(floor).length === 0
    ? []
    : [
        "- `brief -c '<command>'` runs a command once, unchanged, and exits as it does. A short output is printed as it is; of a long one you see the start, the end, and each error, failure and warning, and its last line names the file with the whole output. Search that file when you need more, rather than running the command again. You may run any command without `brief`.",
      ];
