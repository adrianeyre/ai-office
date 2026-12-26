import { useEffect, useRef, type ReactNode } from "react";

/**
 * Says what was saved. The button that saved it has gone by then, so
 * whoever pressed it by keyboard goes on from here, not from the top of
 * the page.
 */
export function SavedNote({ children }: { children: ReactNode }) {
  const note = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) {
      note.current?.focus({ preventScroll: true });
    }
  }, []);
  return (
    <p ref={note} role="status" tabIndex={-1} className="text-sm outline-none">
      {children}
    </p>
  );
}
