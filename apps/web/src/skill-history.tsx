import {
  skillVersionDetailSchema,
  skillVersionListSchema,
  type SkillVersion,
} from "@ai-office/events/skill-versions";
import {
  skillErrorCodes,
  skillFilesInOrder,
  skillSourceUpdateSchema,
  type Skill,
  type SkillFile,
  type SkillSummary,
} from "@ai-office/shared";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Undo2 } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button.tsx";
import { Label } from "@/components/ui/label.tsx";
import { Select } from "@/components/ui/select.tsx";
import { LoadingMessage } from "@/components/ui/spinner.tsx";

import { getJson, postJson, readApiError } from "./api.ts";
import { changedByText } from "./event-text.ts";
import { LineDifference } from "./line-difference.tsx";

// A Skill's past versions, and what has changed at its source (Skill
// history PRD, FR-316 to FR-322), opened from its row in the Skill
// library. Any two versions can be compared, and an earlier one made the
// current one again. An update shows its difference from what the Skill
// holds now before the Owner takes it, and says so when it would replace
// their own edits. The update taken is exactly the one shown.

const skillUrl = (id: string): string =>
  `/api/skills/${encodeURIComponent(id)}`;

const versionsQuery = (id: string) =>
  queryOptions({
    queryKey: ["skills", id, "versions"],
    queryFn: async () =>
      (await getJson(`${skillUrl(id)}/versions`, skillVersionListSchema))
        .versions,
  });

const versionQuery = (id: string, version: number) =>
  queryOptions({
    queryKey: ["skills", id, "versions", version],
    queryFn: () =>
      getJson(
        `${skillUrl(id)}/versions/${String(version)}`,
        skillVersionDetailSchema,
      ),
  });

const updateQuery = (id: string) =>
  queryOptions({
    queryKey: ["skills", id, "update"],
    queryFn: () => getJson(`${skillUrl(id)}/update`, skillSourceUpdateSchema),
  });

const when = (iso: string): string => new Date(iso).toLocaleString();

/** How a version was made, for people. */
const madeText: Record<SkillVersion["change"], string> = {
  added: "Added",
  edited: "Edited",
  updated: "Updated from its source",
  restored: "Taken back to an earlier version",
  configured: "Brought by a configuration import",
};

/** What changed between two versions' files, file by file. */
export function FilesDifference({
  before,
  after,
}: {
  before: readonly SkillFile[];
  after: readonly SkillFile[];
}) {
  const from = new Map(before.map(({ path, content }) => [path, content]));
  const to = new Map(after.map(({ path, content }) => [path, content]));
  const paths = skillFilesInOrder(
    [...new Set([...from.keys(), ...to.keys()])].map((path) => ({ path })),
  );
  const changed = paths.filter(({ path }) => from.get(path) !== to.get(path));
  const same = paths.length - changed.length;
  return (
    <div className="space-y-3">
      {changed.map(({ path }) => (
        <figure key={path} className="space-y-1">
          <figcaption className="text-sm font-medium">
            <span className="font-mono">{path}</span>
            {!from.has(path) && " (new file)"}
            {!to.has(path) && " (file removed)"}
          </figcaption>
          <LineDifference
            label={`Changes to ${path}`}
            before={from.get(path) ?? ""}
            after={to.get(path) ?? ""}
          />
        </figure>
      ))}
      <p className="text-sm text-muted-foreground">
        {changed.length === 0
          ? "Every file is the same."
          : same === 0
            ? "Every file changed."
            : `${String(same)} ${same === 1 ? "file is" : "files are"} the same.`}
      </p>
    </div>
  );
}

function Failed({ children }: { children: string }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {children}
    </p>
  );
}

function VersionPicker({
  id,
  label,
  versions,
  value,
  onChange,
}: {
  id: string;
  label: string;
  versions: readonly SkillVersion[];
  value: number;
  onChange: (version: number) => void;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Select
        id={id}
        className="w-auto"
        value={value}
        onChange={(event) => {
          onChange(Number(event.target.value));
        }}
      >
        {versions.map(({ version, current }) => (
          <option key={version} value={version}>
            Version {version}
            {current ? " (current)" : ""}
          </option>
        ))}
      </Select>
    </div>
  );
}

/** Two versions of a Skill, compared. */
function Comparison({
  id,
  versions,
}: {
  id: string;
  versions: readonly SkillVersion[];
}) {
  const newest = versions[0]?.version ?? 1;
  const [from, setFrom] = useState(versions[1]?.version ?? newest);
  const [to, setTo] = useState(newest);
  const before = useQuery(versionQuery(id, from));
  const after = useQuery(versionQuery(id, to));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <VersionPicker
          id={`skill-from-${id}`}
          label="Compare"
          versions={versions}
          value={from}
          onChange={setFrom}
        />
        <VersionPicker
          id={`skill-to-${id}`}
          label="With"
          versions={versions}
          value={to}
          onChange={setTo}
        />
      </div>
      {before.isError || after.isError ? (
        <Failed>The versions could not be loaded.</Failed>
      ) : before.data === undefined || after.data === undefined ? (
        <LoadingMessage className="text-sm">Loading…</LoadingMessage>
      ) : (
        <FilesDifference before={before.data.files} after={after.data.files} />
      )}
    </div>
  );
}

/** A Skill's versions: listed, compared, and one made current again. */
export function SkillHistory({
  skill,
  csrfToken,
  onChanged,
  onClose,
}: {
  skill: SkillSummary;
  csrfToken: string | undefined;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const versions = useQuery(versionsQuery(skill.id));
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  const restore = async (version: number) => {
    setBusy(true);
    setProblem(undefined);
    const response = await postJson(
      `${skillUrl(skill.id)}/versions/${String(version)}/restore`,
      {},
      csrfToken,
    );
    if (!response.ok) {
      setProblem(
        (await readApiError(response)).message ?? "The Skill was not changed.",
      );
    }
    // Refused, its history may have moved on too.
    await onChanged();
    setBusy(false);
  };

  return (
    <section
      aria-label={`History of ${skill.name}`}
      className="w-full space-y-4 rounded-md border p-4"
    >
      {versions.isError ? (
        <Failed>The history could not be loaded.</Failed>
      ) : versions.data === undefined ? (
        <LoadingMessage className="text-sm">Loading…</LoadingMessage>
      ) : (
        <>
          <ul aria-label="Versions" className="divide-y">
            {versions.data.map((each) => (
              <li
                key={each.version}
                aria-label={`Version ${String(each.version)}`}
                className="item-row-flush flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
              >
                <div>
                  <p className="font-medium">
                    Version {each.version}
                    {each.current && " (current)"}
                  </p>
                  <p className="text-muted-foreground">
                    {madeText[each.change]}, {when(each.at)}
                    {each.by !== null && `, by ${changedByText(each.by)}`}
                    {!each.reviewed && ". Not reviewed"}
                  </p>
                </div>
                {!each.current && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy || csrfToken === undefined}
                    onClick={() => void restore(each.version)}
                  >
                    <Undo2 aria-hidden />
                    Go back to version {each.version}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {versions.data.length === 1 ? (
            <p className="text-sm text-muted-foreground">
              No earlier versions. Each edit or update keeps the version before
              it, the 20 newest of them.
            </p>
          ) : (
            // Started again after a change, on the newest two.
            <Comparison
              key={versions.data[0]?.version}
              id={skill.id}
              versions={versions.data}
            />
          )}
        </>
      )}
      {problem !== undefined && <Failed>{problem}</Failed>}
      <Button size="sm" variant="ghost" onClick={onClose}>
        Close
      </Button>
    </section>
  );
}

/** What changed at a Skill's source, and the Owner's choice to take it. */
export function SkillUpdateReview({
  current,
  csrfToken,
  onChanged,
  onClose,
}: {
  current: Skill;
  csrfToken: string | undefined;
  onChanged: () => Promise<void>;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const update = useQuery(updateQuery(current.id));
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  const take = async (digest: string) => {
    setBusy(true);
    setProblem(undefined);
    const response = await postJson(
      `${skillUrl(current.id)}/update`,
      { digest },
      csrfToken,
    );
    if (response.ok) {
      await onChanged();
      onClose();
      return;
    }
    const error = await readApiError(response);
    setProblem(error.message ?? "The Skill was not updated.");
    if (error.error === skillErrorCodes.skillUpdateChanged) {
      // Show what it holds now, to be read again.
      await queryClient.invalidateQueries(updateQuery(current.id));
    }
    setBusy(false);
  };

  return (
    <section
      aria-label={`Update to ${current.name}`}
      className="w-full space-y-4 rounded-md border p-4"
    >
      {update.isError ? (
        <Failed>The update could not be loaded.</Failed>
      ) : update.data === undefined ? (
        <LoadingMessage className="text-sm">Loading…</LoadingMessage>
      ) : (
        <>
          <p className="text-sm">
            What has changed at the source, against what {current.name} holds
            now. Updating turns it off until you review it. This version stays
            in its history.
          </p>
          {update.data.edited !== false && (
            <p role="note" className="text-sm font-medium">
              {update.data.edited === true
                ? "You have edited this Skill since importing it: updating replaces your changes."
                : "You may have edited this Skill since importing it: updating replaces any changes of yours."}
            </p>
          )}
          <p className="text-sm text-muted-foreground">
            Commit{" "}
            <span className="font-mono break-all">{update.data.commit}</span>
          </p>
          <FilesDifference before={current.files} after={update.data.files} />
        </>
      )}
      {problem !== undefined && <Failed>{problem}</Failed>}
      <div className="flex flex-wrap gap-2">
        {update.data !== undefined && (
          <Button
            size="sm"
            disabled={busy || update.isFetching || csrfToken === undefined}
            onClick={() => void take(update.data.digest)}
          >
            <Download aria-hidden />
            Update {current.name}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close
        </Button>
      </div>
    </section>
  );
}
