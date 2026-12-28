// A `multipart/form-data` body, read from memory (Dictation PRD, FR-742):
// the few fields and the one file of a transcription request. The platform's
// own reader sets no bound on how many parts a body has; this one does, and
// keeps nothing of a file but its bytes: not its name, nor the type its
// sender gives it.

/** More parts than OpenAI's request has fields. */
const maxParts = 20;
/** A part's own headers, at most. */
const maxHeaders = 2048;

/**
 * Each part by its name, the last of a name winning; undefined when the
 * body is not such a form, is cut short, or has too many parts.
 */
export function formParts(
  contentType: string,
  body: Buffer,
): ReadonlyMap<string, Buffer> | undefined {
  const boundary = /;\s*boundary=(?:"([^"\r\n]{1,70})"|([^\s;"]{1,70}))/i.exec(
    contentType,
  );
  const mark = boundary?.[1] ?? boundary?.[2];
  if (
    mark === undefined ||
    !body.subarray(0, mark.length + 2).equals(Buffer.from(`--${mark}`))
  ) {
    return undefined;
  }
  const between = Buffer.from(`\r\n--${mark}`);
  const parts = new Map<string, Buffer>();
  let at = mark.length + 2;
  for (let count = 0; count <= maxParts; count += 1) {
    const after = body.toString("latin1", at, at + 2);
    if (after === "--") {
      return parts;
    }
    const start = at + 2;
    const headersEnd = body.indexOf("\r\n\r\n", start);
    const end = headersEnd < 0 ? -1 : body.indexOf(between, headersEnd + 2);
    if (after !== "\r\n" || end < 0 || headersEnd - start > maxHeaders) {
      return undefined;
    }
    const name =
      /^content-disposition:\s*form-data\b[^\r\n]*?;\s*name="([^"\r\n]*)"/im.exec(
        body.toString("utf8", start, headersEnd),
      )?.[1];
    if (name === undefined) {
      return undefined;
    }
    parts.set(name, body.subarray(Math.min(headersEnd + 4, end), end));
    at = end + between.length;
  }
  return undefined;
}
