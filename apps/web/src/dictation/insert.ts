// Putting what was said into what is written (Dictation PRD, FR-741).

/**
 * `text` with `said` in it at `at`, and where the cursor goes after it. All
 * that was written stays; a space is put between words that would touch.
 */
export function withSaid(
  text: string,
  at: number,
  said: string,
): { readonly text: string; readonly caret: number } {
  const before = text.slice(0, at);
  const after = text.slice(at);
  const put = `${/\S$/.test(before) ? " " : ""}${said}${/^[^\s.,;:!?)]/.test(after) ? " " : ""}`;
  return { text: before + put + after, caret: at + put.length };
}
