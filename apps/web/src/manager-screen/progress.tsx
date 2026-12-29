import {
  progressFinishedDays,
  startingChoiceLabels,
  type Progress,
  type ProgressItem,
} from "@ai-office/shared";
import { useQuery } from "@tanstack/react-query";

import { progressQuery } from "./api.ts";
import {
  JobFrame,
  LinkButton,
  Muted,
  Problem,
  useScreenContext,
} from "./parts.tsx";
import { openJob } from "./store.ts";

// **Check on progress** (Manager Screen PRD, FR-484): what is running, what
// is blocked and what it waits for, and what finished lately. It asks the
// Owner nothing, and offers a button where they can do something about it.

const sections = [
  { key: "running", title: "Running", none: "Nothing is running." },
  { key: "blocked", title: "Blocked", none: "Nothing is blocked." },
  {
    key: "finished",
    title: "Finished",
    none: `Nothing finished in the last ${String(progressFinishedDays)} days.`,
  },
] as const satisfies readonly {
  readonly key: keyof Progress;
  readonly title: string;
  readonly none: string;
}[];

function Item({ item }: { item: ProgressItem }) {
  const name = [
    ...(item.issue === null ? [] : [`#${String(item.issue)}`]),
    ...(item.title === null ? [] : [item.title]),
  ].join(" ");
  return (
    <li className="item-row-flush flex flex-wrap items-center gap-x-3 gap-y-2 py-2 text-sm">
      <div className="min-w-0 flex-1 basis-60 break-words">
        {name !== "" &&
          (item.url === null ? (
            <p className="font-medium">{name}</p>
          ) : (
            <a
              href={item.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center font-medium underline-offset-4 hover:underline pointer-coarse:min-h-11"
            >
              {name}
            </a>
          ))}
        <p className="text-muted-foreground">{item.detail}</p>
      </div>
      {item.action !== null && <LinkButton link={item.action} />}
    </li>
  );
}

export function ProgressJob() {
  const { floorId } = useScreenContext();
  const { data, error, isPending } = useQuery(progressQuery(floorId));
  const { title, line } = startingChoiceLabels.progress;
  return (
    <JobFrame
      title={title}
      line={line}
      onClose={() => {
        openJob(floorId, null);
      }}
    >
      {isPending && <Muted>Reading where everything is…</Muted>}
      {error !== null && (
        <Problem>It could not be read: {error.message}</Problem>
      )}
      {data !== undefined && (
        <>
          {data.githubError !== null && (
            <Problem>
              GitHub could not be read, so some of this may be missing:{" "}
              {data.githubError}
            </Problem>
          )}
          {sections.map(({ key, title: heading, none }) => (
            <section key={key} aria-label={heading}>
              <h3 className="font-medium">
                {heading}
                {data[key].length > 0 && ` (${String(data[key].length)})`}
              </h3>
              {data[key].length === 0 ? (
                <Muted>{none}</Muted>
              ) : (
                <ul className="divide-y">
                  {data[key].map((item, index) => (
                    <Item
                      key={`${String(item.issue)}:${String(index)}`}
                      item={item}
                    />
                  ))}
                </ul>
              )}
            </section>
          ))}
        </>
      )}
    </JobFrame>
  );
}
