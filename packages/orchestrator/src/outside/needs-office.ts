import { readManagerCommand, type CommandFloor } from "../manager/commands.ts";

// What the Owner asks for outside AI Office that only AI Office does
// (Telegram PRD, FR-714; ADR 0042): read here in plain code, so that asking
// to approve something is answered with where to do it, and no Model is
// asked at all. This is a courtesy, not the guard: words it does not know
// reach a Manager who cannot do it either, as nothing said outside is given
// a way to.

/** "please", "ok, now can you …": what may come before the asking. */
const before =
  /^(?:(?:please|ok(?:ay)?|yes|yep|yeah|sure|right|great|good|now|just|then|and|so|go ahead(?: and)?|can you|could you|would you|will you|you can|you may|i want you to|i'd like you to|let's|lets|let us|manager|hey|hi)\b[\s,.!:]*)+/;

/** What may be asked of: something waiting in AI Office, not work to do. */
const target =
  "(?:it|this|that|them|these|those|all|everything|both|now|(?:(?:the|this|that|my|your|its|all|every|latest|last|next|first|waiting|open|pending|proposed|new|production|prod)\\s+)*(?:plans?|batch(?:es)?|prs?|pull requests?|merges?|deployments?|deploys?|releases?|versions?|branch(?:es)?|changes?|work|tool calls?|calls?|tools?|commands?|requests?|proposals?|guidelines?|skills?|memory|specs?|kickoff|site|app|staging|production|prod|live)|#?\\d+|v?\\d+\\.\\d+[\\w.-]*)";

const asks: readonly RegExp[] = [
  // "approve", "approve it", "approve the plan", "merge #12", "deploy it".
  new RegExp(
    `^(?:approve|accept|merge|deploy|ship|release|publish|roll ?back|allow|permit|authori[sz]e|grant|deny|reject|decline)(?:\\s+(?:to\\s+)?${target}(?:\\b.*)?)?$`,
  ),
  /^(?:approved|lgtm|looks good to me|do it|start (?:it|the (?:work|plan|batch))|go live)$/,
  /^(?:i|we) (?:approve|accept|allow|authori[sz]e)\b/,
  /^always allow\b/,
  // AI Office's own settings, limits and switches.
  /^(?:turn|switch|set|change|raise|lower|increase|reduce|remove|enable|disable|double|lift|reset|update)\b.*\b(?:(?:your|its|ai office(?:'s)?|the floor's|office) settings?|spend cap|token cap|caps|merge policy|auto-?merge|plan approval|autonomy|paid features?|gateway keys?|quiet hours|branch protection|ai account)\b/,
  /^(?:end|confirm|finish|cancel|stop)\b.*\b(?:grilling|session)$/,
  /^(?:hire|fire|sack|let go|dismiss|delete|remove|archive|pause|resume|stop|skip|cancel|start)\s+(?:(?:the|this|that|all|every|your)\s+)*(?:floor|agents?|batch(?:es)?|work|everything|plan|issue\s*#?\d+|#\d+|manager|contractors?|deployment|release)$/,
];

/** Work to do that only begins like an approval: "release notes page". */
const work =
  /^(?:release|merge|deploy|publish|ship|allow|accept|undo|revert|permit)\b\s+(?:(?:a|an|the)\s+)?(?:notes?|customers?|users?|people|visitors?|payments?|cards?|two|three|sort|sorting|filter|filtering|button|page|script|workflow|docs|documentation|pdf|csv|uploads?|sign-?in|dark)\b/;

/**
 * What the Owner's words are: `status`, for a status report; `needs_office`
 * for what only AI Office does; or a `request` for the Manager.
 */
export function readOutside(
  text: string,
  floor?: CommandFloor,
): "status" | "needs_office" | "request" {
  const reading = readManagerCommand(text.replace(/[\s.!?]+$/, ""), floor);
  if (reading.kind === "command") {
    if (reading.command.kind === "report") {
      return "status";
    }
    // "complete 4 and 5" is a request, whose Plan waits; the rest act.
    return reading.command.kind === "complete" ? "request" : "needs_office";
  }
  const said = text
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(/\s+/g, " ")
    .trim()
    .replace(before, "")
    .replace(/[\s.!?]+$/, "");
  if (work.test(said)) {
    return "request";
  }
  return asks.some((pattern) => pattern.test(said))
    ? "needs_office"
    : "request";
}
