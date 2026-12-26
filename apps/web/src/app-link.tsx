import { useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils.ts";

/**
 * A link to a page of AI Office by its path, opened without a reload when
 * the page has the app's router: the 3D Office's panels have none.
 */
export function AppLink({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: ReactNode;
}) {
  // Undefined outside the router, whatever its type says.
  const router = useRouter({ warn: false }) as
    { readonly history: { push(path: string): void } } | undefined;
  return (
    <a
      href={href}
      className={cn(
        "inline-flex items-center gap-1 underline underline-offset-4",
        className,
      )}
      onClick={(event) => {
        if (
          router !== undefined &&
          !event.metaKey &&
          !event.ctrlKey &&
          !event.shiftKey
        ) {
          event.preventDefault();
          router.history.push(href);
        }
      }}
    >
      {children}
    </a>
  );
}
