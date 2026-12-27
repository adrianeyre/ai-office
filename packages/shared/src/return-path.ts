// Where the Owner lands after signing in (Phone PRD, FR-508): the page of
// AI Office they opened while signed out, such as an Open Decision a
// notification named. The path comes from an address anybody can write, so
// only a page of AI Office itself is ever followed.

const base = "https://ai-office.invalid";

/** Pages that signing in must not lead back to, or that are not pages. */
const never = /^\/(?:login|setup|api|v1|mcp|assets|health)(?:\/|$)/i;

/** The login page's address, with where to go once signed in. */
export function signInPath(wanted: string | undefined): string {
  const next = safeReturnPath(wanted);
  return next === "/"
    ? "/login"
    : `/login?${new URLSearchParams({ next }).toString()}`;
}

/**
 * `wanted` when it is a page of AI Office, or the Office's: never another
 * site (`//host`, `/\host`, a scheme), nor a path a browser would read as
 * one after tidying it.
 */
export function safeReturnPath(wanted: string | undefined | null): string {
  if (
    wanted === undefined ||
    wanted === null ||
    wanted.length > 2000 ||
    !/^\/(?![/\\])/.test(wanted) ||
    // Browsers drop tabs and line breaks from an address, and read a
    // backslash as a slash.
    /[\p{Cc}\\]/u.test(wanted)
  ) {
    return "/";
  }
  let url: URL;
  try {
    url = new URL(wanted, base);
  } catch {
    return "/";
  }
  const path = `${url.pathname}${url.search}${url.hash}`;
  return url.origin !== base ||
    path.startsWith("//") ||
    never.test(url.pathname)
    ? "/"
    : path;
}
