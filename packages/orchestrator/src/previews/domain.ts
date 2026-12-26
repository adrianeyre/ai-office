import {
  localPreviewDomain,
  previewDomainSchema,
  type PreviewSettings,
} from "@ai-office/shared";
import { getDomain } from "tldts";

// Where Previews are served (Seeing the change PRD, FR-261; ADR 0025):
// each under a host name of its own, `<id>.<preview domain>`, on a
// different site from AI Office's own address. "Site" is a browser's: the
// registrable domain (`example.com`, `example.co.uk`), as the public suffix
// list has it. On the same one, AI Office's cookies would be sent with a
// Preview's requests, and a Preview could set cookies for both.

/** Whether `host` is this machine's own name or address. */
export const isLocalHost = (host: string): boolean => {
  const bare = host.replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return (
    bare === "localhost" ||
    bare.endsWith(".localhost") ||
    bare === "::1" ||
    /^127(\.\d{1,3}){3}$/.test(bare)
  );
};

/**
 * The sites `host` may be of. The list's private part (`github.io`) is read
 * by some browsers and not by others, or is out of date in one: both
 * readings count.
 */
const sitesOf = (host: string): string[] =>
  [true, false].flatMap((allowPrivateDomains) => {
    const site = getDomain(host, { allowPrivateDomains });
    return site === null ? [] : [site];
  });

/**
 * Why Previews cannot be served under `domain` by the AI Office at
 * `officeUrl`; null when they can.
 */
export function previewDomainProblem(
  domain: string,
  officeUrl: string,
): string | null {
  const parsed = previewDomainSchema.safeParse(domain);
  if (!parsed.success) {
    return "The preview domain is a domain name on its own, such as previews.example.net.";
  }
  const name = parsed.data;
  const office = new URL(officeUrl).hostname.toLowerCase();
  if (isLocalHost(name)) {
    return isLocalHost(office) && name === localPreviewDomain
      ? null
      : "localhost serves Previews only where AI Office itself is at localhost: use a domain of its own, such as previews.example.net.";
  }
  const sites = sitesOf(name);
  if (sites.length < 2) {
    return `${name} is a public suffix, which other people's sites share: use a domain of your own.`;
  }
  const own = sitesOf(office);
  if (name === office || sites.some((site) => own.includes(site))) {
    return `${name} is on the same site as AI Office's own address (${office}), so a Preview's pages could act as you there: use a different domain, not a subdomain of the same one.`;
  }
  return null;
}

/**
 * The domain in force: the Owner's, if it can be used, or `localhost` on a
 * local install with none set; null while Previews are off.
 */
export function effectivePreviewDomain(
  settings: Pick<PreviewSettings, "domain">,
  officeUrl: string,
): string | null {
  if (settings.domain === null) {
    return isLocalHost(new URL(officeUrl).hostname) ? localPreviewDomain : null;
  }
  return previewDomainProblem(settings.domain, officeUrl) === null
    ? settings.domain
    : null;
}

/** The address of the Preview `id`, such as `https://<id>.previews.example.net`. */
export function previewOrigin(options: {
  readonly id: string;
  readonly domain: string;
  readonly officeUrl: string;
  /**
   * The port the server itself answers on, on this machine: under
   * `pnpm dev`, AI Office's own address is Vite's, which knows no Preview.
   */
  readonly localPort?: number | undefined;
}): string {
  const office = new URL(options.officeUrl);
  const local = isLocalHost(office.hostname) && office.protocol === "http:";
  const port =
    local && options.localPort !== undefined
      ? String(options.localPort)
      : office.port;
  return new URL(
    `${office.protocol}//${options.id}.${options.domain}${port === "" ? "" : `:${port}`}`,
  ).origin;
}

/**
 * Whose host a request's `Host` (or an `Origin`'s) names, under `domain`:
 * the Preview's id, or an empty string for a name under it that is no
 * Preview's. Undefined for any other host, AI Office's own included.
 */
export function previewHostId(
  host: string | undefined,
  domain: string | null,
  officeUrl: string,
): string | undefined {
  if (host === undefined || domain === null) {
    return undefined;
  }
  const name = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (
    name === new URL(officeUrl).hostname.toLowerCase() ||
    !name.endsWith(`.${domain}`)
  ) {
    return undefined;
  }
  const id = name.slice(0, -(domain.length + 1));
  return previewIdShape.test(id) ? id : "";
}

/** A Preview's id: a host name label nobody can guess. */
export const previewIdShape = /^[0-9a-f]{32}$/;
