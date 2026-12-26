import type { GitHubApp } from "@ai-office/github";
import type { JointRead, Redactor } from "@ai-office/shared";

import type { FloorRecord } from "../floors/store.ts";
import type { MentionedFile } from "../manager/repository-files.ts";
import { namedFloor } from "./plan.ts";

// What a Manager reads while it plans or checks a Joint Batch (its PRD,
// FR-325): the paths and files of the Floors the Owner named, at their
// default branches, through the GitHub App. Each tool takes a Floor's name,
// and plain code refuses any other: the Floors are fixed when the Goal is
// typed, whatever a repository or a model says. Nothing is written.

/** The most paths a listing gives. */
const maxListed = 1000;
/** The most characters one round of reads answers, together. */
const maxReadCharacters = 200_000;

export interface JointReaderOptions {
  readonly github: Pick<GitHubApp, "repository">;
  readonly files: {
    read(
      floor: Pick<FloorRecord, "id" | "repository" | "defaultBranch">,
      paths: readonly string[],
    ): Promise<MentionedFile[]>;
  };
  readonly redactor: Redactor;
}

/** Text that cannot close (or open) the `<repository>` quote it is put in. */
const quoted = (text: string): string =>
  text.replaceAll(/<(\/?)repository\b/gi, "<$1repository\u200b");

/** Answers a Manager's reads of `floors`, and of no other Floor. */
export function jointReader(
  options: JointReaderOptions,
  floors: readonly FloorRecord[],
): (reads: readonly JointRead[]) => Promise<string> {
  const one = async (read: JointRead): Promise<string> => {
    const floor = namedFloor(floors, read.floor);
    if (floor === undefined) {
      return `Refused: "${quoted(read.floor.replaceAll(/\s+/g, " "))}" is not a Floor the Owner named. You can read only ${floors.map(({ name }) => name).join(", ")}.`;
    }
    const answer = (what: string, text: string): string =>
      [
        `<repository floor="${floor.name.replaceAll('"', "'")}">`,
        what,
        "",
        quoted(options.redactor.redactText(text)),
        "</repository>",
      ].join("\n");
    const path = read.path?.trim().replace(/^\.?\/+/, "") ?? "";
    try {
      if (read.tool === "list_files") {
        const under = path.replace(/\/+$/, "");
        const paths = (
          await options.github
            .repository(floor.repository)
            .listFiles(floor.defaultBranch)
        ).filter((file) => under === "" || file.startsWith(`${under}/`));
        return answer(
          `Files${under === "" ? "" : ` under ${quoted(under)}`}: ${String(paths.length)}${paths.length > maxListed ? `, the first ${String(maxListed)} listed` : ""}.`,
          paths.slice(0, maxListed).join("\n"),
        );
      }
      const [file] = await options.files.read(floor, [path]);
      return file?.content === undefined
        ? answer(`There is no readable file at ${quoted(path)}.`, "")
        : answer(
            `${quoted(path)}${file.truncated ? " (cut short)" : ""}:`,
            file.content,
          );
    } catch {
      return answer("It could not be read just now.", "");
    }
  };
  return async (reads) => {
    const answers = (await Promise.all(reads.map(one))).join("\n\n");
    return answers.length <= maxReadCharacters
      ? answers
      : `${answers.slice(0, maxReadCharacters)}\n</repository>\n(The rest was left out: read fewer files at once.)`;
  };
}
